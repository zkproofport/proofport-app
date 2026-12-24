/**
 * Every proof request a dApp sent through the relay gets exactly one answer
 * from the proof screen: `completed`, `error` (with the ErrorModal code the
 * person saw), or `cancelled` — zkproofport/proofport-app#2.
 *
 * The real screen, the real `useDeepLink`, the real once-only responder
 * (src/utils/relayAnswer.ts) and the real `sendProofResponseAndReturn` run
 * here. Stubbed: the proof hooks (their step list is driven by the test), the
 * wallet, the attestation lookups, the relay POST (`postRelayCallback`) and
 * the ErrorModal bridge.
 *
 * EDGE-CASE MATRIX (CLAUDE.md) → coverage here
 *   contract   → each failure path sends ONE error whose errorCode equals the
 *                code shown in the ErrorModal: hook step errors (vk, validate,
 *                sign, storage, proof, OIDC validate), thrown error, no
 *                attestation, Dojang none / lookup failed, no wallet provider,
 *                missing country inputs, unreadable settings,
 *                OIDC sign-in failed / not ready, unknown circuit,
 *                OIDC token without this request's nonce (E2012), OIDC
 *                request with a non-UUID id / unknown provider / no scope (E2004)
 *   cancel     → wallet rejection, dismissed sign-in, leaving the screen
 *   success    → one `completed`, and leaving afterwards sends nothing more
 *   race       → the hook's error step AND the thrown error in one attempt
 *                send one answer; re-renders send nothing more
 *   retry      → after the answer, Retry starts nothing, sends nothing, and
 *                shows E1007
 *   empty      → a standalone proof (no request) that fails sends nothing
 *   409        → timed out shows E1003 after the failure
 *   external   → the callback POST failing does not crash the screen and is
 *                logged
 *   integrity  → every step id any proof hook declares has a code
 *   Human Passport dApp request (TestFlight 1.4.6 (20), 2026-11-03: proved,
 *   then answered E2016 proof_package_unstated) → a proof is answered
 *                completed / standard / the standard verifier; the chain
 *                picker opens before anything is proved and nothing continues
 *                without a chain; no score anywhere (nothing preselected),
 *                only below the threshold (row says so, E2022), a lookup
 *                error on one chain (row says so, still choosable), the whole
 *                lookup failing, a chosen chain with no score (E2021), leaving
 *                while choosing (cancelled), the request expiring while
 *                choosing (E1003), a choice made for another wallet (asked
 *                again), an invalid threshold (E2004, no chain asked)
 *   chosen chain refused (E2021/E2022) → back to the picker, wallet kept,
 *                request open, while another chain qualifies or could not be
 *                checked; answered with the code otherwise, and the wallet
 *                binding dropped only when no chain holds any score; the
 *                same on the in-app path
 *   boundary / UTF-8 / very large / hostile → in relayAnswer.test.ts, where
 *                the payload is built; authz → N/A, no caller identity here
 */
import React from 'react';
import * as fs from 'fs';
import * as path from 'path';
import {act, create, type ReactTestRenderer} from 'react-test-renderer';
import type {ProofStackParamList} from '../../navigation/types';
import type {ProofRequest} from '../../utils/deeplink';

type Step = {id: string; label: string; status: string; detail?: string; code?: string; deviceCheckReason?: string};

const mockGenerate = jest.fn();
const mockSignIn = jest.fn();
const mockMsSignIn = jest.fn();
const mockReset = jest.fn();
const mockNoop = jest.fn();
const mockPost = jest.fn();
const mockShowError = jest.fn();
const mockSettingsGet = jest.fn();
const mockRunGate = jest.fn();
const mockGetProvider = jest.fn();
const mockFindAttestation = jest.fn();
const mockGiwaStatement = jest.fn();
const mockFindDojang = jest.fn();
const mockFindPassport = jest.fn();
const mockSurvey = jest.fn();
const mockRecordLookupFailure = jest.fn();
const mockReconnectWallet = jest.fn().mockResolvedValue(undefined);
const mockStatement = jest.fn();
const mockPrepareOidcSigner = jest.fn();
const mockOidcSigner = jest.fn();
const mockNavigate = {navigate: jest.fn()};
const mockT = (key: string, opts?: {defaultValue?: string}) => opts?.defaultValue ?? key;
const ACCOUNT = '0x1111111111111111111111111111111111111111';
let mockSteps: Step[] = [];
/** A full public-input vector: the screen reads the proof's OPRF nullifier by the circuit's layout. */
const publicInputsOf = (n: number) => Array.from({length: n}, (_v, i) => '0x' + (i + 1).toString(16).padStart(64, '0'));
let mockParsedProof: {proofHex: string; publicInputsHex: string[]; numPublicInputs: number; signerVariant: string} | null = null;
let mockAuthReady = true;
const CALLBACK = 'https://relay.zkproofport.app/api/v1/proof/callback';
const mockRoute: {params: ProofStackParamList['ProofGeneration']} = {params: {circuitId: 'coinbase_attestation'}};

const mockProofHook = () => ({proofSteps: mockSteps, parsedProof: mockParsedProof, isLoading: false,
  generateProofWithSteps: mockGenerate, resetProofCache: mockReset, signalHash: null});

jest.mock('react-native-safe-area-context', () => ({SafeAreaView: 'SafeAreaView', useSafeAreaInsets: () => ({top: 0, bottom: 0, left: 0, right: 0})}));
jest.mock('react-native', () => ({
  NativeModules: {}, AppState: {addEventListener: () => ({remove: () => {}})},
  View: 'View', Text: 'Text', TouchableOpacity: 'TouchableOpacity', SafeAreaView: 'SafeAreaView', ScrollView: 'ScrollView', ActivityIndicator: 'ActivityIndicator',
  StyleSheet: {create: (styles: unknown) => styles, absoluteFill: {}, absoluteFillObject: {}}, Alert: {alert: jest.fn()},
  Animated: {View: 'AnimatedView', Value: class {interpolate() {return 0;}},
    timing: () => ({}), loop: () => ({start() {}, stop() {}})},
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
  useGoogleAuth: () => ({isReady: mockAuthReady, promptSignIn: mockSignIn}),
  useMicrosoftAuth: () => ({isReady: mockAuthReady, promptSignIn: mockMsSignIn}),
  useWallet: () => ({account: ACCOUNT, isReady: true, getProvider: mockGetProvider, connect: mockNoop, disconnect: mockNoop}),
  useLogs: () => ({logs: [], addLog: mockNoop, clearLogs: mockNoop}),
  useDeepLink: jest.requireActual('../../hooks/useDeepLink').useDeepLink,
  useSettings: () => ({settings: {confirmBeforeGenerate: false}}),
}));
jest.mock('../../hooks/useCircuitWalletGate', () => ({useCircuitWalletGate: () => ({
  runGate: mockRunGate, recordLookupFailure: mockRecordLookupFailure, reconnectWallet: (...a: unknown[]) => { mockReconnectWallet(...a); return Promise.resolve(); }, wasFailedAddress: () => false, isPostPicker: false,
})}));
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
// GIWA KYC / Dojang Playground v2's device statement (reads EAS, then the device signs).
jest.mock('../../appAttest/giwaStatement', () => ({
  prepareGiwaStatement: (...args: unknown[]) => mockGiwaStatement(...args),
}));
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
jest.mock('../../utils/errorBridge', () => ({showGlobalError: (...args: unknown[]) => mockShowError(...args)}));
jest.mock('../../utils/deeplink', () => ({
  ...jest.requireActual('../../utils/deeplink'),
  postRelayCallback: (...args: unknown[]) => mockPost(...args),
  checkRelayCallbackUrl: () => ({trusted: true, relayBaseUrl: 'https://relay.zkproofport.app'}),
}));
jest.mock('@react-native-async-storage/async-storage', () => ({__esModule: true, default: {
  getItem: async () => null, setItem: async () => undefined, removeItem: async () => undefined,
}}));
jest.mock('../../stores', () => ({
  settingsStore: {get: () => mockSettingsGet()},
  proofHistoryStore: {add: jest.fn().mockResolvedValue({id: 'h'}), update: jest.fn().mockResolvedValue(undefined)},
}));
jest.mock('../../stores/circuitWalletStore', () => ({
  getCircuitWallet: async () => ACCOUNT, walletGroupKey: () => 'group',
}));
jest.mock('../../config', () => ({
  canonicalCircuitId: jest.requireActual('../../config/circuitIds').canonicalCircuitId,
  getNetworkConfigForCircuit: () => ({name: 'Test', chainId: 1, explorerUrl: ''}),
  getVerifierAddressSync: () => '0x2222222222222222222222222222222222222222',
}));
jest.mock('../../utils/circuit', () => ({getCircuitDisplayName: () => 'Circuit'}));
// Coinbase KYC v2's App Attest statement (the native module is not here).
jest.mock('../../appAttest/coinbaseKycStatement', () => ({
  prepareCoinbaseKycStatement: (...args: unknown[]) => mockStatement(...args),
}));
// The OIDC provider-key signer (App Attest), prepared before the sign-in sheet.
jest.mock('../../oidc/oidcAppSigner', () => ({
  prepareOidcAppSigner: (...args: unknown[]) => mockPrepareOidcSigner(...args),
}));

import {ProofGenerationScreen, STEP_ERROR_CODE} from '../proof/ProofGenerationScreen';
import {WALLET_REJECTED_PREFIX} from '../../utils/walletRejection';
import {resetRelayAnswersForTests} from '../../utils/relayAnswer';
import {clearActiveProofRequest} from '../../stores/activeProofRequestStore';
import {deriveOidcNonce} from '../../oidc/oidcNonce';
import {jwt} from '../../oidc/__tests__/jwt';

function request(circuit: ProofRequest['circuit'], inputs: Record<string, unknown> = {scope: 'scope'}): ProofRequest {
  // ASCII letters, digits and '-' only: the id is in signal_hash's preimage (utils/signalHash.ts).
  // A wallet credential request names its OPRF domain (the dApp's); OIDC's does not.
  const withDomain = circuit === 'oidc_domain_attestation' ? inputs : {oprfDomain: 'dapp.example', ...inputs};
  return {requestId: `req-${circuit.replace(/_/g, '-')}`, circuit, callbackUrl: CALLBACK, createdAt: 1, inputs: withDomain} as ProofRequest;
}

/** The relay mints uuidv4 request ids; an OIDC request's nonce is derived from one. */
const OIDC_RID = '7f3c2a10-5b6e-4d8f-9a1b-2c3d4e5f6a7b';
function oidcRequest(inputs: Record<string, unknown> = {scope: 's', provider: 'google'}): ProofRequest {
  return {...request('oidc_domain_attestation', inputs), requestId: OIDC_RID};
}

/** A provider that honours the nonce it was asked for. */
const tokenFor = async (nonce: string) => ({token: jwt({nonce, email: 'a@corp.com'})});

let tree: ReactTestRenderer | null;
let errors: jest.SpyInstance;
let logs: jest.SpyInstance;

beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  jest.useFakeTimers();
  jest.clearAllMocks();
  resetRelayAnswersForTests();
  clearActiveProofRequest();
  tree = null;
  mockSteps = [];
  mockParsedProof = null;
  mockAuthReady = true;
  mockPost.mockResolvedValue({kind: 'delivered', status: 200});
  mockSettingsGet.mockResolvedValue({autoSaveProofs: false});
  mockRunGate.mockResolvedValue({address: ACCOUNT});
  mockGetProvider.mockResolvedValue({send: jest.fn()});
  mockFindAttestation.mockResolvedValue({rawTransaction: '0xraw', attestation: {id: `0x${'ab'.repeat(32)}`}});
  mockGiwaStatement.mockResolvedValue({clientData: new Uint8Array(233), attestedAt: 1});
  mockFindDojang.mockResolvedValue({rawTransaction: '0xraw', attestationUid: `0x${'cd'.repeat(32)}`});
  mockFindPassport.mockResolvedValue({request: {recipient: ACCOUNT}, head: {score: 300000}});
  mockSurvey.mockResolvedValue(SURVEY);
  mockStatement.mockResolvedValue({clientData: new Uint8Array(225), attestedAt: 1});
  mockPrepareOidcSigner.mockResolvedValue(mockOidcSigner);
  mockGenerate.mockResolvedValue(undefined);
  mockSignIn.mockImplementation(tokenFor);
  mockMsSignIn.mockImplementation(tokenFor);
  errors = jest.spyOn(console, 'error').mockImplementation(() => {});
  logs = jest.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => {
  // No answer this screen sends names a device-check service or build kind,
  // whatever the failure (user decision 2026-10-30).
  const {namesAService} = jest.requireActual('../../utils/neutralText');
  for (const body of mockPost.mock.calls.map(call => call[0] as {error?: unknown})) {
    if (typeof body.error === 'string') expect([body.error, namesAService(body.error)]).toEqual([body.error, false]);
  }
  // A failed lookup shows its error BEFORE asking the gate for a new picker:
  // the picker waits for that error to be dismissed (two native modals at
  // once froze the app, 2026-12-13; aFailedLookupOpensThePickerAfterTheError).
  const lookupFailed = mockRecordLookupFailure.mock.invocationCallOrder[0];
  if (lookupFailed !== undefined) {
    expect(mockShowError.mock.invocationCallOrder.some(at => at < lookupFailed)).toBe(true);
  }
  if (tree) act(() => tree!.unmount());
  jest.useRealTimers();
  errors.mockRestore();
  logs.mockRestore();
});

/** Six chains as the picker sees them: 10 holds 30 (newest meeting 20), 8453 a newer 15. */
const SURVEY = [
  {chainId: 8453, state: 'found', score: 150000, expirationTime: 9_000_000_000},
  {chainId: 10, state: 'found', score: 300000, expirationTime: 8_000_000_000},
  {chainId: 42161, state: 'none'},
  {chainId: 59144, state: 'unchecked', reason: 'timeout'},
  {chainId: 534352, state: 'none'},
  {chainId: 324, state: 'none'},
];

/** Bodies the relay received, in order. */
function answers(): Array<Record<string, unknown>> {
  return mockPost.mock.calls.map(call => call[0]);
}

/** A device-check reason that belongs to `code` (src/appAttest/deviceCheckReasons.ts). */
function reasonOf(code: string): string {
  const {DEVICE_CHECK_REASONS} = jest.requireActual('../../appAttest/deviceCheckReasons');
  const r = Object.keys(DEVICE_CHECK_REASONS).find(k => DEVICE_CHECK_REASONS[k] === code);
  if (!r) throw new Error(`No device-check reason for ${code}`);
  return r;
}

async function mount(circuitId: string, proofRequest?: ProofRequest, extra: Partial<ProofStackParamList['ProofGeneration']> = {}) {
  mockRoute.params = {circuitId, proofRequest, ...extra} as ProofStackParamList['ProofGeneration'];
  await act(async () => {tree = create(React.createElement(ProofGenerationScreen));});
  // Auto-start waits 500 ms; the wallet-bound check resolves first.
  await act(async () => {await jest.advanceTimersByTimeAsync(600);});
}

async function rerender() {
  await act(async () => {tree!.update(React.createElement(ProofGenerationScreen));});
  await act(async () => {await jest.advanceTimersByTimeAsync(10);});
}

/**
 * The hook reports a failed step the way the real hooks do: its step list
 * gains an `error` entry. Published in its own render, like a proof is in
 * approvedProofAutoStart.test.ts — a state change made inside a fake-timer
 * callback leaves React's passive effects unflushed under jest.
 */
async function failStep(id: string, detail: string) {
  mockSteps = [{id, label: id, status: 'error', detail}];
  await rerender();
}

function expectOneError(code: string) {
  expect(answers()).toHaveLength(1);
  expect(answers()[0]).toMatchObject({status: 'error', errorCode: code});
  // The dApp gets the code the person was shown.
  expect(mockShowError).toHaveBeenCalledWith(code, expect.any(String));
}

function continueButton() {
  return tree!.root.findAllByType('Button' as never)
    .find(button => button.props.title === 'host.proof.humanPassport.continueButton');
}

function chainRow(id: number) {
  return tree!.root.find(n => n.props.testID === `chain-row-${id}`);
}

function shownText(): string[] {
  return tree!.root.findAllByType('Text' as never).map(n => [n.props.children].flat().join(''));
}

/** Choose a chain on the picker (or keep the preselected one) and continue. */
async function chooseChain(id?: number) {
  if (id !== undefined) await act(async () => {chainRow(id).props.onPress();});
  await act(async () => {continueButton()!.props.onPress();});
  await act(async () => {await jest.advanceTimersByTimeAsync(10);});
}

function retryButton() {
  return tree!.root.findAllByType('Button' as never)
    .find(button => button.props.title === 'host.proof.generation.retryButton')!;
}

describe('a failed hook step answers once, with its code', () => {
  it.each([
    ['vk', 'E2002'],
    ['validate', 'E2005'],
    ['sign', 'E4002'],
    ['storage', 'E5001'],
    ['proof', 'E2001'],
    ['parse', 'E2001'],
  ])('step %s -> %s', async (step, code) => {
    await mount('coinbase_attestation', request('coinbase_attestation'));
    await failStep(step, `${step} broke`);
    expect(mockGenerate).toHaveBeenCalledTimes(1);
    expectOneError(code);
    expect(answers()[0].error).toBe(`${step} broke`);
    // More renders of the same failed step list send nothing more.
    await rerender();
    await rerender();
    expect(answers()).toHaveLength(1);
  });

  it('OIDC validate is a sign-in failure (E2008), not an attestation one', async () => {
    await mount('oidc_domain_attestation', oidcRequest());
    await failStep('validate', 'JWT expired');
    expectOneError('E2008');
  });

  it('a session that cannot sign (E4005) leaves the request open and reconnects; the request is answered once later', async () => {
    await mount('coinbase_attestation', request('coinbase_attestation'));
    mockSteps = [{id: 'sign', label: 'sign', status: 'error', detail: 'network added', code: 'E4005'}];
    await rerender();
    await rerender();
    expect(answers()).toHaveLength(0);
    expect(mockReconnectWallet).toHaveBeenCalledTimes(1);
    expect(mockShowError).toHaveBeenCalledWith('E4005');
    act(() => tree!.unmount());
    tree = null;
    await act(async () => {});
    expect(answers()).toEqual([expect.objectContaining({status: 'cancelled'})]);
  });

  it('a rejection in the wallet answers cancelled, not error', async () => {
    await mount('coinbase_attestation', request('coinbase_attestation'));
    await failStep('sign', `${WALLET_REJECTED_PREFIX}: User rejected the request.`);
    expect(answers()).toEqual([expect.objectContaining({status: 'cancelled'})]);
    expect(answers()[0]).not.toHaveProperty('errorCode');
  });
});

describe('every inline failure path answers once, with its code', () => {
  it('a thrown error (outer catch) -> E2001', async () => {
    mockGenerate.mockRejectedValue(new Error('prover crashed'));
    await mount('coinbase_attestation', request('coinbase_attestation'));
    expectOneError('E2001');
    expect(answers()[0].error).toBe('prover crashed');
  });

  it('the hook marking an error step AND throwing in one attempt answers once', async () => {
    mockGenerate.mockRejectedValue(new Error('both'));
    await mount('coinbase_attestation', request('coinbase_attestation'));
    await failStep('proof', 'both');
    await rerender();
    expect(answers()).toHaveLength(1);
    expect(mockShowError).toHaveBeenCalledTimes(1);
  });

  it('no attestation -> E2005', async () => {
    mockFindAttestation.mockResolvedValue(null);
    await mount('coinbase_attestation', request('coinbase_attestation'));
    expectOneError('E2005');
    expect(mockGenerate).not.toHaveBeenCalled();
  });

  it('no Dojang Playground issuance -> E2007', async () => {
    const {DojangIssuanceError} = jest.requireMock('../../utils');
    mockFindDojang.mockRejectedValue(new DojangIssuanceError('none', 'no issuance'));
    await mount('dojang_playground', request('dojang_playground'));
    expectOneError('E2007');
  });

  it('a Dojang lookup that did not finish -> E3002', async () => {
    mockFindDojang.mockRejectedValue(new Error('rpc down'));
    await mount('dojang_playground', request('dojang_playground'));
    expectOneError('E3002');
  });

  it.each([['E2023', 'too large'], ['E3001', 'lookup did not finish']])(
    'a Human Passport lookup refused with %s answers once with it', async (code, message) => {
      const {HumanPassportError} = jest.requireMock('../../utils/humanPassport');
      mockFindPassport.mockRejectedValue(new HumanPassportError(code, message));
      await mount('human_passport_score', request('human_passport_score', {scope: 's', minScore: 20}));
      await chooseChain();
      expectOneError(code);
      expect(mockGenerate).not.toHaveBeenCalled();
    });

  it('an in-app proof uses the chain the person picked on the threshold screen, and asks for none here', async () => {
    await mount('human_passport_score', undefined, {passportInputs: {minScore: 20, chainId: 59144}});
    await act(async () => {await tree!.root.findAllByType('Button' as never)[0].props.onPress();});
    expect(mockSurvey).not.toHaveBeenCalled();
    expect(mockFindPassport).toHaveBeenCalledWith(ACCOUNT, 59144, 200000, expect.any(Number), expect.any(Function));
  });

  it('a Human Passport lookup that threw something else -> E3001', async () => {
    mockFindPassport.mockRejectedValue(new Error('socket hang up'));
    await mount('human_passport_score', request('human_passport_score', {scope: 's', minScore: 20}));
    await chooseChain();
    expectOneError('E3001');
  });

  it.each([[undefined], [0], ['20'], [20.00001]])('a Human Passport request with minScore %p -> E2004, no chain asked, nothing looked up', async minScore => {
    await mount('human_passport_score', request('human_passport_score', {scope: 's', minScore}));
    expectOneError('E2004');
    expect(mockSurvey).not.toHaveBeenCalled();
    expect(mockFindPassport).not.toHaveBeenCalled();
  });

  it('a Human Passport request proves with the requested threshold in score units, from the chosen chain', async () => {
    await mount('human_passport_score', request('human_passport_score', {scope: 's', minScore: 20.5}));
    await chooseChain(534352);
    expect(mockFindPassport).toHaveBeenCalledWith(ACCOUNT, 534352, 205000, expect.any(Number), expect.any(Function));
    expect(mockGenerate).toHaveBeenCalledTimes(1);
    expect(mockGenerate.mock.calls[0][0]).toMatchObject({userAddress: ACCOUNT, minScoreUnits: 205000, scopeString: 's'});
    expect(answers()).toHaveLength(0);
  });

  it('no wallet provider -> E4001', async () => {
    mockGetProvider.mockResolvedValue(null);
    await mount('coinbase_attestation', request('coinbase_attestation'));
    expectOneError('E4001');
  });

  // The OPRF domain is the dApp's own (src/oprf/requestNames.ts): a request
  // without a usable one is answered E1010 before any statement or signature.
  it.each([
    ['coinbase_attestation', {scope: 's', oprfDomain: undefined}],
    ['coinbase_attestation', {scope: 's', oprfDomain: ''}],
    ['coinbase_attestation', {scope: 's', oprfDomain: 'evil\u202Eppa.com'}],
    ['coinbase_attestation', {scope: 'x'.repeat(257)}],
    ['giwa_attestation', {scope: 's', oprfDomain: null}],
    ['dojang_playground', {scope: 's', oprfDomain: 'a'.repeat(257)}],
  ])('%s with an unusable OPRF name %p -> E1010, nothing signed', async (circuit, inputs) => {
    await mount(circuit, {...request(circuit as ProofRequest['circuit']), inputs} as ProofRequest);
    expectOneError('E1010');
    expect(mockGenerate).not.toHaveBeenCalled();
  });

  // GIWA KYC and the Dojang Playground: the device statement reads the
  // attestation fresh before anything is signed; a revoked, expired or
  // unreadable one is answered with its own code.
  it.each([
    ['giwa_attestation', 'revoked', 'E2025'], ['giwa_attestation', 'expired', 'E2026'], ['giwa_attestation', 'lookup', 'E3002'],
    ['giwa_attestation', 'other_attester', 'E2007'],
    ['dojang_playground', 'revoked', 'E2025'], ['dojang_playground', 'expired', 'E2026'], ['dojang_playground', 'lookup', 'E3002'],
  ] as const)(
    '%s whose attestation is %s -> %s, nothing signed or proved',
    async (circuit, kind, code) => {
      const {AttestationNotLiveError} = jest.requireActual('../../utils/easAttestationStatus');
      mockGiwaStatement.mockRejectedValue(new AttestationNotLiveError(kind, `attestation ${kind}`));
      await mount(circuit, request(circuit, {scope: 's', oprfDomain: 'Vote.Example'}));
      expectOneError(code);
      expect(mockGenerate).not.toHaveBeenCalled();
    },
  );

  it.each(['giwa_attestation', 'dojang_playground'] as const)(
    '%s: a device that cannot sign the statement is answered with the device code, nothing proved',
    async circuit => {
      const {AppAttestError} = jest.requireActual('../../appAttest/appAttestError');
      mockGiwaStatement.mockRejectedValue(new AppAttestError('ios_device_unsupported', 'no App Attest on this device'));
      await mount(circuit, request(circuit, {scope: 's', oprfDomain: 'Vote.Example'}));
      expectOneError('E2009');
      expect(mockGenerate).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['giwa_attestation', `0x${'ab'.repeat(32)}`],
    ['dojang_playground', `0x${'cd'.repeat(32)}`],
  ] as const)('%s: the statement is made for the attestation the search found, the gated wallet and this request, and handed to the hook', async (circuit, uid) => {
    await mount(circuit, request(circuit, {scope: 's', oprfDomain: 'Vote.Example'}));
    expect(mockGiwaStatement).toHaveBeenCalledTimes(1);
    expect(mockGiwaStatement.mock.calls[0][0]).toBe(circuit);
    expect(mockGiwaStatement.mock.calls[0][1]).toMatchObject({walletAddress: ACCOUNT, attestationUid: uid, scopeString: 's'});
    expect(mockGenerate).toHaveBeenCalledTimes(1);
    const given = mockGenerate.mock.calls[0][0] as {appAttest: {witness: unknown}; requestId: string};
    expect(given.appAttest.witness).toEqual({clientData: new Uint8Array(233), attestedAt: 1});
    expect(given.requestId).toBe((mockGiwaStatement.mock.calls[0][1] as {requestId: string}).requestId);
  });

  it('the hook gets the request\'s own OPRF domain, unchanged', async () => {
    await mount('giwa_attestation', request('giwa_attestation', {scope: 's', oprfDomain: 'Vote.Example'}));
    expect(mockGenerate).toHaveBeenCalledTimes(1);
    expect(mockGenerate.mock.calls[0][0]).toMatchObject({oprfDomain: 'Vote.Example', scopeString: 's'});
  });

  it('missing country inputs -> E2004', async () => {
    await mount('coinbase_country_attestation', request('coinbase_country_attestation', {scope: 's'}));
    expectOneError('E2004');
    expect(mockGenerate).not.toHaveBeenCalled();
  });

  it('unreadable settings -> E5002', async () => {
    mockSettingsGet.mockRejectedValue(new Error('storage unavailable'));
    await mount('coinbase_attestation', request('coinbase_attestation'));
    expectOneError('E5002');
  });

  it('OIDC sign-in failed -> E2008', async () => {
    mockSignIn.mockResolvedValue({error: 'keychain error -2', cancelled: false});
    await mount('oidc_domain_attestation', oidcRequest());
    expectOneError('E2008');
  });

  it('OIDC sign-in not ready -> E2008', async () => {
    mockAuthReady = false;
    await mount('oidc_domain_attestation', oidcRequest());
    expectOneError('E2008');
  });

  it('a dismissed OIDC sign-in answers cancelled', async () => {
    mockSignIn.mockResolvedValue({error: 'closed', cancelled: true});
    await mount('oidc_domain_attestation', oidcRequest());
    expect(answers()).toEqual([expect.objectContaining({status: 'cancelled'})]);
  });

  it('OIDC asks the provider for the nonce of THIS request and proves its token', async () => {
    await mount('oidc_domain_attestation', oidcRequest());
    expect(mockSignIn).toHaveBeenCalledWith(deriveOidcNonce('s', OIDC_RID));
    expect(mockGenerate).toHaveBeenCalledWith(
      expect.objectContaining({jwtToken: jwt({nonce: deriveOidcNonce('s', OIDC_RID), email: 'a@corp.com'}), scopeString: 's', nonce: deriveOidcNonce('s', OIDC_RID)}),
      expect.any(Function),
    );
  });

  it('OIDC hands the hook the App Attest signer prepared before sign-in', async () => {
    await mount('oidc_domain_attestation', oidcRequest());
    expect(mockPrepareOidcSigner).toHaveBeenCalledTimes(1);
    expect(mockPrepareOidcSigner.mock.invocationCallOrder[0]).toBeLessThan(mockSignIn.mock.invocationCallOrder[0]);
    expect(mockGenerate).toHaveBeenCalledWith(expect.objectContaining({providerKeySigner: mockOidcSigner}), expect.any(Function));
  });

  it.each([
    ['an Android phone or build the circuit does not accept', 'E2015'],
    ['Android attestation data the circuit cannot take', 'E2016'],
    ['a phone or simulator without App Attest', 'E2009'],
    ['a development App Attest key', 'E2014'],
    ['Apple App Attest unreachable', 'E3006'],
  ])('OIDC on %s -> %s before any sign-in, and nothing is proved', async (_label, code) => {
    const {AppAttestError} = jest.requireActual('../../appAttest/appAttestError');
    mockPrepareOidcSigner.mockRejectedValue(new AppAttestError(reasonOf(code), 'refused'));
    await mount('oidc_domain_attestation', oidcRequest());
    expectOneError(code);
    expect(mockSignIn).not.toHaveBeenCalled();
    expect(mockMsSignIn).not.toHaveBeenCalled();
    expect(mockGenerate).not.toHaveBeenCalled();
  });

  it.each([['E2009'], ['E2014'], ['E2015'], ['E2016'], ['E2017'], ['E3006'], ['E3008']])(
    'a device-check failure (%s) shows the code\'s own text on the screen, never the internal reason', async code => {
      const {AppAttestError} = jest.requireActual('../../appAttest/appAttestError');
      const reason = "This build's App Attest key is a development (sandbox) key; Coinbase KYC v2 accepts production keys only";
      mockPrepareOidcSigner.mockRejectedValue(new AppAttestError(reasonOf(code), reason));
      await mount('oidc_domain_attestation', oidcRequest());
      const shown = tree!.root.findAllByType('Text' as never).map(n => [n.props.children].flat().join(''));
      expect(shown).toContain(`host.errors.${code}.description`);
      expect(shown.some(text => text.includes(reason))).toBe(false);
      // The precise reason still reaches the log and the modal call (where
      // createAppError keeps it off screen, tested in deviceCheckScreensNameNoService).
      expect(mockShowError).toHaveBeenCalledWith(code, expect.stringContaining('sandbox'));
    });

  it('a non-device code still shows its own reason on the screen', async () => {
    mockGenerate.mockRejectedValue(new Error('prover crashed'));
    await mount('coinbase_attestation', request('coinbase_attestation'));
    const shown = tree!.root.findAllByType('Text' as never).map(n => [n.props.children].flat().join(''));
    expect(shown).toContain('prover crashed');
  });

  it.each([['E2014'], ['E3002'], ['E2008']])('an OIDC step failing with its own code %s answers that code', async code => {
    await mount('oidc_domain_attestation', oidcRequest());
    mockSteps = [{id: 'jwks', label: 'jwks', status: 'error', detail: 'refused', code}];
    await rerender();
    expectOneError(code);
  });

  it('OIDC microsoft signs in with Microsoft, with the same nonce rule', async () => {
    await mount('oidc_domain_attestation', oidcRequest({scope: 's', provider: 'microsoft'}));
    expect(mockSignIn).not.toHaveBeenCalled();
    expect(mockMsSignIn).toHaveBeenCalledWith(deriveOidcNonce('s', OIDC_RID));
  });

  it.each([
    ['no nonce', async () => ({token: jwt({email: 'a@corp.com'})})],
    ['another request’s nonce', async () => ({token: jwt({nonce: deriveOidcNonce('s', '00000000-0000-4000-8000-000000000000')})})],
    ['a Math.random-style nonce', async () => ({token: jwt({nonce: 'k3j4h5g6'})})],
  ])('OIDC token with %s -> E2012, and nothing is proved', async (_label, impl) => {
    mockSignIn.mockImplementation(impl);
    await mount('oidc_domain_attestation', oidcRequest());
    expectOneError('E2012');
    expect(mockGenerate).not.toHaveBeenCalled();
  });

  it.each([
    ['a request id that is not a UUID', {...oidcRequest(), requestId: 'req-oidc'}],
    ['an unknown provider', oidcRequest({scope: 's', provider: 'Microsoft'})],
    ['no scope', oidcRequest({provider: 'google'})],
  ])('OIDC with %s -> E2004 before any sign-in', async (_label, req) => {
    await mount('oidc_domain_attestation', req);
    expectOneError('E2004');
    expect(mockSignIn).not.toHaveBeenCalled();
    expect(mockMsSignIn).not.toHaveBeenCalled();
  });

  it.each([
    ['an underscore', 'req_1'],
    ['a space', 'req 1'],
    ['129 characters', 'x'.repeat(129)],
  ])('a wallet-circuit request id with %s -> E1002 before any lookup or signature', async (_label, requestId) => {
    await mount('coinbase_attestation', {...request('coinbase_attestation'), requestId});
    expectOneError('E1002');
    expect(mockGenerate).not.toHaveBeenCalled();
  });

  it.each(['not_a_circuit', 'mdl_kr_age', 'mdl-kr-age'])('an unknown circuit (%s) is refused on arrival -> E2006', async circuit => {
    await mount(circuit, {...request('coinbase_attestation'), requestId: 'req-unknown'});
    expectOneError('E2006');
    expect(mockGenerate).not.toHaveBeenCalled();
  });
});

describe('a Human Passport dApp request', () => {
  const hp = (inputs: Record<string, unknown> = {scope: 's', minScore: 20}) => request('human_passport_score', inputs);

  it('a proof is answered completed, as the standard package, with the standard verifier -- never E2016', async () => {
    await mount('human_passport_score', hp());
    await chooseChain();
    // The Human Passport hook's proof carries no signerVariant: one package for every phone.
    mockParsedProof = {proofHex: '0xproof', publicInputsHex: publicInputsOf(135), numPublicInputs: 135} as never;
    await rerender();
    expect(answers()).toEqual([expect.objectContaining({
      status: 'completed', proof: '0xproof', signerVariant: 'standard',
      verifierAddress: '0x2222222222222222222222222222222222222222', chainId: 1,
    })]);
    expect(mockShowError).not.toHaveBeenCalled();
  });

  it('the picker opens before anything is proved, says what each chain holds, and starts on the newest score meeting the threshold', async () => {
    await mount('human_passport_score', hp());
    expect(mockSurvey).toHaveBeenCalledWith(ACCOUNT, expect.any(Number), expect.any(Function));
    expect(mockFindPassport).not.toHaveBeenCalled();
    expect(mockGenerate).not.toHaveBeenCalled();
    expect(answers()).toHaveLength(0);
    const shown = shownText();
    expect(shown).toContain('host.proof.humanPassport.chainFound');
    expect(shown).toContain('host.proof.humanPassport.chainFoundBelow');
    expect(shown).toContain('host.proof.humanPassport.chainNone');
    expect(shown).toContain('host.proof.humanPassport.chainUnchecked');
    expect(chainRow(10).props.accessibilityState).toEqual({selected: true});
    expect(chainRow(8453).props.accessibilityState).toEqual({selected: false});
    await chooseChain();
    expect(mockFindPassport).toHaveBeenCalledWith(ACCOUNT, 10, 200000, expect.any(Number), expect.any(Function));
    expect(continueButton()).toBeUndefined();
  });

  it('no score anywhere: nothing is preselected and nothing continues until a chain is chosen; a chain with none answers E2021', async () => {
    const {HumanPassportError} = jest.requireMock('../../utils/humanPassport');
    mockSurvey.mockResolvedValue(SURVEY.map(st => ({chainId: st.chainId, state: 'none'})));
    mockFindPassport.mockRejectedValue(new HumanPassportError('E2021', 'No unexpired Human Passport score on Arbitrum One'));
    await mount('human_passport_score', hp());
    expect(continueButton()!.props.disabled).toBe(true);
    expect(shownText()).toContain('host.proof.humanPassport.chainRequired');
    await act(async () => {continueButton()!.props.onPress();});
    expect(mockFindPassport).not.toHaveBeenCalled();
    expect(answers()).toHaveLength(0);
    await chooseChain(42161);
    expect(mockFindPassport).toHaveBeenCalledWith(ACCOUNT, 42161, 200000, expect.any(Number), expect.any(Function));
    expectOneError('E2021');
    expect(mockGenerate).not.toHaveBeenCalled();
    // No score on any chain: an answer about the wallet.
    expect(mockRecordLookupFailure).toHaveBeenCalledWith('human_passport_score', ACCOUNT);
  });

  it('only a score below the threshold: its row says so, it starts selected, and continuing answers E2022', async () => {
    const {HumanPassportError} = jest.requireMock('../../utils/humanPassport');
    mockSurvey.mockResolvedValue([SURVEY[0], ...SURVEY.slice(1).map(st => ({chainId: st.chainId, state: 'none'}))]);
    mockFindPassport.mockRejectedValue(new HumanPassportError('E2022', 'Score 15 on Base is below the requested 20'));
    await mount('human_passport_score', hp());
    expect(shownText()).toContain('host.proof.humanPassport.chainFoundBelow');
    expect(shownText()).not.toContain('host.proof.humanPassport.chainFound');
    expect(chainRow(8453).props.accessibilityState).toEqual({selected: true});
    await chooseChain();
    expectOneError('E2022');
    // The wallet holds a score, only a low one: the binding stays.
    expect(mockRecordLookupFailure).not.toHaveBeenCalled();
  });

  it('a chain whose lookup did not finish can still be chosen, and is looked up again', async () => {
    await mount('human_passport_score', hp());
    await chooseChain(59144);
    expect(mockFindPassport).toHaveBeenCalledWith(ACCOUNT, 59144, 200000, expect.any(Number), expect.any(Function));
    expect(mockGenerate).toHaveBeenCalledTimes(1);
  });

  it('a lookup that failed outright marks every chain unchecked and preselects nothing; the person still chooses', async () => {
    mockSurvey.mockRejectedValue(new Error('offline'));
    await mount('human_passport_score', hp());
    expect(shownText().filter(text => text === 'host.proof.humanPassport.chainUnchecked')).toHaveLength(6);
    expect(continueButton()!.props.disabled).toBe(true);
    await chooseChain(324);
    expect(mockFindPassport).toHaveBeenCalledWith(ACCOUNT, 324, 200000, expect.any(Number), expect.any(Function));
  });

  it('while the lookup runs every row says so, and a chain chosen meanwhile is kept when the answer arrives', async () => {
    let answer: (v: unknown) => void = () => {};
    mockSurvey.mockImplementation(() => new Promise(r => {answer = r;}));
    await mount('human_passport_score', hp());
    expect(shownText().filter(text => text === 'host.proof.humanPassport.chainChecking')).toHaveLength(6);
    await act(async () => {chainRow(42161).props.onPress();});
    await act(async () => {answer(SURVEY);});
    expect(chainRow(42161).props.accessibilityState).toEqual({selected: true});
    await chooseChain();
    expect(mockFindPassport).toHaveBeenCalledWith(ACCOUNT, 42161, 200000, expect.any(Number), expect.any(Function));
  });

  it('leaving while choosing answers cancelled once, and nothing is proved', async () => {
    await mount('human_passport_score', hp());
    act(() => tree!.unmount());
    tree = null;
    await act(async () => {await jest.advanceTimersByTimeAsync(10);});
    expect(answers()).toEqual([expect.objectContaining({status: 'cancelled', requestId: 'req-human-passport-score'})]);
    expect(mockFindPassport).not.toHaveBeenCalled();
    expect(mockGenerate).not.toHaveBeenCalled();
  });

  it('a request that expired while the chain was chosen is answered E1003, and nothing is looked up or proved', async () => {
    await mount('human_passport_score', {...hp(), expiresAt: Date.now() + 5_000});
    await act(async () => {await jest.advanceTimersByTimeAsync(6_000);});
    await chooseChain();
    expectOneError('E1003');
    expect(mockFindPassport).not.toHaveBeenCalled();
    expect(mockGenerate).not.toHaveBeenCalled();
  });

  it('a chain chosen for one wallet is not used for another: the picker asks again', async () => {
    const OTHER = '0x3333333333333333333333333333333333333333';
    await mount('human_passport_score', hp());
    mockRunGate.mockResolvedValue({address: OTHER});
    await chooseChain(10);
    expect(mockSurvey).toHaveBeenLastCalledWith(OTHER, expect.any(Number), expect.any(Function));
    expect(mockFindPassport).not.toHaveBeenCalled();
    expect(continueButton()).toBeDefined();
    await chooseChain(8453);
    expect(mockFindPassport).toHaveBeenCalledWith(OTHER, 8453, 200000, expect.any(Number), expect.any(Function));
  });
});

describe('a chosen Human Passport chain that is refused', () => {
  const hp = (inputs: Record<string, unknown> = {scope: 's', minScore: 20}) => request('human_passport_score', inputs);
  const refuse = (code: string, chainId: number) => {
    const {HumanPassportError} = jest.requireMock('../../utils/humanPassport');
    return new HumanPassportError(code, `refused on ${chainId}`);
  };

  it('a chain with no score while another qualifies: back to the picker, wallet kept, request open, then proves from the other', async () => {
    mockFindPassport.mockRejectedValueOnce(refuse('E2021', 42161));
    await mount('human_passport_score', hp());
    await chooseChain(42161);
    expect(answers()).toHaveLength(0);
    expect(mockShowError).not.toHaveBeenCalled();
    expect(mockRecordLookupFailure).not.toHaveBeenCalled();
    expect(continueButton()).toBeDefined();
    expect(shownText()).toContain('host.proof.humanPassport.chainTryAnother');
    expect(chainRow(42161).props.accessibilityState).toEqual({selected: false});
    expect(chainRow(10).props.accessibilityState).toEqual({selected: true});
    // The lookup made for the picker is reused, not repeated.
    expect(mockSurvey).toHaveBeenCalledTimes(1);
    await chooseChain();
    expect(mockFindPassport).toHaveBeenLastCalledWith(ACCOUNT, 10, 200000, expect.any(Number), expect.any(Function));
    expect(mockGenerate).toHaveBeenCalledTimes(1);
    expect(answers()).toHaveLength(0);
  });

  it('a chain below the threshold while another qualifies: back to the picker, the row says below', async () => {
    mockFindPassport.mockRejectedValueOnce(refuse('E2022', 8453));
    await mount('human_passport_score', hp());
    await chooseChain(8453);
    expect(answers()).toHaveLength(0);
    expect(mockRecordLookupFailure).not.toHaveBeenCalled();
    expect(shownText()).toContain('host.proof.humanPassport.chainRefusedBelow');
    expect(chainRow(10).props.accessibilityState).toEqual({selected: true});
  });

  it('a refused chain is never preselected again, even when the lookup listed it as qualifying', async () => {
    // Chain 10 is the newest qualifying score in the lookup, but its record turns out unusable.
    mockFindPassport.mockRejectedValueOnce(refuse('E2021', 10));
    await mount('human_passport_score', hp());
    await chooseChain();
    expect(mockFindPassport).toHaveBeenCalledWith(ACCOUNT, 10, 200000, expect.any(Number), expect.any(Function));
    expect(answers()).toHaveLength(0);
    expect(chainRow(10).props.accessibilityState).toEqual({selected: false});
    expect(shownText()).toContain('host.proof.humanPassport.chainNone');
  });

  it('a chain that could not be checked keeps the person at the picker; when it too has none, no chain holds a score -> E2021 and the wallet is released', async () => {
    mockSurvey.mockResolvedValue(SURVEY.map(st => (st.chainId === 59144 ? st : {chainId: st.chainId, state: 'none'})));
    mockFindPassport.mockRejectedValueOnce(refuse('E2021', 8453)).mockRejectedValueOnce(refuse('E2021', 59144));
    await mount('human_passport_score', hp());
    await chooseChain(8453);
    expect(answers()).toHaveLength(0);
    expect(mockRecordLookupFailure).not.toHaveBeenCalled();
    // Nothing qualifies for sure, so nothing is preselected.
    expect(continueButton()!.props.disabled).toBe(true);
    await chooseChain(59144);
    expectOneError('E2021');
    expect(mockRecordLookupFailure).toHaveBeenCalledWith('human_passport_score', ACCOUNT);
    expect(mockGenerate).not.toHaveBeenCalled();
  });

  it('the request is not reported as interrupted while the person is back at the picker', async () => {
    const relay = jest.requireActual('../../utils/relayAnswer');
    const unmark = jest.spyOn(relay, 'unmarkOpenRequestProving');
    mockFindPassport.mockRejectedValueOnce(refuse('E2021', 42161));
    await mount('human_passport_score', hp());
    await chooseChain(42161);
    expect(unmark).toHaveBeenCalledWith('req-human-passport-score');
    unmark.mockRestore();
  });

  it('in the app: a chosen chain with no score while another qualifies opens the picker here, and the wallet stays bound', async () => {
    mockFindPassport.mockRejectedValueOnce(refuse('E2021', 59144));
    await mount('human_passport_score', undefined, {passportInputs: {minScore: 20, chainId: 59144}});
    await act(async () => {await tree!.root.findAllByType('Button' as never)[0].props.onPress();});
    expect(mockSurvey).toHaveBeenCalledWith(ACCOUNT, expect.any(Number), expect.any(Function));
    expect(mockRecordLookupFailure).not.toHaveBeenCalled();
    expect(mockShowError).not.toHaveBeenCalled();
    expect(chainRow(10).props.accessibilityState).toEqual({selected: true});
    await chooseChain();
    expect(mockFindPassport).toHaveBeenLastCalledWith(ACCOUNT, 10, 200000, expect.any(Number), expect.any(Function));
    expect(mockGenerate).toHaveBeenCalledTimes(1);
  });

  it('in the app: no score on any chain is shown as E2021 and the wallet is released', async () => {
    mockSurvey.mockResolvedValue(SURVEY.map(st => ({chainId: st.chainId, state: 'none'})));
    mockFindPassport.mockRejectedValueOnce(refuse('E2021', 59144));
    await mount('human_passport_score', undefined, {passportInputs: {minScore: 20, chainId: 59144}});
    await act(async () => {await tree!.root.findAllByType('Button' as never)[0].props.onPress();});
    expect(mockShowError).toHaveBeenCalledWith('E2021', expect.any(String));
    expect(mockRecordLookupFailure).toHaveBeenCalledWith('human_passport_score', ACCOUNT);
    expect(continueButton()).toBeUndefined();
    expect(mockPost).not.toHaveBeenCalled();
  });
});

describe('success, leaving, retrying', () => {
  it('a factory-phone proof tells the relay which package made it', async () => {
    await mount('coinbase_attestation', request('coinbase_attestation'));
    mockParsedProof = {proofHex: '0xproof', publicInputsHex: publicInputsOf(133), numPublicInputs: 133, signerVariant: 'android_factory'};
    await rerender();
    // Its package's own contract (development build: Base Sepolia), never the
    // iPhone circuit's address the config mock answers for the id.
    expect(answers()).toEqual([expect.objectContaining({
      status: 'completed', signerVariant: 'android_factory', verifierAddress: '0xE0982A6ECfFc0eF1bD43d1D8bFE8C5089f3fF5BD',
    })]);
  });

  it('a Coinbase KYC proof that does not say which package made it answers E2016, never completed', async () => {
    await mount('coinbase_attestation', request('coinbase_attestation'));
    mockParsedProof = {proofHex: '0xproof', publicInputsHex: publicInputsOf(133), numPublicInputs: 133} as never;
    await rerender();
    expectOneError('E2016');
  });

  it('a proof answers completed once; leaving afterwards sends nothing', async () => {
    await mount('coinbase_attestation', request('coinbase_attestation'));
    mockParsedProof = {proofHex: '0xproof', publicInputsHex: publicInputsOf(133), numPublicInputs: 133, signerVariant: 'standard'};
    await rerender();
    expect(answers()).toEqual([expect.objectContaining({status: 'completed', proof: '0xproof', signerVariant: 'standard'})]);
    act(() => tree!.unmount());
    tree = null;
    await act(async () => {await jest.advanceTimersByTimeAsync(10);});
    expect(answers()).toHaveLength(1);
  });

  it('leaving before an answer sends one cancelled', async () => {
    // Never resolves: the proof is still running when the person leaves.
    mockGenerate.mockImplementation(() => new Promise(() => {}));
    await mount('coinbase_attestation', request('coinbase_attestation'));
    expect(answers()).toHaveLength(0);
    act(() => tree!.unmount());
    tree = null;
    await act(async () => {await jest.advanceTimersByTimeAsync(10);});
    expect(answers()).toEqual([expect.objectContaining({status: 'cancelled', requestId: 'req-coinbase-attestation'})]);
  });

  it('leaving after an error sends nothing more', async () => {
    mockFindAttestation.mockResolvedValue(null);
    await mount('coinbase_attestation', request('coinbase_attestation'));
    act(() => tree!.unmount());
    tree = null;
    await act(async () => {await jest.advanceTimersByTimeAsync(10);});
    expect(answers()).toHaveLength(1);
    expect(answers()[0].status).toBe('error');
  });

  it('Retry after the answer starts nothing, sends nothing, and says why (E1007)', async () => {
    mockFindAttestation.mockResolvedValue(null);
    await mount('coinbase_attestation', request('coinbase_attestation'));
    expect(mockFindAttestation).toHaveBeenCalledTimes(1);
    mockFindAttestation.mockResolvedValue({rawTransaction: '0xraw', attestation: {id: `0x${'ab'.repeat(32)}`}});
    await act(async () => {await retryButton().props.onPress();});
    expect(mockFindAttestation).toHaveBeenCalledTimes(1);
    expect(mockGenerate).not.toHaveBeenCalled();
    expect(answers()).toHaveLength(1);
    expect(mockShowError).toHaveBeenLastCalledWith('E1007', expect.stringContaining('req-coinbase-attestation'));
  });

  it('a standalone proof that fails answers nobody, but still shows the error', async () => {
    mockFindAttestation.mockResolvedValue(null);
    await mount('coinbase_attestation', undefined);
    const generate = tree!.root.findAllByType('Button' as never)[0];
    await act(async () => {await generate.props.onPress();});
    expect(mockPost).not.toHaveBeenCalled();
    expect(mockShowError).toHaveBeenCalledWith('E2005', expect.any(String));
    act(() => tree!.unmount());
    tree = null;
    expect(mockPost).not.toHaveBeenCalled();
  });
});

describe('the screen says when it stops holding a new request\'s review', () => {
  // App.tsx keeps a new request's review closed only while this screen is
  // busy (src/stores/generationScreenStore.ts); an ended attempt must say so,
  // or the next request stays invisible underneath it.
  /* eslint-disable-next-line @typescript-eslint/no-var-requires */
  const store = require('../../stores/generationScreenStore');

  it('busy from the moment an accepted relay request mounts, while it proves', async () => {
    mockGenerate.mockImplementation(() => new Promise(() => {}));
    await mount('coinbase_attestation', request('coinbase_attestation'));
    expect(store.isGenerationScreenIdle()).toBe(false);
  });

  it.each([
    ['a thrown error', () => mockGenerate.mockRejectedValue(new Error('prover crashed'))],
    ['no attestation', () => mockFindAttestation.mockResolvedValue(null)],
  ])('idle once the attempt fails (%s), while the failed screen stays up', async (_label, arrange) => {
    arrange();
    await mount('coinbase_attestation', request('coinbase_attestation'));
    expect(answers()[0].status).toBe('error');
    expect(store.isGenerationScreenIdle()).toBe(true);
  });

  it('idle once a proof is made', async () => {
    await mount('coinbase_attestation', request('coinbase_attestation'));
    mockParsedProof = {proofHex: '0xproof', publicInputsHex: publicInputsOf(133), numPublicInputs: 133, signerVariant: 'standard'};
    await rerender();
    expect(store.isGenerationScreenIdle()).toBe(true);
  });

  it('an in-app screen nobody started is idle; pressing generate makes it busy', async () => {
    mockGenerate.mockImplementation(() => new Promise(() => {}));
    await mount('coinbase_attestation', undefined);
    expect(store.isGenerationScreenIdle()).toBe(true);
    const generate = tree!.root.findAllByType('Button' as never)[0];
    await act(async () => {generate.props.onPress();});
    expect(store.isGenerationScreenIdle()).toBe(false);
  });

  it('leaving returns the store to its default (busy) unless a newer screen took over', async () => {
    mockFindAttestation.mockResolvedValue(null);
    await mount('coinbase_attestation', request('coinbase_attestation'));
    expect(store.isGenerationScreenIdle()).toBe(true);
    act(() => tree!.unmount());
    tree = null;
    expect(store.isGenerationScreenIdle()).toBe(false);
  });
});

describe('the relay answers back', () => {
  it('409 timed out: the person is told the request expired', async () => {
    mockPost.mockResolvedValue({kind: 'conflict', status: 409, timedOut: true, body: '{"reason":"timeout"}'});
    mockFindAttestation.mockResolvedValue(null);
    await mount('coinbase_attestation', request('coinbase_attestation'));
    expect(mockShowError).toHaveBeenCalledWith('E2005', expect.any(String));
    expect(mockShowError).toHaveBeenLastCalledWith('E1003', expect.stringContaining('[E2005]'));
    expect(mockPost).toHaveBeenCalledTimes(1);
  });

  it('a callback that cannot be sent does not crash the screen and is logged', async () => {
    mockPost.mockRejectedValue(new Error('socket hang up'));
    mockFindAttestation.mockResolvedValue(null);
    await mount('coinbase_attestation', request('coinbase_attestation'));
    expect(errors).toHaveBeenCalledWith(expect.stringContaining('[RelayAnswer]'), expect.any(Error));
    expect(retryButton()).toBeDefined();
  });
});

describe('every hook step has an error code', () => {
  it('covers each step id the proof hooks declare', () => {
    const hooks = ['useCoinbaseKyc', 'useCoinbaseCountry', 'useOidcDomain', 'useGiwaKyc', 'useDojangPlayground', 'useHumanPassport', 'useBinanceKyc'];
    const ids = new Set<string>();
    for (const name of hooks) {
      const src = fs.readFileSync(path.join(__dirname, '../../hooks', `${name}.ts`), 'utf8');
      for (const m of src.matchAll(/updateStep\('([A-Za-z_-]+)'/g)) ids.add(m[1]);
      for (const m of src.matchAll(/\{id: '([A-Za-z_-]+)', label:/g)) ids.add(m[1]);
    }
    // A broken pattern must not pass by matching nothing.
    expect(ids.size).toBeGreaterThanOrEqual(10);
    const missing = [...ids].filter(id => !Object.prototype.hasOwnProperty.call(STEP_ERROR_CODE, id));
    expect(missing).toEqual([]);
  });
});

describe('a wallet rejection is recognised by its code', () => {
  const {isWalletRejection, rejectedInWallet} = jest.requireActual('../../utils/walletRejection');

  it.each([[{code: 4001}, true], [{code: 5000}, true], [{code: -32002}, false], [{code: '4001'}, false],
    [new Error('User rejected'), false], [null, false], [undefined, false]])('%j -> %s', (error, expected) => {
    expect(isWalletRejection(error)).toBe(expected);
  });

  it('only the fixed prefix marks a detail as a rejection', () => {
    expect(rejectedInWallet(`${WALLET_REJECTED_PREFIX}: x`)).toBe(true);
    expect(rejectedInWallet('Signature failed: User rejected the request.')).toBe(false);
    expect(rejectedInWallet(undefined)).toBe(false);
  });

  it('every signing hook re-throws a rejection with the prefix', () => {
    const signing = ['useCoinbaseKyc', 'useCoinbaseCountry', 'useGiwaKyc', 'useDojangPlayground', 'useHumanPassport', 'useBinanceKyc'];
    for (const name of signing) {
      const src = fs.readFileSync(path.join(__dirname, '../../hooks', `${name}.ts`), 'utf8');
      // The classification lives in one place since 2026-10-30
      // (src/utils/walletError.ts), so each hook must hand its error there.
      expect([name, /throw signingFailure\(signError\);/.test(src)]).toEqual([name, true]);
    }
    const {signingFailure} = jest.requireActual('../../utils/walletError');
    // A WalletConnect rejection arrives as a plain object, not an Error.
    expect(signingFailure({code: 4001, message: 'User rejected the request.'}).message)
      .toMatch(new RegExp(`^${WALLET_REJECTED_PREFIX}: `));
    expect(rejectedInWallet(signingFailure({code: 5000, message: 'rejected'}).message)).toBe(true);
    expect(rejectedInWallet(signingFailure({code: -32603, message: 'Internal error'}).message)).toBe(false);
  });
});

/*
 * Coinbase KYC v2: every Coinbase KYC request -- a dApp's included -- needs
 * the App Attest statement, made before the wallet is asked. Each way it can
 * fail answers the dApp ONCE with the code the person saw, and nothing is
 * proved.
 */
describe('Coinbase KYC v2 App Attest statement on a relay request', () => {
  const {AppAttestError} = jest.requireActual('../../appAttest/appAttestError');

  it.each([
    ['E2015', 'an Android chain the circuit refuses'],
    ['E2016', 'malformed Android attestation data'],
    ['E2009', 'no App Attest on this device'],
    ['E2011', 'revoked'],
    ['E3006', 'Apple unreachable'],
    ['E3002', 'EAS lookup failed'],
  ])('%s (%s) answers one error with that code and proves nothing', async (code, why) => {
    mockStatement.mockRejectedValue(new AppAttestError(reasonOf(code), why));
    await mount('coinbase_attestation', request('coinbase_attestation'));
    expectOneError(code);
    expect(mockShowError).toHaveBeenCalledWith(code, why);
    expect(mockGenerate).not.toHaveBeenCalled();
  });

  it('a development key is answered E2014 with its reason and neutral text, never the precise wording', async () => {
    const precise = "This build's App Attest key is a development (sandbox) key; Coinbase KYC v2 accepts production keys only";
    mockStatement.mockRejectedValue(new AppAttestError('ios_key_dev_environment', precise));
    await mount('coinbase_attestation', request('coinbase_attestation'));
    expectOneError('E2014');
    const {ErrorCodes} = jest.requireActual('../../constants/errorCodes');
    expect(answers()[0].error).toBe(`${ErrorCodes.E2014.description} [reason: ios_key_dev_environment]`);
    // The precise reason is still this app's to log.
    expect(mockShowError).toHaveBeenCalledWith('E2014', precise);
  });

  it('a hook step carrying a device-check reason answers it too', async () => {
    await mount('oidc_domain_attestation', oidcRequest());
    mockSteps = [{id: 'jwks', label: 'jwks', status: 'error', detail: 'Play Integrity said no', code: 'E2017', deviceCheckReason: 'integrity_device_not_met'}];
    await rerender();
    expectOneError('E2017');
    expect(String(answers()[0].error)).toMatch(/\[reason: integrity_device_not_met\]$/);
  });

  it('a proof that does not say its package answers E2016 with its own reason', async () => {
    await mount('coinbase_attestation', request('coinbase_attestation'));
    mockParsedProof = {proofHex: '0xproof', publicInputsHex: publicInputsOf(133), numPublicInputs: 133} as never;
    await rerender();
    expectOneError('E2016');
    expect(String(answers()[0].error)).toMatch(/\[reason: proof_package_unstated\]$/);
  });

  it('is made for the dApp request, with the action it carried, and handed to the hook', async () => {
    const action = {domain: {name: 'Forum', version: '1', chainId: 84532, verifyingContract: ACCOUNT},
      types: {Join: [{name: 'topicId', type: 'string'}]}, primaryType: 'Join', message: {topicId: 't'}};
    await mount('coinbase_attestation', request('coinbase_attestation', {scope: 'scope', action}));
    expect(mockStatement).toHaveBeenCalledWith(expect.objectContaining({
      walletAddress: ACCOUNT, attestationUid: `0x${'ab'.repeat(32)}`, scopeString: 'scope', action,
    }));
    expect(mockGenerate).toHaveBeenCalledWith(
      expect.objectContaining({circuit: 'coinbase_attestation', appAttest: expect.objectContaining({action})}),
      expect.anything(), expect.anything(),
    );
  });
});
