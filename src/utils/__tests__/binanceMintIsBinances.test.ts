/**
 * Which transactions the app accepts as the issuing of a Binance token: the
 * rules of circuits binance-libs/src/babt.nr, refused here before the wallet
 * signs. Every key is derived from a public string and controls nothing.
 */
jest.mock('react-native', () => ({NativeModules: {}, Platform: {OS: 'ios'}}));
import {ethers} from 'ethers';
import {BINANCE_SIGNER_SET, SIGNER_ROOT_LAYOUTS} from '@zkproofport-app/core';
import {BINANCE_OPERATORS, verifyBinanceMintTx} from '../binanceKyc';
import {BABT_CONTRACT} from '../../config/holdingSources';
import {SimpleMerkleTree} from '../circuitHelpers';
import {TokenHoldingError} from '../tokenHolding';

const operator = new ethers.Wallet(ethers.utils.id('binance mint test operator'));
const stranger = new ethers.Wallet(ethers.utils.id('binance mint test stranger'));
const WALLET = ethers.utils.computeAddress(ethers.utils.id('binance mint test wallet'));
const LIST = [stranger.address.replace(/^0x./, '0x1'), operator.address].map(a => ethers.utils.getAddress(a.toLowerCase()));
const call = (signature: string, address = WALLET) => ethers.utils.id(signature).slice(0, 10) + ethers.utils.hexZeroPad(address, 32).slice(2);
const legacy = (o: object = {}, by = operator) =>
  by.signTransaction({nonce: 41234, gasPrice: 5_000_000_000, gasLimit: 1_000_000, to: BABT_CONTRACT, value: 0, data: call('attest(address)'), chainId: 56, ...o});
const type2 = (o: object = {}) =>
  operator.signTransaction({type: 2, nonce: 0, maxFeePerGas: 5, maxPriorityFeePerGas: 1, gasLimit: 1_000_000, to: BABT_CONTRACT, value: 0, data: call('attest(address)'), chainId: 56, ...o});
const refusal = (raw: string, wallet = WALLET) => {
  try {
    verifyBinanceMintTx(raw, wallet, LIST);
  } catch (e) {
    if (e instanceof TokenHoldingError) return {kind: e.kind, code: e.code, message: e.message};
    throw e;
  }
  return null;
};

it.each([['legacy with a chain id', legacy], ['type 2', type2]])('accepts attest(wallet) from a listed operator: %s', async (_n, make) => {
  const check = verifyBinanceMintTx(await make(), WALLET.toLowerCase(), LIST);
  expect(check).toMatchObject({operatorIndex: 1, operator: operator.address, operatorPubkey: operator.publicKey});
});

it.each<[string, () => Promise<string> | string, RegExp]>([
  ['another chain (testnet)', () => legacy({chainId: 97}), /chain 97/],
  ['no chain id at all', () => legacy({chainId: undefined}), /chain/],
  ['another contract', () => legacy({to: stranger.address}), /not the token contract/],
  ['a contract creation', () => legacy({to: undefined}), /not the token contract/],
  ['revoke(address)', () => legacy({data: call('revoke(address)')}), /calls 0x74a8f103/],
  ['batchAttest(address[])', () => legacy({data: ethers.utils.id('batchAttest(address[])').slice(0, 10) + ethers.utils.defaultAbiCoder.encode(['address[]'], [[WALLET]]).slice(2)}), /calls 0x/],
  ['attest with bytes after the address', () => legacy({data: call('attest(address)') + '00'}), /37 bytes/],
  ['attest cut short', () => legacy({data: call('attest(address)').slice(0, -2)}), /35 bytes/],
  ['nonzero padding before the address', () => legacy({data: call('attest(address)').replace('0xeb31403f00', '0xeb31403f01')}), /padding/],
  ['no calldata', () => legacy({data: '0x'}), /calls 0x/],
  ['another wallet', () => legacy({data: call('attest(address)', stranger.address)}), /another wallet/],
  ['type 1', () => operator.signTransaction({type: 1, nonce: 0, gasPrice: 1, gasLimit: 1, to: BABT_CONTRACT, data: call('attest(address)'), chainId: 56, accessList: []}), /type 1/],
  ['a transaction longer than the circuit reads', () => legacy({data: call('attest(address)') + '00'.repeat(300)}), /reads 1 to 300/],
  ['nothing', () => '0x', /0 bytes/],
  ['text', () => 'not hex', /not hex/],
  ['bytes that are not a transaction', () => '0xf8ff00', /does not parse/],
])('refuses %s (E2028)', async (_n, make, message) => {
  const r = refusal(await make());
  expect(r).toMatchObject({kind: 'mint_transaction_unusable', code: 'E2028'});
  expect(r?.message).toMatch(message);
});

it('refuses a signer outside the list, by its own name', async () => {
  expect(refusal(await legacy({}, stranger))).toMatchObject({kind: 'operator_not_listed', code: 'E2028'});
});

it('uses core\'s list in core\'s order, so the app\'s root is the one core accepts', () => {
  expect(BINANCE_OPERATORS).toEqual([...BINANCE_SIGNER_SET.signers]);
  expect(BINANCE_OPERATORS.length).toBeGreaterThan(0);
  expect(BINANCE_OPERATORS.length).toBeLessThanOrEqual(256);
  expect(SIGNER_ROOT_LAYOUTS.binance_attestation.set).toBe(BINANCE_SIGNER_SET);
  expect(new SimpleMerkleTree([...BINANCE_OPERATORS]).getRoot().toLowerCase()).toBe(BINANCE_SIGNER_SET.root.toLowerCase());
});
