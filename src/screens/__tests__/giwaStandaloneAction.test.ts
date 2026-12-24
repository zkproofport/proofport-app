import React from 'react';
import TestRenderer, {act} from 'react-test-renderer';

const mockNavigate = jest.fn();
let mockCircuit = 'giwa_attestation';
const mockNavigation = {navigate: mockNavigate};
const mockT = (key: string) => key;

jest.mock('../../components/ProofProgressCard', () => ({ProofProgressCard: 'ProofProgressCard'}));
jest.mock('react-native', () => ({
  NativeModules: {}, Platform: {OS: 'ios'}, AppState: {addEventListener: () => ({remove: () => {}})},
  StyleSheet: {create: (styles: unknown) => styles},
  ScrollView: 'ScrollView', Text: 'Text', View: 'View', SafeAreaView: 'SafeAreaView',
  TextInput: 'TextInput', TouchableOpacity: 'TouchableOpacity',
}));
jest.mock('@react-navigation/native', () => ({
  useNavigation: () => mockNavigation,
  useRoute: () => ({params: {circuit: mockCircuit}}),
}));
jest.mock('react-i18next', () => ({useTranslation: () => ({t: mockT})}));
jest.mock('react-native-vector-icons/Feather', () => 'Feather');
jest.mock('../../components/ProofUiIcon', () => ({ProofUiIcon: 'ProofUiIcon'}));
jest.mock('../../context/ThemeContext', () => ({useThemeColors: () => ({mode: 'dark'})}));
jest.mock('react-native-safe-area-context', () => ({SafeAreaView: 'SafeAreaView', useSafeAreaInsets: () => ({top: 0, bottom: 0, left: 0, right: 0})}));
jest.mock('../../components/ui', () => ({
  Button: 'Button', Card: 'Card', Divider: 'Divider', Icon: 'Icon',
  KeyboardSafeScroll: 'KeyboardSafeScroll', Select: 'Select', CircuitCard: 'CircuitCard',
}));
jest.mock('../../context', () => ({
  useThemeColors: () => ({colors: {
    background: {}, text: {}, border: {}, info: {}, warning: {}, error: {},
  }}),
}));
jest.mock('../../hooks', () => ({
  useSettings: () => ({
    settings: {developerMode: true, defaultNetwork: 'giwa', laboratoryEnabled: true}, loading: false,
    updateSettings: jest.fn().mockResolvedValue(undefined),
  }),
}));
jest.mock('../../config', () => ({
  ...jest.requireActual('../../config/circuitIds'),
  ...jest.requireActual('../../config/environment'),
  ...jest.requireActual('../../config/networks'),
}));
jest.mock('../../utils', () => ({
  ...jest.requireActual('../../utils/signedAction'),
  ...jest.requireActual('../../utils/walletChain'),
  getCircuitIcon: () => 'shield',
  loadVkFromAssets: async () => new ArrayBuffer(0),
}));
// The hook fetches its circuit before every proof; nothing to fetch in this test.
jest.mock('../../utils/proofRun', () => ({
  circuitFilesForProof: async () => ({circuitPath: '', srsPath: '', vkPath: ''}),
  proveCircuit: async () => new ArrayBuffer(0),
}));
// Native proving and chain lookup are outside this UI/signing boundary test.
// The provider stops at the signature request, before proof generation.
jest.mock('mopro-ffi', () => ({}));
jest.mock('../../utils/circuitPublicInputs', () => ({publicInputCountOf: async () => 0}));
// The shared verifier loads react-native-fs (circuit files) and ethers RPC.
jest.mock('../../utils/proofVerification', () => ({}));
jest.mock('../../utils/giwaKyc', () => ({
  GIWA_AUTHORIZED_SIGNERS: ['0x1111111111111111111111111111111111111111'],
  verifyGiwaAttestationTx: () => ({valid: true, signerAddress: '0x1111111111111111111111111111111111111111'}),
}));

import {LaboratoryScreen} from '../proof/LaboratoryScreen';
import {ActionInputScreen} from '../proof/ActionInputScreen';
import {useGiwaKyc, type UseGiwaKycReturn} from '../../hooks/useGiwaKyc';
import {whatTheWalletSigns} from '../../utils/signedAction';
import type {TypedAction} from '../../utils/typedAction';
import {giwaTestWitness} from '../../appAttest/__tests__/helpers/giwaWitness';

let tree: TestRenderer.ReactTestRenderer;
let errorSpy: jest.SpyInstance;
beforeEach(() => {
  (globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true;
  mockCircuit = 'giwa_attestation';
  mockNavigate.mockClear();
  const original = console.error;
  errorSpy = jest.spyOn(console, 'error').mockImplementation((...args) => {
    if (String(args[0]).startsWith('react-test-renderer is deprecated.')) return;
    original(...args);
  });
});
afterEach(async () => {
  if (tree) await act(async () => tree.unmount());
  errorSpy.mockRestore();
});
async function mount(component: React.ComponentType) {
  await act(async () => { tree = TestRenderer.create(React.createElement(component)); });
}
function button(key: string) {
  return tree.root.findAllByType('Button' as never).find(b => b.props.title === key);
}
function generateAction(): TypedAction {
  act(() => button('host.proof.actionInput.generate')!.props.onPress());
  return mockNavigate.mock.calls.at(-1)![1].action;
}

describe('standalone GIWA action input', () => {
  it('opens action inputs directly from the GIWA circuit card', async () => {
    await mount(LaboratoryScreen);
    const card = tree.root.findByProps({testID: 'proof-card-giwa_attestation'});
    act(() => card.props.onPress());
    expect(mockNavigate).toHaveBeenCalledWith('ActionInput', {circuit: 'giwa_attestation'});
  });

  it('builds a readable Deposit request on GIWA without a relay request', async () => {
    await mount(ActionInputScreen);
    const action = generateAction();
    const signed = whatTheWalletSigns('0x' + '00'.repeat(32), action);
    expect(mockNavigate.mock.calls.at(-1)![1].circuitId).toBe('giwa_attestation');
    expect(signed.method).toBe('eth_signTypedData_v4');
    expect(JSON.parse(signed.params[0] as string)).toMatchObject({
      domain: {name: 'MyVault', chainId: 91342},
      primaryType: 'Deposit', message: {amount: '1000000', nonce: '1'},
    });
  });

  it('offers the action-binding Laboratory circuits, each signing for its own chain', async () => {
    await mount(ActionInputScreen);
    const select = tree.root.findAllByType('Select' as never).find(s => s.props.label === 'host.proof.actionInput.circuitLabel');
    expect(select).toBeDefined();
    expect(select!.props.options.map((o: {value: string}) => o.value)).toEqual(['giwa_attestation', 'dojang_playground', 'binance_attestation']);
    expect(generateAction().domain.chainId).toBe(91342);

    act(() => select!.props.onChange('dojang_playground'));
    const action = generateAction();
    expect(mockNavigate.mock.calls.at(-1)![1].circuitId).toBe('dojang_playground');
    expect(action.domain.chainId).toBe(91342);

    act(() => select!.props.onChange('binance_attestation'));
    const binance = generateAction();
    expect(mockNavigate.mock.calls.at(-1)![1].circuitId).toBe('binance_attestation');
    expect(binance.domain.chainId).toBe(97);
  });

  it('opens action inputs directly from the Dojang Playground card', async () => {
    await mount(LaboratoryScreen);
    act(() => tree.root.findByProps({testID: 'proof-card-dojang_playground'}).props.onPress());
    expect(mockNavigate).toHaveBeenCalledWith('ActionInput', {circuit: 'dojang_playground'});
  });

  it('keeps an explicit way to generate GIWA identity without an action', async () => {
    await mount(ActionInputScreen);
    const identity = button('host.proof.actionInput.identityOnly');
    expect(identity).toBeDefined();
    act(() => identity!.props.onPress());
    expect(mockNavigate).toHaveBeenCalledWith('ProofGeneration', {circuitId: 'giwa_attestation'});
  });
});

describe('GIWA wallet request', () => {
  it('switches to GIWA before asking the wallet to sign typed action data', async () => {
    let hook!: UseGiwaKycReturn;
    function Harness() { hook = useGiwaKyc(); return null; }
    await mount(Harness);
    const calls: Array<{method: string; params?: unknown[]}> = [];
    const wallet = {
      request: async (request: {method: string; params?: unknown[]}) => {
        calls.push(request);
        if (request.method === 'eth_chainId') return '0x1';
        if (request.method === 'wallet_switchEthereumChain') return null;
        throw new Error('Signature prompt captured; test stops before signing');
      },
    };
    const action = {
      domain: {name: 'MyVault', version: '1', chainId: 91342, verifyingContract: '0x0000000000000000000000000000000000000000'},
      types: {Deposit: [{name: 'amount', type: 'uint256'}, {name: 'nonce', type: 'uint256'}]},
      primaryType: 'Deposit', message: {amount: '1000000', nonce: '1'},
    };
    const userAddress = '0x2222222222222222222222222222222222222222';
    const requestId = '3f2b8c1e-9d4a-4f6b-8e2c-1a7d5b9c0e4f';
    await act(async () => hook.generateProofWithSteps({
      userAddress,
      rawTransaction: 'validated-by-fixture', signerIndex: 0, scopeString: 'standalone-test',
      requestId,
      oprfDomain: 'zkproofport.app',
      action,
      appAttest: {witness: giwaTestWitness({circuit: 'giwa_attestation', wallet: userAddress, scope: 'standalone-test', requestId, action})},
    }, wallet, () => {}));
    expect(calls.map(c => c.method)).toEqual(['eth_chainId', 'wallet_switchEthereumChain', 'eth_signTypedData_v4']);
    expect(calls[1].params).toEqual([{chainId: '0x164ce'}]);
    expect(JSON.parse(calls[2].params![1] as string)).toMatchObject({domain: {chainId: 91342}, primaryType: 'Deposit'});
  });
});
