/**
 * The 201-byte statement that this wallet holds a Binance token (circuits
 * binance-libs/src/statement.nr). It can only say "one", only right after the
 * contract said so, and only on an iPhone.
 */
jest.mock('react-native', () => ({NativeModules: {}, Platform: {OS: 'ios'}}));
const mockEnsureKey = jest.fn();
const mockAssert = jest.fn();
jest.mock('../appAttestKey', () => ({
  ensureAttestedKey: (...a: unknown[]) => mockEnsureKey(...a),
  assertClientData: (...a: unknown[]) => mockAssert(...a),
}));

import {ethers} from 'ethers';
import {
  buildHoldingStatement, HOLDING_STATEMENT_LEN, holdingRequestDigest, prepareHoldingStatement, requireHoldingPlatform,
} from '../holdingStatement';
import {checkStatementAge} from '../revocationStatement';
import {oprfScopeBytesOf} from '../../oprf/circuitInputs';
import {TokenHoldingError} from '../../utils/tokenHolding';
import {BABT_CONTRACT} from '../../config/holdingSources';

const WALLET = ethers.utils.computeAddress(ethers.utils.id('binance statement test wallet'));
const TOKEN_ID = ethers.utils.hexZeroPad('0x12d687', 32);
const NOW = 1_798_000_000;
const REQUEST_ID = '3f2b8c1e-9d4a-4f6b-8e2c-1a7d5b9c0e4f';
const ACTION = {
  domain: {name: 'MyVault', version: '1', chainId: 97, verifyingContract: '0x0000000000000000000000000000000000000000'},
  types: {Deposit: [{name: 'amount', type: 'uint256'}]}, primaryType: 'Deposit', message: {amount: '1'},
};
const fields = (o: object = {}) => ({wallet: WALLET, attestedAt: NOW, tokenId: TOKEN_ID, requestDigest: '0x' + '44'.repeat(32), scope: oprfScopeBytesOf('vote'), ...o});
const hex = (b: Uint8Array, from: number, len: number) => ethers.utils.hexlify(b.slice(from, from + len));

describe('the bytes', () => {
  it('hold every field at the offset the circuit reads', () => {
    const s = buildHoldingStatement(fields());
    expect(s.length).toBe(HOLDING_STATEMENT_LEN);
    expect(Buffer.from(s.slice(0, 16)).toString()).toBe('ZKProofport/TH/1');
    expect(hex(s, 16, 32)).toBe(ethers.utils.id('binance_attestation'));
    expect(ethers.utils.getAddress(hex(s, 48, 20))).toBe(WALLET);
    expect(Number(hex(s, 68, 8))).toBe(NOW);
    expect(Number(hex(s, 76, 8))).toBe(56);
    expect(ethers.utils.getAddress(hex(s, 84, 20))).toBe(BABT_CONTRACT);
    expect(hex(s, 104, 32)).toBe(TOKEN_ID);
    expect(s[136]).toBe(1);
    expect(hex(s, 137, 32)).toBe('0x' + '44'.repeat(32));
    expect(hex(s, 169, 32)).toBe(ethers.utils.hexlify(oprfScopeBytesOf('vote')));
  });
  it.each<[string, object, RegExp]>([
    ['an empty wallet', {wallet: ''}, /not an address/], ['a short wallet', {wallet: '0x12'}, /not an address/],
    ['time 0', {attestedAt: 0}, /whole number/], ['a negative time', {attestedAt: -1}, /whole number/],
    ['a fractional time', {attestedAt: NOW + 0.5}, /whole number/], ['a time past year 9999', {attestedAt: 253402300800}, /whole number/],
    ['a 31-byte token id', {tokenId: '0x' + '11'.repeat(31)}, /token id is 31/], ['a 33-byte digest', {requestDigest: '0x' + '11'.repeat(33)}, /digest is 33/],
    ['a 31-byte scope', {scope: new Uint8Array(31)}, /scope is 31/],
  ])('refuse %s', (_n, over, re) => {
    expect(() => buildHoldingStatement(fields(over))).toThrow(re);
  });
});

describe('making one', () => {
  const req = (o: object = {}) => ({walletAddress: WALLET, scopeString: 'vote', requestId: REQUEST_ID, tokenId: TOKEN_ID, log: () => {}, ...o});
  const held = jest.fn();
  const order: string[] = [];
  const opts = (o: object = {}) => ({platform: 'ios' as const, native: {} as never, requireHolding: held, now: () => NOW + 0.9, ...o});
  beforeEach(() => {
    order.length = 0;
    mockEnsureKey.mockReset().mockImplementation(async () => { order.push('key'); return {credential: {production: true}}; });
    held.mockReset().mockImplementation(async () => { order.push('read'); return {block: 1, tokenId: TOKEN_ID}; });
    mockAssert.mockReset().mockImplementation(async () => { order.push('sign'); return {credential: {production: true}, assertion: {counter: 3}, keyId: 'k'}; });
  });

  it('checks the key, reads the token, then signs exactly those bytes', async () => {
    const w = await prepareHoldingStatement(req(), opts());
    expect(order).toEqual(['key', 'read', 'sign']);
    expect(mockAssert.mock.calls[0][1]).toEqual(w.clientData);
    expect(w.attestedAt).toBe(NOW);
    expect(hex(w.clientData, 137, 32)).toBe(holdingRequestDigest('vote', REQUEST_ID));
  });
  it('with an action, binds the action instead', async () => {
    const w = await prepareHoldingStatement(req({action: ACTION}), opts());
    expect(hex(w.clientData, 137, 32)).toBe(holdingRequestDigest('vote', REQUEST_ID, ACTION));
    expect(holdingRequestDigest('vote', REQUEST_ID, ACTION)).not.toBe(holdingRequestDigest('vote', REQUEST_ID));
  });
  it.each([['not_held', 'E2027'], ['balance_not_one', 'E2028'], ['lookup', 'E3002']] as const)('%s at the last read (revoked meanwhile): %s, nothing signed', async (kind, code) => {
    held.mockRejectedValue(new TokenHoldingError(kind, kind));
    await expect(prepareHoldingStatement(req(), opts())).rejects.toMatchObject({code});
    expect(mockAssert).not.toHaveBeenCalled();
  });
  it('another token than the one whose mint was found: refused, nothing signed', async () => {
    held.mockResolvedValue({block: 1, tokenId: ethers.utils.hexZeroPad('0x05', 32)});
    await expect(prepareHoldingStatement(req(), opts())).rejects.toMatchObject({code: 'E2028'});
    expect(mockAssert).not.toHaveBeenCalled();
  });
  it('a development device key is refused before the token is read (E2014)', async () => {
    mockEnsureKey.mockResolvedValue({credential: {production: false}});
    await expect(prepareHoldingStatement(req(), opts())).rejects.toMatchObject({code: 'E2014'});
    expect(held).not.toHaveBeenCalled();
  });
  it('Android is refused by its own code before anything is read or signed', async () => {
    await expect(prepareHoldingStatement(req(), opts({platform: 'android'}))).rejects.toMatchObject({kind: 'iphone_only', code: 'E2029'});
    expect(order).toEqual([]);
    expect(() => requireHoldingPlatform('android')).toThrow(/proved on iPhone/);
    expect(() => requireHoldingPlatform('ios')).not.toThrow();
  });
  it('a statement older than ten minutes is not proved', () => {
    expect(() => checkStatementAge(NOW, NOW + 600)).not.toThrow();
    expect(() => checkStatementAge(NOW, NOW + 601)).toThrow(/Start the proof again/);
    expect(() => checkStatementAge(NOW, NOW - 61)).toThrow();
  });
});
