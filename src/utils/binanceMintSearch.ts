/**
 * The transaction that minted a wallet's Binance token, found from the wallet
 * alone, with no indexer and no key.
 *
 * Public endpoints answer event queries only over small block ranges, and the
 * mint can be tens of millions of blocks back. The contract's state answers
 * instead: a wallet holds the token id it was minted continuously since the
 * mint, so "tokenIdOf(wallet) is this id" is false before one block and true
 * from it on. A search over old state finds that block (several points at a
 * time, one per endpoint), and one block's logs then name the transaction.
 * Measured 2026-12-24 on five wallets: 5.6-7.2 s, one 13.6 s when a log
 * endpoint timed out, which is why the log endpoints are asked together.
 */
import {ethers} from 'ethers';
import {HOLDING_SOURCES, type HoldingSources} from '../config/holdingSources';
import {askInTurn, ChainRpcError, firstAnswer, rpcOnce, type RpcDeps} from './chainRpc';
import {asLookupError, blockHex, requireWallet, TokenHoldingError, tokenWord, type HoldingDeps, type TokenHolding} from './tokenHolding';

/**
 * The contract's mint event, read from a real receipt (2026-12-23): the wallet
 * is topic 1 and the token id topic 2.
 */
export const MINT_EVENT_TOPIC = '0xe9274a84b19e9428826de6bae8c48329354f8f0e73f771b97cae2d9dccd45a27';

/** A transaction as an endpoint returns it (the fields the rebuild uses). */
interface RpcTransaction {
  hash?: unknown;
  type?: unknown;
  chainId?: unknown;
  nonce?: unknown;
  gasPrice?: unknown;
  maxFeePerGas?: unknown;
  maxPriorityFeePerGas?: unknown;
  accessList?: unknown;
  gas?: unknown;
  to?: unknown;
  value?: unknown;
  input?: unknown;
  r?: unknown;
  s?: unknown;
  v?: unknown;
}

export interface MintTransaction {
  rawTransaction: string;
  txHash: string;
  block: number;
}

/**
 * The signed bytes of a transaction, from its JSON fields. The keccak of the
 * result must be the transaction's hash, so a field an endpoint reported
 * wrongly cannot get past here. The circuit reads two shapes: legacy with a
 * chain id in `v`, and type 2.
 */
export function rebuildSignedTransaction(tx: RpcTransaction, expectedHash: string): string {
  const hex = (name: keyof RpcTransaction): string => {
    const value = tx[name];
    if (typeof value !== 'string' || !/^0x[0-9a-fA-F]*$/.test(value)) {
      throw new TokenHoldingError('mint_transaction_unusable', `The mint transaction's ${name} is not hex: ${JSON.stringify(value)}`);
    }
    return value;
  };
  const type = tx.type === undefined || tx.type === null ? 0 : Number(tx.type);
  const v = Number(hex('v'));
  const base = {
    nonce: Number(hex('nonce')),
    gasLimit: ethers.BigNumber.from(hex('gas')),
    to: ethers.utils.getAddress(hex('to')),
    value: ethers.BigNumber.from(hex('value')),
    data: hex('input'),
  };
  // r and s come without leading zeros from some endpoints.
  const signature = {
    r: ethers.utils.hexZeroPad(hex('r'), 32),
    s: ethers.utils.hexZeroPad(hex('s'), 32),
    v,
  };
  let unsigned: ethers.utils.UnsignedTransaction;
  if (type === 0) {
    if (v < 35) throw new TokenHoldingError('mint_transaction_unusable', `The mint transaction names no chain (v ${v}).`);
    unsigned = {...base, gasPrice: ethers.BigNumber.from(hex('gasPrice')), chainId: Math.floor((v - 35) / 2)};
  } else if (type === 2) {
    unsigned = {
      ...base,
      type: 2,
      chainId: Number(hex('chainId')),
      maxFeePerGas: ethers.BigNumber.from(hex('maxFeePerGas')),
      maxPriorityFeePerGas: ethers.BigNumber.from(hex('maxPriorityFeePerGas')),
      accessList: (tx.accessList ?? []) as ethers.utils.AccessListish,
    };
  } else {
    throw new TokenHoldingError('mint_transaction_unusable', `The mint transaction is type ${type}; the circuit reads types 0 and 2.`);
  }
  const raw = ethers.utils.serializeTransaction(unsigned, signature);
  const hash = ethers.utils.keccak256(raw);
  if (hash.toLowerCase() !== expectedHash.toLowerCase()) {
    throw new TokenHoldingError('mint_transaction_unusable', `The rebuilt mint transaction hashes to ${hash}, not ${expectedHash}.`);
  }
  return raw;
}

/** Whether the wallet already held `tokenId` at `block`. A revert is "held none". */
async function heldAt(wallet: string, tokenId: string, block: number, start: number, sources: HoldingSources, deps: RpcDeps): Promise<boolean> {
  try {
    const id = await askInTurn(sources.history, url => tokenWord(url, sources, 'tokenIdOf', wallet, block, deps), {...deps, start});
    return id === tokenId.toLowerCase();
  } catch (e) {
    if (e instanceof ChainRpcError && e.kind === 'revert') return false;
    throw e;
  }
}

/** The first block at which the wallet held `holding.tokenId`. */
export async function findMintBlock(wallet: string, holding: TokenHolding, sources: HoldingSources, deps: RpcDeps): Promise<number> {
  let low = sources.firstBlock; // not held here
  let high = holding.block; // held here
  if (high <= low) throw new TokenHoldingError('mint_not_found', `Block ${high} is before the token's first block ${low}.`);
  const width = sources.history.length;
  while (high - low > 1) {
    const span = high - low;
    const points = [...new Set(Array.from({length: width}, (_, i) => low + Math.floor((span * (i + 1)) / (width + 1))))].filter(
      p => p > low && p < high,
    );
    const from = low;
    const held = await Promise.all(points.map((p, i) => heldAt(wallet, holding.tokenId, p, i, sources, deps)));
    for (let i = 0; i < points.length; i++) {
      if (held[i]) {
        high = points[i];
        break;
      }
      low = points[i];
    }
    // Held at one point and not at a later one: the endpoints disagree.
    if (held.some((h, i) => h && held.slice(i + 1).includes(false))) {
      throw new ChainRpcError('transport', `The endpoints disagree about old blocks between ${from} and ${from + span}.`);
    }
  }
  return high;
}

async function mintTxHash(wallet: string, tokenId: string, block: number, sources: HoldingSources, deps: RpcDeps): Promise<string | null> {
  const walletTopic = ethers.utils.hexZeroPad(wallet, 32).toLowerCase();
  const filter = {address: sources.token, topics: [MINT_EVENT_TOPIC, walletTopic], fromBlock: blockHex(block), toBlock: blockHex(block)};
  return firstAnswer(sources.logs, async url => {
    const logs = await rpcOnce(url, 'eth_getLogs', [filter], deps);
    if (!Array.isArray(logs)) throw new ChainRpcError('transport', `eth_getLogs answered ${JSON.stringify(logs)}`);
    // The filter is checked again here: an endpoint may ignore it.
    const mint = (logs as Array<{address?: string; topics?: string[]; transactionHash?: string}>).find(
      l =>
        l.address?.toLowerCase() === sources.token.toLowerCase() &&
        l.topics?.length === 3 &&
        l.topics[0].toLowerCase() === MINT_EVENT_TOPIC &&
        l.topics[1].toLowerCase() === walletTopic &&
        l.topics[2].toLowerCase() === tokenId.toLowerCase(),
    );
    if (!mint) return null;
    if (!/^0x[0-9a-fA-F]{64}$/.test(mint.transactionHash ?? '')) throw new ChainRpcError('transport', 'The mint event names no transaction');
    return mint.transactionHash as string;
  }, deps);
}

/** The signed mint transaction of the token `holding` names. */
export async function findMintTransaction(wallet: string, holding: TokenHolding, deps: HoldingDeps): Promise<MintTransaction> {
  const sources = deps.sources ?? HOLDING_SOURCES;
  const address = requireWallet(wallet);
  try {
    deps.log('[Token] Finding the transaction that issued the token');
    const started = Date.now();
    const block = await findMintBlock(address, holding, sources, deps);
    deps.log(`[Token] Issued at block ${block} (${Date.now() - started}ms)`);
    const txHash = await mintTxHash(address, holding.tokenId, block, sources, deps);
    if (txHash === null) {
      throw new TokenHoldingError('mint_not_found', `Block ${block} has no mint event for this wallet's token.`);
    }
    const tx = await firstAnswer(sources.state, async url => {
      const answer = await rpcOnce(url, 'eth_getTransactionByHash', [txHash], deps);
      return answer === null || answer === undefined ? null : (answer as RpcTransaction);
    }, deps);
    if (tx === null) throw new TokenHoldingError('mint_not_found', 'No endpoint has the mint transaction.');
    const rawTransaction = rebuildSignedTransaction(tx, txHash);
    deps.log(`[Token] Issuing transaction rebuilt (${(rawTransaction.length - 2) / 2} bytes, ${Date.now() - started}ms in all)`);
    return {rawTransaction, txHash, block};
  } catch (e) {
    throw asLookupError(e);
  }
}
