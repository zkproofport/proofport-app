/**
 * A failed attestation lookup shows its error, and the wallet picker opens
 * only once that error has left the screen.
 *
 * THE DEFECT (iPhone, 2026-12-13, local build of e70807f). With the wrong
 * wallet connected, the GIWA lookup found nothing; the screen reopened the
 * wallet picker and showed E2005 in the same tick. Both are native modals:
 * UIKit refused the ErrorModal ("already presenting"), React Native still
 * thought it was up, the next error (E2014) never appeared, and after the
 * person picked the right wallet and finished the proof the app took no
 * touches at all.
 *
 * The real screen, the real wallet gate, the real error bridge, the real
 * ErrorProvider and the real ErrorModal run here. Stubbed: the wallet's
 * connect (the picker) and disconnect, the lookups, and the proof hooks.
 *
 * EDGE-CASE MATRIX (CLAUDE.md) -> coverage here
 *   contract   -> each caller of recordLookupFailure (Coinbase KYC, Coinbase
 *                 Country, GIWA; Dojang; Human Passport) shows the error and
 *                 the picker stays closed until the dismissal, then opens once
 *   platform   -> iOS waits for the modal's onDismiss after OK; Android opens
 *                 on OK
 *   empty      -> a failure that is not about the wallet (Dojang lookup that
 *                 did not finish; Human Passport refused on one chain while
 *                 another qualifies) opens no picker at all
 *   integrity  -> the post-picker latch survives the reordering: picking
 *                 another wallet after the dismissal retries with that wallet
 *   reconnect  -> a session that cannot sign (E4005, 2026-12-22) shows the
 *                 error, drops the session, opens the picker, and the SAME
 *                 wallet connecting again starts the proof again; twice in a
 *                 row works; a real decline drops nothing
 *   button     -> after the first binding a failed attempt offers Retry, not
 *                 Connect wallet for the wallet already connected
 *   hostile / UTF-8 / large / authz -> N/A: no input of the person's here
 */
import React from 'react';
import {act, create, type ReactTestRenderer} from 'react-test-renderer';
import type {ProofStackParamList} from '../../navigation/types';

type Step = {id: string; label: string; status: string; detail?: string; code?: string};

const mockPlatform: {OS: 'ios' | 'android'} = {OS: 'ios'};
const mockGenerate = jest.fn();
const mockNoop = jest.fn();
const mockConnect = jest.fn();
const mockDisconnect = jest.fn();
const mockGetProvider = jest.fn();
const mockFindAttestation = jest.fn();
const mockFindDojang = jest.fn();
const mockFindPassport = jest.fn();
const mockSurvey = jest.fn();
const mockNavigate = {navigate: jest.fn()};
const mockT = (key: string, opts?: {defaultValue?: string}) => opts?.defaultValue ?? key;
const ACCOUNT = '0xdb78799b00000000000000000000000000000001';
const OTHER = '0x3333333333333333333333333333333333333333';
let mockAccount: string | null = ACCOUNT;
/** The wallet stored for the circuit's group. */
let mockBound: string | null = ACCOUNT;
let mockSteps: Step[] = [];
const mockRoute: {params: ProofStackParamList['ProofGeneration']} = {params: {circuitId: 'coinbase_attestation'}};
/** What happened, in order: the error appearing and the picker opening. */
const mockOrder: string[] = [];

const mockProofHook = () => ({proofSteps: mockSteps, parsedProof: null, isLoading: false,
  generateProofWithSteps: mockGenerate, resetProofCache: mockNoop, signalHash: null});

jest.mock('react-native-safe-area-context', () => ({SafeAreaView: 'SafeAreaView', useSafeAreaInsets: () => ({top: 0, bottom: 0, left: 0, right: 0})}));
jest.mock('react-native', () => ({
  NativeModules: {}, AppState: {addEventListener: () => ({remove: () => {}})},
  Modal: 'Modal',
  View: 'View', Text: 'Text', TouchableOpacity: 'TouchableOpacity', SafeAreaView: 'SafeAreaView', ScrollView: 'ScrollView', ActivityIndicator: 'ActivityIndicator',
  StyleSheet: {create: (styles: unknown) => styles, absoluteFill: {}, absoluteFillObject: {}}, Alert: {alert: jest.fn()},
  Animated: {View: 'AnimatedView', Value: class {interpolate() {return 0;}},
    timing: () => ({}), loop: () => ({start() {}, stop() {}})},
  get Platform() {
    return mockPlatform;
  },
}));
jest.mock('../../components/ProofProgressCard', () => ({ProofProgressCard: 'ProofProgressCard'}));
jest.mock('react-native-linear-gradient', () => 'LinearGradient');
jest.mock('../../components/ui', () => ({Button: 'Button', Card: 'Card', StepIndicator: 'StepIndicator', LiveLogsPanel: 'LiveLogsPanel'}));
jest.mock('@react-navigation/native', () => ({useNavigation: () => mockNavigate, useRoute: () => mockRoute}));
jest.mock('react-i18next', () => ({useTranslation: () => ({t: mockT})}));
jest.mock('../../context', () => ({useThemeColors: () => ({colors: jest.requireActual('../../theme').darkColors})}));
jest.mock('../../hooks', () => ({
  useCoinbaseKyc: () => mockProofHook(), useCoinbaseCountry: () => mockProofHook(),
  useOidcDomain: () => mockProofHook(), useGiwaKyc: () => mockProofHook(), useDojangPlayground: () => mockProofHook(), useHumanPassport: () => mockProofHook(), useBinanceKyc: () => mockProofHook(),
  useGoogleAuth: () => ({isReady: true, promptSignIn: mockNoop}),
  useMicrosoftAuth: () => ({isReady: true, promptSignIn: mockNoop}),
  useWallet: () => ({account: mockAccount, isReady: true, getProvider: mockGetProvider, connect: mockConnect, disconnect: mockDisconnect}),
  useLogs: () => ({logs: [], addLog: mockNoop, clearLogs: mockNoop}),
  useDeepLink: jest.requireActual('../../hooks/useDeepLink').useDeepLink,
  useSettings: () => ({settings: {confirmBeforeGenerate: false}}),
}));
jest.mock('../../utils', () => {
  class DojangIssuanceError extends Error {
    kind: string;
    constructor(kind: string, message: string) { super(message); this.kind = kind; }
  }
  return {
    findAttestationTransaction: (...args: unknown[]) => mockFindAttestation(...args),
    findGiwaAttestationTransaction: (...args: unknown[]) => mockFindAttestation(...args),
    findDojangPlaygroundIssuance: (...args: unknown[]) => mockFindDojang(...args),
    DojangIssuanceError,
    SELECTOR_ATTEST_ACCOUNT: '0x1', SELECTOR_ATTEST_COUNTRY: '0x2',
  };
});
jest.mock('../../appAttest/giwaStatement', () => ({prepareGiwaStatement: jest.fn()}));
jest.mock('../../utils/humanPassport', () => {
  class HumanPassportError extends Error {
    code: string;
    constructor(code: string, message: string) { super(message); this.code = code; }
  }
  return {
    findHumanPassportScore: (...args: unknown[]) => mockFindPassport(...args),
    surveyHumanPassportChains: (...args: unknown[]) => mockSurvey(...args),
    preselectPassportChain: jest.requireActual('../../utils/humanPassport').preselectPassportChain,
    HumanPassportError,
  };
});
jest.mock('@react-native-async-storage/async-storage', () => ({__esModule: true, default: {
  getItem: async () => null, setItem: async () => undefined, removeItem: async () => undefined,
}}));
jest.mock('../../stores', () => ({
  settingsStore: {get: async () => ({autoSaveProofs: false})},
  proofHistoryStore: {add: jest.fn().mockResolvedValue({id: 'h'}), update: jest.fn().mockResolvedValue(undefined)},
  // The connected wallet is the one bound to the circuit: the gate proceeds.
  getCircuitWalletEntry: async () => (mockBound ? {address: mockBound, expired: false} : null),
  setCircuitWallet: async (_key: string, address: string) => { mockBound = address; },
  clearCircuitWallet: async () => undefined,
}));
jest.mock('../../stores/circuitWalletStore', () => ({
  getCircuitWallet: async () => mockBound, walletGroupKey: (c: string) => `group:${c}`,
}));
jest.mock('../../config', () => ({
  canonicalCircuitId: jest.requireActual('../../config/circuitIds').canonicalCircuitId,
  getNetworkConfigForCircuit: () => ({name: 'Test', chainId: 1, explorerUrl: ''}),
  getVerifierAddressSync: () => '0x2222222222222222222222222222222222222222',
}));
jest.mock('../../utils/circuit', () => ({getCircuitDisplayName: () => 'Circuit'}));
jest.mock('../../appAttest/coinbaseKycStatement', () => ({prepareCoinbaseKycStatement: jest.fn()}));
jest.mock('../../oidc/oidcAppSigner', () => ({prepareOidcAppSigner: jest.fn()}));

import {ProofGenerationScreen} from '../proof/ProofGenerationScreen';
import {ErrorProvider} from '../../context/ErrorContext';
import {ErrorModal} from '../../components/ErrorModal';
import {resetErrorBridge, walletPickerOpenChanged} from '../../utils/errorBridge';
import {clearActiveProofRequest} from '../../stores/activeProofRequestStore';
import {resetRelayAnswersForTests} from '../../utils/relayAnswer';

let tree: ReactTestRenderer | null = null;
let spies: jest.SpyInstance[] = [];

beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  jest.useFakeTimers();
  jest.clearAllMocks();
  resetErrorBridge();
  resetRelayAnswersForTests();
  clearActiveProofRequest();
  mockPlatform.OS = 'ios';
  mockOrder.length = 0;
  tree = null;
  mockConnect.mockImplementation(async () => {
    mockOrder.push(errorVisible() ? 'picker OVER the error' : 'picker');
  });
  mockSteps = [];
  mockBound = ACCOUNT;
  mockAccount = ACCOUNT;
  mockDisconnect.mockImplementation(async () => {
    mockAccount = null;
  });
  mockGetProvider.mockResolvedValue({send: jest.fn()});
  mockFindAttestation.mockResolvedValue(null);
  mockSurvey.mockResolvedValue([8453, 10, 42161, 59144, 534352, 324].map(chainId => ({chainId, state: 'none'})));
  spies = [
    jest.spyOn(console, 'error').mockImplementation(() => {}),
    jest.spyOn(console, 'log').mockImplementation(() => {}),
  ];
});
afterEach(() => {
  if (tree) act(() => tree!.unmount());
  tree = null;
  resetErrorBridge();
  jest.useRealTimers();
  spies.forEach(s => s.mockRestore());
});

function errorModal() {
  return tree!.root.findByType('Modal' as never);
}
function errorVisible(): boolean {
  return !!tree && errorModal().props.visible === true;
}
function errorCode(): string {
  return tree!.root.findAllByType('Text' as never)
    .map(n => [n.props.children].flat().join(''))
    .find(s => s.startsWith('host.errors.codeLine')) ?? '';
}

async function mount(circuitId: string, extra: Partial<ProofStackParamList['ProofGeneration']> = {}) {
  mockRoute.params = {circuitId, ...extra} as ProofStackParamList['ProofGeneration'];
  await act(async () => {
    tree = create(
      React.createElement(ErrorProvider, null,
        React.createElement(ProofGenerationScreen),
        React.createElement(ErrorModal)),
    );
  });
  await act(async () => {await jest.advanceTimersByTimeAsync(600);});
}

/** The in-app start: the screen's first button. */
async function start() {
  await act(async () => {await tree!.root.findAllByType('Button' as never)[0].props.onPress();});
  await act(async () => {await jest.advanceTimersByTimeAsync(10);});
}

/** The ErrorModal's OK, and on iOS the sheet finishing its slide-out. */
async function tapOk() {
  await act(async () => {errorModal().findByType('TouchableOpacity' as never).props.onPress();});
}
async function nativeDismissed() {
  await act(async () => {errorModal().props.onDismiss();});
}

async function expectPickerOnlyAfterTheError() {
  expect(errorVisible()).toBe(true);
  expect(mockDisconnect).toHaveBeenCalledTimes(1);
  // THE DEFECT: the picker opened in the same tick as the error.
  expect(mockConnect).not.toHaveBeenCalled();
  await tapOk();
  expect(errorVisible()).toBe(false);
  if (mockPlatform.OS === 'ios') {
    // Hidden in React, still on screen in UIKit until onDismiss.
    expect(mockConnect).not.toHaveBeenCalled();
    await nativeDismissed();
  }
  expect(mockConnect).toHaveBeenCalledTimes(1);
  expect(mockOrder).toEqual(['picker']);
}

describe.each(['ios', 'android'] as const)('on %s', os => {
  beforeEach(() => {
    mockPlatform.OS = os;
  });

  it.each([
    ['Coinbase KYC', 'coinbase_attestation', {}],
    ['Coinbase Country', 'coinbase_country_attestation', {countryInputs: {countryList: ['KR'], isIncluded: true}}],
    ['GIWA', 'giwa_attestation', {}],
  ])('%s with no attestation: E2005 first, the picker after it is dismissed', async (_label, circuit, extra) => {
    await mount(circuit, extra as never);
    await start();
    expect(errorCode()).toContain('host.errors.codeLine');
    await expectPickerOnlyAfterTheError();
  });

  it('Dojang Playground with no issuance: E2007 first, the picker after it is dismissed', async () => {
    const {DojangIssuanceError} = jest.requireMock('../../utils');
    mockFindDojang.mockRejectedValue(new DojangIssuanceError('none', 'No Dojang Playground issuance'));
    await mount('dojang_playground');
    await start();
    await expectPickerOnlyAfterTheError();
  });

  it('Human Passport with no score on any chain: E2021 first, the picker after it is dismissed', async () => {
    const {HumanPassportError} = jest.requireMock('../../utils/humanPassport');
    mockFindPassport.mockRejectedValue(new HumanPassportError('E2021', 'No unexpired Human Passport score'));
    await mount('human_passport_score', {passportInputs: {minScore: 20, chainId: 59144}});
    await start();
    await expectPickerOnlyAfterTheError();
  });
});

describe('failures that are not about the wallet open no picker', () => {
  it('a Dojang lookup that did not finish', async () => {
    const {DojangIssuanceError} = jest.requireMock('../../utils');
    mockFindDojang.mockRejectedValue(new DojangIssuanceError('lookup', 'RPC timed out'));
    await mount('dojang_playground');
    await start();
    expect(errorVisible()).toBe(true);
    await tapOk();
    await nativeDismissed();
    expect(mockDisconnect).not.toHaveBeenCalled();
    expect(mockConnect).not.toHaveBeenCalled();
  });

  it('a Human Passport chain refused while another qualifies (back to the chain picker, no error)', async () => {
    const {HumanPassportError} = jest.requireMock('../../utils/humanPassport');
    mockSurvey.mockResolvedValue([8453, 10, 42161, 59144, 534352, 324].map(chainId => (chainId === 10
      ? {chainId, state: 'found', score: 300000, expirationTime: 8_000_000_000}
      : {chainId, state: 'none'})));
    mockFindPassport.mockRejectedValue(new HumanPassportError('E2021', 'refused on 59144'));
    await mount('human_passport_score', {passportInputs: {minScore: 20, chainId: 59144}});
    await start();
    expect(errorVisible()).toBe(false);
    expect(mockConnect).not.toHaveBeenCalled();
  });
});

function rerender() {
  return act(async () => {tree!.update(
    React.createElement(ErrorProvider, null, React.createElement(ProofGenerationScreen), React.createElement(ErrorModal)),
  );});
}

it('the post-picker retry still runs: another wallet picked after the dismissal is looked up', async () => {
  await mount('giwa_attestation');
  await start();
  await rerender();
  await tapOk();
  await nativeDismissed();
  expect(mockConnect).toHaveBeenCalledTimes(1);
  expect(mockFindAttestation).toHaveBeenCalledTimes(1);
  // The person picks another wallet in the picker.
  mockAccount = OTHER;
  await rerender();
  await act(async () => {await jest.advanceTimersByTimeAsync(400);});
  expect(mockFindAttestation).toHaveBeenCalledTimes(2);
  expect(mockFindAttestation).toHaveBeenLastCalledWith(OTHER, expect.any(Function));
});

describe('a wallet session that cannot sign', () => {
  const buttonTitles = () => tree!.root.findAllByType('Button' as never).map(b => b.props.title);
  async function failSigning(step: Partial<Step>) {
    mockSteps = [{id: 'sign', label: 'Sign', status: 'error', ...step}];
    await rerender();
  }
  async function reconnect(address: string) {
    await rerender();
    await tapOk();
    await nativeDismissed();
    // What WalletPickerPresence reports: the picker came up, then closed.
    await act(async () => {
      walletPickerOpenChanged(true);
      walletPickerOpenChanged(false);
      await jest.advanceTimersByTimeAsync(2000);
    });
    mockAccount = address;
    mockSteps = [];
    await rerender();
    await act(async () => {await jest.advanceTimersByTimeAsync(400);});
  }
  beforeEach(() => {
    mockFindAttestation.mockResolvedValue({rawTransaction: '0x02', attestation: {id: '0xa1'}});
  });

  it('shows E4005, then reconnects and starts again with the same wallet, as often as needed', async () => {
    await mount('coinbase_attestation');
    await start();
    expect(mockGenerate).toHaveBeenCalledTimes(1);
    for (let round = 1; round <= 2; round++) {
      await failSigning({code: 'E4005', detail: 'The network was added'});
      expect(errorVisible()).toBe(true);
      expect(mockDisconnect).toHaveBeenCalledTimes(round);
      expect(mockConnect).toHaveBeenCalledTimes(round - 1);
      await reconnect(ACCOUNT);
      expect(mockConnect).toHaveBeenCalledTimes(round);
      expect(mockGenerate).toHaveBeenCalledTimes(round + 1);
      expect(mockGenerate.mock.calls[round][0]).toMatchObject({userAddress: ACCOUNT});
    }
    expect(mockOrder).toEqual(['picker', 'picker']);
  });

  it('a declined signature keeps the session and shows the translated line', async () => {
    await mount('coinbase_attestation');
    await start();
    await failSigning({detail: 'Signature rejected in the wallet: User rejected. (code 4001)'});
    const texts = tree!.root.findAllByType('Text' as never).map(n => [n.props.children].flat().join(''));
    expect(texts).toContain('host.proof.generation.walletDeclined');
    expect(texts.join(' ')).not.toContain('User rejected');
    expect(mockDisconnect).not.toHaveBeenCalled();
    expect(errorVisible()).toBe(false);
  });

  it('after the first binding, a failed attempt offers Retry for the wallet already connected', async () => {
    mockBound = null;
    mockAccount = null;
    await mount('coinbase_attestation');
    expect(buttonTitles()).toContain('host.proof.generation.connectWallet');
    await start();
    mockAccount = ACCOUNT;
    await rerender();
    await act(async () => {await jest.advanceTimersByTimeAsync(400);});
    expect(mockGenerate).toHaveBeenCalledTimes(1);
    await failSigning({detail: 'Signature failed: timeout'});
    await act(async () => {await jest.advanceTimersByTimeAsync(10);});
    expect(buttonTitles()).toContain('host.proof.generation.retryButton');
    expect(buttonTitles()).not.toContain('host.proof.generation.connectWallet');
  });
});
