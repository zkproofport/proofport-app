import React from 'react';
import {act, create, type ReactTestRenderer} from 'react-test-renderer';
import {darkColors, lightColors} from '../../theme';
import {filterProofCatalog, type ProofPurpose, type ProofSurface} from '../proof/proofCatalog';

let mockLocale: 'en' | 'ko' = 'en';
let mockColors = darkColors;
let mockMode = 'dark';
const mockNavigate = jest.fn();
const mockUpdateSettings = jest.fn();
// What useSettings hands the screen; null is "not loaded yet / unreadable".
let mockSettings: Record<string, unknown> | null = null;

jest.mock('react-native', () => ({
  SafeAreaView: 'SafeAreaView', ScrollView: 'ScrollView', Text: 'Text',
  TextInput: 'TextInput', TouchableOpacity: 'TouchableOpacity', View: 'View',
  StyleSheet: {create: (styles: unknown) => styles, hairlineWidth: 1},
}));
jest.mock('react-native-vector-icons/Feather', () => 'Feather');
jest.mock('../../components/ProofUiIcon', () => ({ProofUiIcon: 'ProofUiIcon'}));
jest.mock('react-native-safe-area-context', () => ({SafeAreaView: 'SafeAreaView', useSafeAreaInsets: () => ({top: 0, bottom: 0, left: 0, right: 0})}));
jest.mock('@react-navigation/native', () => ({
  useNavigation: () => ({navigate: mockNavigate}),
}));
jest.mock('../../context', () => ({useThemeColors: () => ({colors: mockColors})}));
jest.mock('../../context/ThemeContext', () => ({useThemeColors: () => ({colors: mockColors, mode: mockMode})}));
jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => {
      const dictionaries = {en: require('../../i18n/locales/en.json'), ko: require('../../i18n/locales/ko.json')};
      return key.split('.').reduce((value: any, part: string) => value?.[part], dictionaries[mockLocale]) ?? key;
    },
  }),
}));
// Make an accidental network-preference write observable during interaction.
jest.mock('../../hooks', () => ({
  useSettings: () => ({settings: mockSettings, loading: false, updateSettings: mockUpdateSettings}),
}));

import {CircuitSelectionScreen} from '../proof/CircuitSelectionScreen';

let screen: ReactTestRenderer;
let consoleError: jest.SpyInstance;

beforeAll(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  const originalError = console.error;
  consoleError = jest.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
    if (String(args[0]).startsWith('react-test-renderer is deprecated.')) return;
    originalError(...args);
  });
});
afterAll(() => consoleError.mockRestore());
beforeEach(() => {
  mockLocale = 'en';
  mockColors = darkColors;
  mockMode = 'dark';
  mockNavigate.mockClear();
  mockUpdateSettings.mockClear();
  mockSettings = {developerMode: false, defaultNetwork: 'giwa', laboratoryEnabled: true};
});
afterEach(() => {
  if (screen) act(() => screen.unmount());
});

function renderHome() {
  act(() => {screen = create(React.createElement(CircuitSelectionScreen));});
}
function node(testID: string) {
  return screen.root.findByProps({testID});
}
function visibleProofs() {
  return screen.root.findAll(n => typeof n.type === 'string' && n.props.testID?.startsWith('proof-card-'))
    .map(n => n.props.testID.replace('proof-card-', ''));
}
function press(testID: string) {
  act(() => node(testID).props.onPress());
}
function search(query: string) {
  act(() => node('proof-search').props.onChangeText(query));
}

describe('the proof home', () => {
  it('announces the compact proof rows with their provider names', () => {
    mockLocale = 'ko';
    renderHome();
    expect(node('proof-card-oidc_domain_attestation').props.accessibilityLabel)
      .toBe('조직 계정. Google Workspace · Microsoft 365');
    expect(node('proof-card-coinbase_attestation').props.accessibilityLabel)
      .toBe('KYC 완료 여부. Coinbase');
    expect(node('proof-card-coinbase_country_attestation').props.accessibilityLabel)
      .toBe('국가 조건. Coinbase');
  });
  it('offers the four main proofs with developer mode off and another default network', () => {
    renderHome();
    expect(visibleProofs()).toEqual(['oidc_domain_attestation', 'coinbase_attestation', 'coinbase_country_attestation', 'human_passport_score']);
    expect(mockUpdateSettings).not.toHaveBeenCalled();
  });

  it.each([
    ['oidc_domain_attestation', ['DomainInput']],
    // Coinbase KYC v2 binds an optional action, so it opens the action screen.
    ['coinbase_attestation', ['ActionInput', {circuit: 'coinbase_attestation'}]],
    ['coinbase_country_attestation', ['CountryInput']],
    // Its own screen sets the score threshold, then the optional action.
    ['human_passport_score', ['HumanPassportInput']],
  ])('opens the existing input route for %s', (id, destination) => {
    renderHome();
    press(`proof-card-${id}`);
    expect(mockNavigate.mock.calls).toEqual([destination]);
  });

  it('opens the scanner and laboratory through their own entry points', () => {
    renderHome();
    press('proof-scan');
    press('proof-laboratory');
    expect(mockNavigate.mock.calls).toEqual([['ScanTab', {screen: 'ScanMain'}], ['Laboratory']]);
  });

  it.each(['en', 'ko'] as const)('combines provider search with purpose filters in %s', locale => {
    mockLocale = locale;
    mockColors = lightColors;
    mockMode = 'light';
    renderHome();
    search('  mICROsoft\t365  ');
    expect(visibleProofs()).toEqual(['oidc_domain_attestation']);
    press('proof-purpose-identity');
    expect(visibleProofs()).toEqual([]);
    expect(node('proof-empty')).toBeDefined();
    expect(node('proof-laboratory').props.disabled).not.toBe(true);
    press('proof-clear-search');
    expect(visibleProofs()).toEqual(['coinbase_attestation', 'human_passport_score']);
    press('proof-purpose-country');
    expect(visibleProofs()).toEqual(['coinbase_country_attestation']);
    press('proof-purpose-all');
    expect(visibleProofs()).toHaveLength(4);
    expect(mockUpdateSettings).not.toHaveBeenCalled();
  });

  it.each([
    ['en', 'organization', ['oidc_domain_attestation']],
    ['ko', '소속', ['oidc_domain_attestation']],
    ['ko', '신원', ['coinbase_attestation', 'human_passport_score']],
    ['en', 'passport', ['human_passport_score']],
    ['en', 'Ｃｏｉｎｂａｓｅ', ['coinbase_attestation', 'coinbase_country_attestation']],
  ] as const)('searches the displayed words in %s for %s', (locale, query, expected) => {
    mockLocale = locale;
    renderHome();
    search(query);
    expect(visibleProofs()).toEqual(expected);
  });

  it.each(['', ' \n\t '])('keeps all main proofs for empty search %j', query => {
    renderHome();
    search(query);
    expect(visibleProofs()).toHaveLength(4);
  });

  it.each(['%', '_', '\\', "' OR 1=1 --", '<script>alert(1)</script>', '\u0000', '🪪', 'x'.repeat(10000)])('treats hostile or unmatched search case %# as literal text', query => {
    renderHome();
    search(query);
    expect(visibleProofs()).toEqual([]);
    press('proof-laboratory');
    expect(mockNavigate).toHaveBeenCalledWith('Laboratory');
  });

  it.each([
    ['en', 'What would you like to prove?'],
    ['ko', '무엇을 증명할까요?'],
  ] as const)('renders translated home content in %s', (locale, title) => {
    mockLocale = locale;
    renderHome();
    const rendered = JSON.stringify(screen.toJSON());
    expect(rendered).toContain(title);
    expect(rendered).not.toContain('host.proof.');
  });
});

describe('the active laboratory', () => {
  it('names the GIWA section and its active proofs without an unavailable state', () => {
    mockLocale = 'ko';
    const {LaboratoryScreen} = require('../proof/LaboratoryScreen');
    act(() => {screen = create(React.createElement(LaboratoryScreen));});
    const text = screen.root.findAllByType('Text' as never)
      .map(item => item.children.filter(child => typeof child === 'string').join(''));
    expect(text).toContain('GIWA');
    expect(text.join(' ')).not.toMatch(/연동 준비|이용할 수 없|준비 중|신분증/);
    press('proof-card-dojang_playground');
    expect(mockNavigate).toHaveBeenCalledWith('ActionInput', {circuit: 'dojang_playground'});
  });
  it.each(['en', 'ko'] as const)('opens every experimental proof in %s', locale => {
    mockLocale = locale;
    const {LaboratoryScreen} = require('../proof/LaboratoryScreen');
    act(() => {screen = create(React.createElement(LaboratoryScreen));});
    expect(visibleProofs()).toEqual(['giwa_attestation', 'dojang_playground', 'binance_attestation']);
    for (const id of visibleProofs()) {
      expect(node(`proof-card-${id}`).props.disabled).not.toBe(true);
      press(`proof-card-${id}`);
    }
    expect(mockNavigate.mock.calls).toEqual([
      ['ActionInput', {circuit: 'giwa_attestation'}],
      ['ActionInput', {circuit: 'dojang_playground'}],
      ['ActionInput', {circuit: 'binance_attestation'}],
    ]);
    expect(mockUpdateSettings).not.toHaveBeenCalled();
    expect(JSON.stringify(screen.toJSON())).not.toContain('host.proof.');
  });
});

describe('the Laboratory switch on the Proof tab', () => {
  function hasLaboratoryEntry() {
    return screen.root.findAll(n => typeof n.type === 'string' && n.props.testID === 'proof-laboratory').length > 0;
  }

  it.each([
    ['off', {developerMode: false, laboratoryEnabled: false}],
    ['missing from old settings', {developerMode: false}],
    ['not loaded yet or unreadable', null],
    ['the string "true"', {laboratoryEnabled: 'true'}],
    ['on only under Developer Mode', {developerMode: true, laboratoryEnabled: false}],
  ])('hides the Laboratory entry when the switch is %s', (_label, settings) => {
    mockSettings = settings as Record<string, unknown> | null;
    renderHome();
    expect(hasLaboratoryEntry()).toBe(false);
    expect(visibleProofs()).toEqual(['oidc_domain_attestation', 'coinbase_attestation', 'coinbase_country_attestation', 'human_passport_score']);
  });

  it('shows the entry as soon as the settings say on, with no restart', () => {
    mockSettings = {laboratoryEnabled: false};
    renderHome();
    expect(hasLaboratoryEntry()).toBe(false);
    // useSettings re-reads on focus; a fresh value re-renders the same screen.
    mockSettings = {laboratoryEnabled: true};
    act(() => screen.update(React.createElement(CircuitSelectionScreen)));
    expect(hasLaboratoryEntry()).toBe(true);
    press('proof-laboratory');
    expect(mockNavigate).toHaveBeenCalledWith('Laboratory');
    mockSettings = {laboratoryEnabled: false};
    act(() => screen.update(React.createElement(CircuitSelectionScreen)));
    expect(hasLaboratoryEntry()).toBe(false);
  });

  it('no search can surface a lab proof on the home list while off', () => {
    mockSettings = {laboratoryEnabled: false};
    renderHome();
    for (const query of ['GIWA', '기와', 'Dojang', 'Playground']) {
      search(query);
      expect(visibleProofs().filter(id => /giwa|dojang|binance/.test(id))).toEqual([]);
    }
  });

  it.each(['en', 'ko'] as const)('lists nothing in an open Laboratory once it is turned off, and says where the switch is (%s)', locale => {
    mockLocale = locale;
    mockSettings = {laboratoryEnabled: false};
    const {LaboratoryScreen} = require('../proof/LaboratoryScreen');
    act(() => {screen = create(React.createElement(LaboratoryScreen));});
    expect(visibleProofs()).toEqual([]);
    const dictionary = require(`../../i18n/locales/${locale}.json`);
    const notice = node('laboratory-turned-off');
    expect(notice.children.join('')).toBe(dictionary.host.proof.laboratory.turnedOff);
  });

  it('lists nothing and claims nothing while the settings have not loaded', () => {
    mockSettings = null;
    const {LaboratoryScreen} = require('../proof/LaboratoryScreen');
    act(() => {screen = create(React.createElement(LaboratoryScreen));});
    expect(visibleProofs()).toEqual([]);
    expect(screen.root.findAll(n => n.props.testID === 'laboratory-turned-off')).toHaveLength(0);
  });
});

describe('invalid catalog filter input', () => {
  const translate = (key: string) => key;
  it.each(['missing', '', '__proto__', 'constructor'])('rejects unknown purpose %j instead of choosing another', purpose => {
    expect(() => filterProofCatalog('home', purpose as ProofPurpose, '', translate))
      .toThrow(`Unknown proof purpose '${purpose}'.`);
  });
  it.each(['missing', '', '__proto__', 'constructor'])('rejects unknown surface %j instead of choosing another', surface => {
    expect(() => filterProofCatalog(surface as ProofSurface, 'all', '', translate))
      .toThrow(`Unknown proof surface '${surface}'.`);
  });
  it.each([null, undefined])('rejects a non-text query %s explicitly', query => {
    expect(() => filterProofCatalog('home', 'all', query as unknown as string, translate))
      .toThrow('Proof search must be a string.');
  });
});
