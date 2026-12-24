/**
 * "Does this wallet hold a Binance verification token right now?", asked of
 * the token contract on BNB Smart Chain.
 *
 * balanceOf and tokenIdOf are read at ONE block on ONE endpoint, so the two
 * cannot describe different moments. The token has no expiry and no revoked
 * flag: revoking or burning it removes it, so the balance is the whole answer.
 * The answer is never cached.
 */
import {ethers} from 'ethers';
import type {ErrorCode} from '../constants/errorCodes';
import {HOLDING_SOURCES, type HoldingSources} from '../config/holdingSources';
import {askInTurn, ChainRpcError, rpcOnce, type RpcDeps} from './chainRpc';

export type HoldingRefusal =
  | 'not_held'
  | 'balance_not_one'
  | 'mint_not_found'
  | 'mint_transaction_unusable'
  | 'operator_not_listed'
  | 'lookup'
  | 'iphone_only';

/** One table from cause to the modal code; a cause without a row cannot be raised. */
export const HOLDING_REFUSAL_CODE: Readonly<Record<HoldingRefusal, ErrorCode>> = Object.freeze({
  not_held: 'E2027',
  balance_not_one: 'E2028',
  mint_not_found: 'E2028',
  mint_transaction_unusable: 'E2028',
  operator_not_listed: 'E2028',
  lookup: 'E3002',
  iphone_only: 'E2029',
});

export class TokenHoldingError extends Error {
  readonly code: ErrorCode;
  constructor(readonly kind: HoldingRefusal, message: string) {
    super(message);
    this.name = 'TokenHoldingError';
    this.code = HOLDING_REFUSAL_CODE[kind];
  }
}

const TOKEN = new ethers.utils.Interface([
  'function balanceOf(address) view returns (uint256)',
  'function tokenIdOf(address) view returns (uint256)',
]);

export interface TokenHolding {
  /** The block both values were read at. */
  block: number;
  /** tokenIdOf, 32 bytes of hex. */
  tokenId: string;
}

export interface HoldingDeps extends RpcDeps {
  sources?: HoldingSources;
  log: (m: string) => void;
}

export function blockHex(block: number): string {
  if (!Number.isSafeInteger(block) || block < 0) throw new Error(`Not a block number: ${block}`);
  return '0x' + block.toString(16);
}

const WORD = /^0x[0-9a-fA-F]{64}$/;

function wordOf(value: unknown, what: string): string {
  if (typeof value !== 'string' || !WORD.test(value)) {
    throw new ChainRpcError('transport', `${what} is not one 32-byte word: ${JSON.stringify(value)}`);
  }
  return value.toLowerCase();
}

/** One contract word at `block`. A revert is thrown as ChainRpcError('revert'). */
export async function tokenWord(
  url: string,
  sources: HoldingSources,
  method: 'balanceOf' | 'tokenIdOf',
  wallet: string,
  block: number,
  deps: RpcDeps,
): Promise<string> {
  const data = TOKEN.encodeFunctionData(method, [ethers.utils.getAddress(wallet)]);
  return wordOf(await rpcOnce(url, 'eth_call', [{to: sources.token, data}, blockHex(block)], deps), method);
}

export function requireWallet(wallet: string): string {
  if (!ethers.utils.isAddress(wallet)) throw new Error(`Not a wallet address: ${wallet}`);
  return ethers.utils.getAddress(wallet);
}

/** A lookup that did not finish is E3002, never "you hold none". */
export function asLookupError(e: unknown): Error {
  if (e instanceof ChainRpcError) return new TokenHoldingError('lookup', `The token lookup did not finish. ${e.message}`);
  return e instanceof Error ? e : new Error(String(e));
}

/** The wallet's one token, or a TokenHoldingError. */
export async function requireTokenHolding(wallet: string, deps: HoldingDeps): Promise<TokenHolding> {
  const sources = deps.sources ?? HOLDING_SOURCES;
  const address = requireWallet(wallet);
  deps.log('[Token] Reading the wallet\'s Binance token on BNB Smart Chain');
  let read: {block: number; balance: string; tokenId: string | null};
  try {
    read = await askInTurn(sources.state, async url => {
      const chain = await rpcOnce(url, 'eth_chainId', [], deps);
      if (Number(chain) !== sources.chainId) {
        throw new ChainRpcError('rpc', `The endpoint answers for chain ${String(chain)}, not ${sources.chainId}`);
      }
      const head = await rpcOnce(url, 'eth_blockNumber', [], deps);
      if (typeof head !== 'string' || !/^0x[0-9a-f]+$/i.test(head)) {
        throw new ChainRpcError('transport', `eth_blockNumber is not a number: ${JSON.stringify(head)}`);
      }
      const block = Number(head);
      const balance = await tokenWord(url, sources, 'balanceOf', address, block, deps);
      // tokenIdOf reverts for a wallet holding none, so it is asked only for one.
      if (!ethers.BigNumber.from(balance).eq(1)) return {block, balance, tokenId: null};
      return {block, balance, tokenId: await tokenWord(url, sources, 'tokenIdOf', address, block, deps)};
    }, deps);
  } catch (e) {
    // A balance and a reverting tokenIdOf at one block contradict each other;
    // that is a failed read, not an answer about the wallet.
    throw asLookupError(e);
  }
  const balance = ethers.BigNumber.from(read.balance);
  if (balance.isZero()) throw new TokenHoldingError('not_held', `The wallet holds no Binance token at block ${read.block}.`);
  if (read.tokenId === null) {
    throw new TokenHoldingError('balance_not_one', `The token contract answers a balance of ${balance.toString()}; a wallet holds at most one.`);
  }
  deps.log(`[Token] Held at block ${read.block}`);
  return {block: read.block, tokenId: read.tokenId};
}
