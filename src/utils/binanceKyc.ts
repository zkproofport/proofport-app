/**
 * The transaction that issued a Binance verification token, checked the way
 * the circuit checks it (circuits binance-libs/src/babt.nr), before the wallet
 * is asked to sign anything.
 *
 * The operator list is core's (BINANCE_SIGNER_SET), read rather than copied:
 * its order decides the Merkle root, and a verifier compares the proof's root
 * with the same constant.
 */
import {ethers} from 'ethers';
import {BINANCE_SIGNER_SET} from '@zkproofport-app/core';
import {BABT_CONTRACT, BNB_CHAIN_ID} from '../config/holdingSources';
import {TokenHoldingError} from './tokenHolding';

/** `attest(address)`. `batchAttest(address[])` is another shape, refused. */
export const SELECTOR_BINANCE_ATTEST = '0xeb31403f';
/** The circuit's raw transaction buffer. */
export const BINANCE_MAX_TX_BYTES = 300;

export const BINANCE_OPERATORS: readonly string[] = Object.freeze([...BINANCE_SIGNER_SET.signers]);

export interface BinanceMintCheck {
  /** Position in the operator list: the Merkle leaf. */
  operatorIndex: number;
  operator: string;
  /** Uncompressed, 0x04.... */
  operatorPubkey: string;
}

function unusable(message: string): never {
  throw new TokenHoldingError('mint_transaction_unusable', message);
}

/** The digest the sender signed, for the two transaction shapes the circuit reads. */
function senderPubkey(tx: ethers.Transaction): string {
  const {nonce, gasLimit, to, value, data, chainId} = tx;
  const base = {nonce, gasLimit, to: to as string, value, data, chainId};
  let unsigned: ethers.utils.UnsignedTransaction;
  // ethers v5 leaves `type` null for a legacy transaction.
  if (tx.type === null || tx.type === undefined || tx.type === 0) {
    unsigned = {...base, gasPrice: tx.gasPrice};
  } else if (tx.type === 2) {
    unsigned = {...base, type: 2, maxFeePerGas: tx.maxFeePerGas, maxPriorityFeePerGas: tx.maxPriorityFeePerGas, accessList: tx.accessList};
  } else {
    return unusable(`The mint transaction is type ${tx.type}; the circuit reads types 0 and 2.`);
  }
  if (!tx.r || !tx.s || tx.v === undefined) return unusable('The mint transaction is not signed.');
  const digest = ethers.utils.keccak256(ethers.utils.serializeTransaction(unsigned));
  return ethers.utils.recoverPublicKey(digest, {r: tx.r, s: tx.s, v: tx.v});
}

/**
 * Checks chain, contract, call, wallet and signer. Throws TokenHoldingError
 * (E2028) saying which one failed. `operators` is for tests.
 */
export function verifyBinanceMintTx(rawTx: string, wallet: string, operators: readonly string[] = BINANCE_OPERATORS): BinanceMintCheck {
  if (!ethers.utils.isHexString(rawTx)) return unusable('The mint transaction is not hex.');
  const bytes = ethers.utils.hexDataLength(rawTx);
  if (bytes === 0 || bytes > BINANCE_MAX_TX_BYTES) {
    return unusable(`The mint transaction is ${bytes} bytes; the circuit reads 1 to ${BINANCE_MAX_TX_BYTES}.`);
  }
  let tx: ethers.Transaction;
  try {
    tx = ethers.utils.parseTransaction(rawTx);
  } catch (e) {
    return unusable(`The mint transaction does not parse: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (tx.chainId !== BNB_CHAIN_ID) return unusable(`The mint transaction is for chain ${tx.chainId}, not ${BNB_CHAIN_ID}.`);
  if (tx.to?.toLowerCase() !== BABT_CONTRACT.toLowerCase()) return unusable(`The mint transaction was sent to ${tx.to}, not the token contract.`);
  const selector = tx.data.slice(0, 10).toLowerCase();
  if (selector !== SELECTOR_BINANCE_ATTEST) return unusable(`The mint transaction calls ${selector}, not ${SELECTOR_BINANCE_ATTEST}.`);
  if (ethers.utils.hexDataLength(tx.data) !== 36) return unusable(`The mint call carries ${ethers.utils.hexDataLength(tx.data)} bytes, not 36.`);
  if (!/^0{24}$/.test(tx.data.slice(10, 34))) return unusable('The mint call address has nonzero padding.');
  if (('0x' + tx.data.slice(34)).toLowerCase() !== wallet.toLowerCase()) return unusable('The mint transaction names another wallet.');
  const operatorPubkey = senderPubkey(tx);
  const operator = ethers.utils.computeAddress(operatorPubkey);
  const operatorIndex = operators.findIndex(o => o.toLowerCase() === operator.toLowerCase());
  if (operatorIndex < 0) {
    throw new TokenHoldingError('operator_not_listed', `The mint transaction was signed by ${operator}, which is not in the operator list.`);
  }
  return {operatorIndex, operator, operatorPubkey};
}
