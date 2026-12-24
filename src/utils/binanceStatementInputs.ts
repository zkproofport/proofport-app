/**
 * The input vector for Binance KYC (circuits `binance-attestation`), in its
 * `fn main`'s order. bb reads the vector positionally, so the order below IS
 * the contract; binanceVectorFollowsTheCircuitAbi.test.ts holds it to the
 * compiled circuit's own ABI.
 */
import {ethers} from 'ethers';
import type {OprfCircuitInputs} from '@zkproofport-app/core';
import {appSignerInputs} from '../appAttest/appSignerInputs';
import {HOLDING_CIRCUIT, HOLDING_OFFSET, HOLDING_STATEMENT_LEN} from '../appAttest/holdingStatement';
import type {AppAttestWitness} from '../appAttest/revocationStatement';
import {BABT_CONTRACT, BNB_CHAIN_ID} from '../config/holdingSources';
import {oprfPrivateInputs, oprfPublicInputs, oprfScopeFieldBytes} from '../oprf/circuitInputs';
import {BINANCE_MAX_TX_BYTES, BINANCE_OPERATORS, verifyBinanceMintTx} from './binanceKyc';
import {bytesToNoirInput, extractPubkeyCoordinates, hexToByteArray, padArray, SimpleMerkleTree} from './circuitHelpers';

/** The circuit's `issuer_merkle_proof: [[u8; 32]; 8]`. */
const MERKLE_DEPTH = 8;

export interface BinanceProofParts {
  userAddress: string;
  userSignature: string;
  /** Uncompressed, recovered from the signature over `signedDigest`. */
  userPubkey: string;
  /** The digest the wallet signed. */
  signedDigest: string;
  /** The EIP-712 pair the wallet signed: every request is typed data. */
  publicHashes: {domainSeparator: string; actionHash: string} | undefined;
  rawTransaction: string;
  oprf: OprfCircuitInputs;
  witness: AppAttestWitness;
  /** SHA256(X || Y) of the App Attest intermediate the circuit pins. */
  pinnedCaKeyHash: string;
  /** Tests only. */
  operators?: readonly string[];
}

const hex = (value: string | Uint8Array | number[]): string[] =>
  bytesToNoirInput(typeof value === 'string' ? hexToByteArray(value) : Array.from(value));

function word(value: string, what: string): string[] {
  const out = hex(value);
  if (out.length !== 32) throw new Error(`${what} is ${out.length} bytes, not 32`);
  return out;
}

/** The statement names this wallet, token, request and scope; anything else is refused before the prover. */
function checkedStatement(p: BinanceProofParts): string[] {
  const cd = p.witness.clientData;
  if (cd.length !== HOLDING_STATEMENT_LEN) throw new Error(`statement is ${cd.length} bytes; ${HOLDING_CIRCUIT} takes ${HOLDING_STATEMENT_LEN}`);
  const at = (from: number, len: number) => ethers.utils.hexlify(cd.slice(from, from + len));
  const checks: Array<[string, string, string]> = [
    ['circuit tag', at(HOLDING_OFFSET.tag, 32), ethers.utils.id(HOLDING_CIRCUIT)],
    ['wallet', at(HOLDING_OFFSET.wallet, 20), p.userAddress],
    ['chain', at(HOLDING_OFFSET.chainId, 8), ethers.utils.hexZeroPad(ethers.utils.hexlify(BNB_CHAIN_ID), 8)],
    ['token contract', at(HOLDING_OFFSET.token, 20), BABT_CONTRACT],
    ['balance', at(HOLDING_OFFSET.balance, 1), '0x01'],
    ['request', at(HOLDING_OFFSET.digest, 32), p.signedDigest],
    ['scope', at(HOLDING_OFFSET.scope, 32), ethers.utils.hexlify(oprfScopeFieldBytes(p.oprf))],
  ];
  for (const [what, got, want] of checks) {
    if (got.toLowerCase() !== want.toLowerCase()) throw new Error(`The holding statement names another ${what} (${got}, not ${want})`);
  }
  return hex(cd);
}

export function binanceCircuitInputs(p: BinanceProofParts): string[] {
  if (!p.publicHashes) throw new Error('A Binance KYC request is signed as typed data; its two EIP-712 hashes are missing');
  const statement = checkedStatement(p);
  const operators = p.operators ?? BINANCE_OPERATORS;
  const mint = verifyBinanceMintTx(p.rawTransaction, p.userAddress, operators);
  const tree = new SimpleMerkleTree([...operators]);
  const {proof, leafIndex, depth} = tree.getProof(mint.operatorIndex);
  if (depth > MERKLE_DEPTH) throw new Error(`The operator list is ${depth} levels deep; the circuit takes ${MERKLE_DEPTH}`);
  const zeroWord = '0x' + '00'.repeat(32);
  const siblings = Array.from({length: MERKLE_DEPTH}, (_, i) => proof[i] ?? zeroWord);
  const user = extractPubkeyCoordinates(p.userPubkey);
  const operator = extractPubkeyCoordinates(mint.operatorPubkey);
  const signature = ethers.utils.splitSignature(p.userSignature);
  const tx = hexToByteArray(p.rawTransaction);
  const signer = appSignerInputs(p.witness.credential, p.witness.assertion, p.pinnedCaKeyHash);
  return [
    ...word(zeroWord, 'signal_hash'),
    ...word(p.publicHashes.domainSeparator, 'domain_separator'),
    ...word(p.publicHashes.actionHash, 'action_hash'),
    ...word(tree.getRoot(), 'signer_list_merkle_root'),
    ...oprfPublicInputs(p.oprf),
    String(p.witness.attestedAt),
    ...hex(p.userAddress),
    ...word(signature.r, 'signature r'),
    ...word(signature.s, 'signature s'),
    ...word(user.x, 'user_pubkey_x'),
    ...word(user.y, 'user_pubkey_y'),
    ...hex(padArray(tx, BINANCE_MAX_TX_BYTES)),
    String(tx.length),
    ...word(operator.x, 'issuer_pubkey_x'),
    ...word(operator.y, 'issuer_pubkey_y'),
    ...siblings.flatMap(s => word(s, 'issuer_merkle_proof')),
    String(leafIndex),
    String(depth),
    ...statement,
    String(signer.signer_kind),
    ...hex(signer.statement_sig),
    ...hex(signer.credential_tbs),
    String(signer.credential_tbs_len),
    ...hex(signer.credential_sig),
    ...hex(signer.att_auth_data),
    String(signer.att_auth_data_len),
    ...hex(signer.att_client_data_hash),
    ...hex(signer.assertion_auth_data),
    String(signer.assertion_auth_data_len),
    ...oprfPrivateInputs(p.oprf),
  ];
}
