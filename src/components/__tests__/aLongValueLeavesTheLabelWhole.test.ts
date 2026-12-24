/**
 * The picker row shows a label and the chosen value side by side. The label had
 * a zero flex basis, so a value as long as "binance_attestation · BNB Smart
 * Chain Testnet" took the row and the label broke into one letter per line
 * (iPhone, 2026-12-24).
 */
import React from 'react';
import TestRenderer, {act} from 'react-test-renderer';

jest.mock('react-native', () => ({
  View: 'View', Text: 'Text', Pressable: 'Pressable', ScrollView: 'ScrollView', Modal: 'Modal',
  StyleSheet: {create: (value: unknown) => value, absoluteFillObject: {}, hairlineWidth: 1},
}));
jest.mock('react-native-safe-area-context', () => ({useSafeAreaInsets: () => ({bottom: 0})}));
jest.mock('react-i18next', () => ({useTranslation: () => ({t: (key: string) => key})}));
jest.mock('../ProofUiIcon', () => ({ProofUiIcon: 'ProofUiIcon'}));
jest.mock('../../theme/proofUi', () => ({useProofUiColors: () => ({})}));

const {Select} = require('../ui/molecules/Select');

const flat = (style: unknown): Record<string, unknown> =>
  Array.isArray(style) ? Object.assign({}, ...style.map(flat)) : ((style as Record<string, unknown>) ?? {});

const LONG = 'binance_attestation  ·  BNB Smart Chain Testnet';

let errorSpy: jest.SpyInstance;
beforeEach(() => {
  (globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true;
  const original = console.error;
  errorSpy = jest.spyOn(console, 'error').mockImplementation((...args) => {
    if (String(args[0]).startsWith('react-test-renderer is deprecated.')) return;
    original(...args);
  });
});
afterEach(() => errorSpy.mockRestore());

function row() {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(React.createElement(Select, {
      label: '회로', value: 'a', options: [{value: 'a', label: LONG}], onChange: () => undefined,
    }));
  });
  const text = (content: string) => tree.root.findAll(n => (n.type as unknown) === 'Text' && n.props.children === content)[0];
  return {label: text('회로'), value: text(LONG)};
}

describe('a picker row with a long value', () => {
  it('never shrinks the label below its own text', () => {
    const style = flat(row().label.props.style);
    expect(style.flexShrink).toBe(0);
    expect(style.flex).toBeUndefined();
  });

  it('wraps the value in the space that is left', () => {
    const {value} = row();
    expect(flat(value.props.style).flexShrink).toBe(1);
    expect(flat(value.parent?.props.style).flex).toBe(1);
  });
});
