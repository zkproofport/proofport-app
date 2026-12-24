/**
 * The Binance KYC input vector against the circuit itself, two ways:
 *
 *   - the compiled ABI of each of the three packages (fixtures/binanceKycAbi.json:
 *     name, size and visibility of each `fn main` parameter, nargo 1.0.0,
 *     2026-12-24; the Android packages 2026-12-25);
 *   - one synthetic case the circuit accepts (fixtures/binanceKycCircuitCase.json).
 *     The app is given that case's wallet, transaction and request, and must
 *     produce that case's values, parameter by parameter. The Android packages
 *     take the same values but for the signer's, which are checked as one block
 *     (flattenAnyAndroidSigner has its own tests against the circuits).
 *
 * bb reads the vector positionally, so a value in the wrong place fails on the
 * phone with nothing naming it.
 */
jest.mock('react-native', () => ({NativeModules: {}, Platform: {OS: 'ios'}}));
jest.mock('@react-native-async-storage/async-storage', () => ({__esModule: true, default: {}}));
jest.mock('../../appAttest/appSignerInputs', () => ({
  appSignerInputs: () => {
    const c = require('./fixtures/binanceKycCircuitCase.json').inputs;
    const bytes = (h: string) => Uint8Array.from(Buffer.from(h.slice(2), 'hex'));
    return {
      signer_kind: Number(c.signer_kind), statement_sig: bytes(c.statement_sig),
      credential_tbs: bytes(c.credential_tbs), credential_tbs_len: Number(c.credential_tbs_len), credential_sig: bytes(c.credential_sig),
      att_auth_data: bytes(c.att_auth_data), att_auth_data_len: Number(c.att_auth_data_len), att_client_data_hash: bytes(c.att_client_data_hash),
      assertion_auth_data: bytes(c.assertion_auth_data), assertion_auth_data_len: Number(c.assertion_auth_data_len),
    };
  },
}));

let mockAndroidSignerLength = 0;
jest.mock('../../androidAttest/androidSignerInputs', () => ({
  ...jest.requireActual('../../androidAttest/androidSignerInputs'),
  flattenAnyAndroidSigner: () => Array.from({length: mockAndroidSignerLength}, (_, i) => String(1_000_000 + i)),
}));

import {ethers} from 'ethers';
import abi from './fixtures/binanceKycAbi.json';
import circuitCase from './fixtures/binanceKycCircuitCase.json';
import {buildHoldingStatement, HOLDING_STATEMENT_LEN} from '../../appAttest/holdingStatement';
import {binanceCircuitInputs, type BinanceProofParts} from '../binanceStatementInputs';
import {CIRCUIT_ARTIFACT_SOURCES} from '../../config/circuitArtifacts';
import type {StatementSignerVariant} from '../../config/signerPlatform';

type AbiRow = [name: string, size: number, visibility: string];
const ROWS = abi.binance_attestation as unknown as AbiRow[];
const CASE = circuitCase.inputs as unknown as Record<string, string>;
const bytesOf = (h: string) => Uint8Array.from(Buffer.from(h.slice(2), 'hex'));
const pad32 = (h: string) => '0x' + h.slice(2).padStart(64, '0');

const wallet = ethers.utils.getAddress(CASE.user_address);
const digest = ethers.utils.keccak256(ethers.utils.concat(['0x1901', CASE.domain_separator, CASE.action_hash]));
const rawTransaction = CASE.raw_transaction.slice(0, 2 + 2 * Number(CASE.tx_length));
const operator = ethers.utils.computeAddress('0x04' + CASE.issuer_pubkey_x.slice(2) + CASE.issuer_pubkey_y.slice(2));
const fillers = Array.from({length: 9}, (_, i) => ethers.utils.computeAddress(ethers.utils.id(`binance vector test operator ${i}`)));
/** Ten operators, the case's one at index 6. */
const operators = [...fillers.slice(0, 6), operator, ...fillers.slice(6)];
const OPRF_NAMES = ['oprf_key_hash', 'domain', 'scope', 'nullifier', 'oprf_public_key_x', 'oprf_public_key_y', 'oprf_beta', 'oprf_dlog_e', 'oprf_dlog_s', 'oprf_response_x', 'oprf_response_y'];

const parts = (o: Partial<BinanceProofParts> = {}): BinanceProofParts => ({
  variant: 'app_attest',
  userAddress: wallet,
  userSignature: CASE.user_signature + '1b',
  userPubkey: '0x04' + CASE.user_pubkey_x.slice(2) + CASE.user_pubkey_y.slice(2),
  signedDigest: digest,
  publicHashes: {domainSeparator: CASE.domain_separator, actionHash: CASE.action_hash},
  rawTransaction,
  oprf: Object.fromEntries(OPRF_NAMES.map(n => [n, CASE[n]])) as never,
  witness: {clientData: bytesOf(CASE.client_data), attestedAt: Number(CASE.attested_at), credential: {} as never, assertion: {} as never},
  pinnedCaKeyHash: '0x' + '00'.repeat(32),
  operators,
  ...o,
});

/** The vector cut back into the ABI's parameters, as numbers. */
function byName(vector: string[]): Record<string, bigint[]> {
  let at = 0;
  const out: Record<string, bigint[]> = {};
  for (const [name, size] of ROWS) {
    out[name] = vector.slice(at, at + size).map(BigInt);
    at += size;
  }
  expect(at).toBe(vector.length);
  return out;
}
const asHex = (v: bigint[]) => '0x' + v.map(b => b.toString(16).padStart(2, '0')).join('');

describe('the vector is the circuit\'s', () => {
  const MERKLE = ['signer_list_merkle_root', 'issuer_merkle_proof', 'issuer_leaf_index', 'merkle_proof_depth'];
  const got = byName(binanceCircuitInputs(parts()));

  it('has the ABI length, and the public input count the app pins', () => {
    expect(ROWS.reduce((n, r) => n + r[1], 0)).toBe(binanceCircuitInputs(parts()).length);
    const publics = ROWS.filter(r => r[2] === 'public');
    expect(publics.reduce((n, r) => n + r[1], 0)).toBe(CIRCUIT_ARTIFACT_SOURCES.binance_attestation?.app_attest.publicInputCount);
    expect(ROWS.slice(0, publics.length)).toEqual(publics);
  });

  it.each(ROWS.filter(r => !MERKLE.includes(r[0])))('%s (%d) equals the accepted case', (name, size) => {
    if (size === 1) expect(got[name]).toEqual([BigInt(CASE[name])]);
    else expect(asHex(got[name])).toBe(CASE[name]);
  });

  it('the Merkle path folds from the operator to the public root', () => {
    let node = ethers.utils.keccak256(operator);
    let index = Number(got.issuer_leaf_index[0]);
    expect(index).toBe(6);
    const depth = Number(got.merkle_proof_depth[0]);
    expect(depth).toBe(4);
    for (let i = 0; i < 8; i++) {
      const sibling = asHex(got.issuer_merkle_proof.slice(32 * i, 32 * i + 32));
      if (i >= depth) {
        expect(sibling).toBe('0x' + '00'.repeat(32));
        continue;
      }
      node = ethers.utils.keccak256(ethers.utils.concat(index % 2 === 0 ? [node, sibling] : [sibling, node]));
      index >>= 1;
    }
    expect(asHex(got.signer_list_merkle_root)).toBe(node);
  });

  it('256 operators fit the circuit\'s eight levels; 257 are refused', () => {
    const many = Array.from({length: 257}, (_, i) => ethers.utils.getAddress(ethers.utils.hexZeroPad(ethers.utils.hexlify(i + 1), 20)));
    many[3] = operator;
    expect(byName(binanceCircuitInputs(parts({operators: many.slice(0, 256)}))).merkle_proof_depth).toEqual([8n]);
    expect(() => binanceCircuitInputs(parts({operators: many}))).toThrow(/9 levels deep/);
  });
});

describe.each<[StatementSignerVariant, keyof typeof abi]>([
  ['android', 'binance_attestation_android'], ['android_factory', 'binance_attestation_android_factory'],
])('the %s package', (variant, pkg) => {
  const rows = abi[pkg] as unknown as AbiRow[];
  const first = rows.findIndex(r => r[0] === 'client_data') + 1;
  const end = rows.findIndex(r => r[0] === 'oprf_public_key_x');
  const signerRows = rows.slice(first, end);
  const sizeOf = (rs: AbiRow[]) => rs.reduce((n, r) => n + r[1], 0);
  const androidWitness = (v: string) => ({variant: v, clientData: bytesOf(CASE.client_data), attestedAt: Number(CASE.attested_at), signer: {variant: v}}) as never;
  const build = (o: Partial<BinanceProofParts> = {}) => {
    mockAndroidSignerLength = sizeOf(signerRows);
    return binanceCircuitInputs(parts({variant, witness: androidWitness(variant), ...o}));
  };

  it('differs from the iPhone package only in the signer inputs', () => {
    const names = (rs: AbiRow[]) => rs.map(r => r.join(':'));
    const iphoneFirst = ROWS.findIndex(r => r[0] === 'client_data') + 1;
    const iphoneEnd = ROWS.findIndex(r => r[0] === 'oprf_public_key_x');
    expect(names(rows.slice(0, first))).toEqual(names(ROWS.slice(0, iphoneFirst)));
    expect(names(rows.slice(end))).toEqual(names(ROWS.slice(iphoneEnd)));
    expect(signerRows[0]).toEqual(['statement_sig', 64, 'private']);
  });

  it('fills exactly the ABI, the signer block between the statement and the OPRF inputs', () => {
    const v = build();
    const iphone = binanceCircuitInputs(parts());
    const before = sizeOf(rows.slice(0, first));
    const after = sizeOf(rows.slice(end));
    expect(v.length).toBe(sizeOf(rows));
    expect(v.slice(0, before)).toEqual(iphone.slice(0, before));
    expect(v.slice(before, before + mockAndroidSignerLength)).toEqual(Array.from({length: mockAndroidSignerLength}, (_, i) => String(1_000_000 + i)));
    expect(v.slice(-after)).toEqual(iphone.slice(-after));
    expect(sizeOf(rows.filter(r => r[2] === 'public'))).toBe(CIRCUIT_ARTIFACT_SOURCES.binance_attestation?.[variant].publicInputCount);
  });

  it("refuses an iPhone's statement, the other chain kind's, and a statement for another request", () => {
    expect(() => build({witness: parts().witness})).toThrow(new RegExp(`Only a ${variant} Android statement`));
    expect(() => build({witness: androidWitness(variant === 'android' ? 'android_factory' : 'android')})).toThrow(new RegExp(`Only a ${variant} Android statement`));
    expect(() => build({signedDigest: '0x' + '11'.repeat(32)})).toThrow(/names another request/);
  });
});

it("the iPhone package refuses an Android statement", () => {
  const witness = {variant: 'android', clientData: bytesOf(CASE.client_data), attestedAt: Number(CASE.attested_at), signer: {variant: 'android'}} as never;
  expect(() => binanceCircuitInputs(parts({witness}))).toThrow(/cannot prove the iPhone circuit/);
});

describe('the app builds the statement the circuit accepts', () => {
  it('byte for byte, from the case\'s own fields', () => {
    const cd = CASE.client_data;
    const built = buildHoldingStatement({
      wallet, attestedAt: Number(CASE.attested_at), tokenId: '0x' + cd.slice(2 + 2 * 104, 2 + 2 * 136), requestDigest: digest, scope: bytesOf(pad32(CASE.scope)),
    });
    expect(built.length).toBe(HOLDING_STATEMENT_LEN);
    expect(ethers.utils.hexlify(built)).toBe(cd);
  });
});

describe('a vector that would prove the wrong thing is refused before the prover', () => {
  const withByte = (at: number, value: number) => {
    const clientData = bytesOf(CASE.client_data);
    clientData[at] = value;
    return parts({witness: {...parts().witness, clientData}});
  };
  it.each([
    ['circuit tag', 16], ['wallet', 48], ['chain', 83], ['token contract', 84], ['request', 137], ['scope', 169],
  ])('a statement naming another %s', (what, at) => {
    expect(() => binanceCircuitInputs(withByte(at, 0xee))).toThrow(new RegExp(`names another ${what}`));
  });
  it.each([0, 2, 255])('a statement with balance %d', balance => {
    expect(() => binanceCircuitInputs(withByte(136, balance))).toThrow(/names another balance/);
  });
  it.each([0, 200, 202, 233])('a statement of %d bytes', len => {
    expect(() => binanceCircuitInputs(parts({witness: {...parts().witness, clientData: new Uint8Array(len)}}))).toThrow(/takes 201/);
  });
  it('a request that was not signed as typed data', () => {
    expect(() => binanceCircuitInputs(parts({publicHashes: undefined}))).toThrow(/typed data/);
  });
  it('a mint by an operator outside the list', () => {
    expect(() => binanceCircuitInputs(parts({operators: fillers}))).toThrow(/not in the operator list/);
  });
});
