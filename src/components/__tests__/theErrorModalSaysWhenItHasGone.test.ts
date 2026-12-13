/**
 * The ErrorModal stays mounted, toggles `visible`, and reports its dismissal.
 *
 * It used to return null once the error cleared, so its native sheet was torn
 * down instead of dismissed and `onDismiss` could never fire. That event is the
 * only moment UIKit can present the next modal (the wallet picker, 2026-12-13).
 *
 * EDGE-CASE MATRIX (CLAUDE.md) -> coverage here
 *   iOS        -> OK hides the sheet but keeps the last error's text while it
 *                 slides out; nothing queued runs until `onDismiss`
 *   Android    -> no `onDismiss` exists; OK (and the back button) is the
 *                 dismissal, so the queue runs at once
 *   empty      -> before any error the modal is mounted and not visible
 *   race       -> a second error while the first slides out appears after it,
 *                 and the queue waits for that one too
 *   integrity  -> the same Modal instance throughout (not remounted)
 *   hostile / UTF-8 / large / authz -> N/A: text comes from the code registry
 */
import React from 'react';
import {act, create, type ReactTestRenderer} from 'react-test-renderer';

const mockPlatform: {OS: 'ios' | 'android'} = {OS: 'ios'};

jest.mock('react-native', () => ({
  Modal: 'Modal', View: 'View', Text: 'Text', TouchableOpacity: 'TouchableOpacity',
  StyleSheet: {create: (styles: unknown) => styles},
  get Platform() {
    return mockPlatform;
  },
}));
jest.mock('react-native-safe-area-context', () => ({useSafeAreaInsets: () => ({top: 0, bottom: 0, left: 0, right: 0})}));
jest.mock('react-i18next', () => ({
  useTranslation: () => ({t: (key: string, opts?: {defaultValue?: string; code?: string}) => opts?.defaultValue ?? (opts?.code ? `${key}:${opts.code}` : key)}),
}));

import {ErrorProvider} from '../../context/ErrorContext';
import {ErrorModal} from '../ErrorModal';
import {afterErrorDismissed, isErrorShowing, resetErrorBridge, showGlobalError} from '../../utils/errorBridge';

let tree: ReactTestRenderer | null = null;
let logs: jest.SpyInstance;

function mount() {
  act(() => {
    tree = create(React.createElement(ErrorProvider, null, React.createElement(ErrorModal)));
  });
}
const modal = () => tree!.root.findByType('Modal' as never);
const text = () => tree!.root.findAllByType('Text' as never).map(n => n.children.join('')).join('\n');
const tapOk = () => act(() => {
  tree!.root.findByType('TouchableOpacity' as never).props.onPress();
});
const nativeDismissed = () => act(() => {
  modal().props.onDismiss();
});

beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  jest.useFakeTimers();
  resetErrorBridge();
  mockPlatform.OS = 'ios';
  logs = jest.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => {
  if (tree) act(() => tree!.unmount());
  tree = null;
  resetErrorBridge();
  jest.useRealTimers();
  logs.mockRestore();
});

it('before any error the modal is mounted and not visible', () => {
  mount();
  expect(modal().props.visible).toBe(false);
  expect(isErrorShowing()).toBe(false);
});

describe('on iOS', () => {
  it('OK hides the sheet, keeps its text while it slides out, and the queue waits for onDismiss', () => {
    mount();
    const ran: string[] = [];
    act(() => showGlobalError('E2005', 'No GIWA attestation for 0xdb78799b'));
    afterErrorDismissed(() => ran.push('picker'));
    const first = modal();
    expect(first.props.visible).toBe(true);
    tapOk();
    expect(modal().props.visible).toBe(false);
    expect(text()).toContain('No GIWA attestation for 0xdb78799b');
    expect(ran).toEqual([]);
    nativeDismissed();
    expect(ran).toEqual(['picker']);
    // One Modal throughout: dismissed, never torn down.
    expect(modal()).toBe(first);
  });

  it('a second error while the first slides out appears after it, and the queue waits for that one', () => {
    mount();
    const ran: string[] = [];
    act(() => showGlobalError('E2005', 'first'));
    afterErrorDismissed(() => ran.push('picker'));
    tapOk();
    act(() => showGlobalError('E3001', 'second'));
    expect(modal().props.visible).toBe(false);
    nativeDismissed();
    expect(modal().props.visible).toBe(true);
    expect(text()).toContain('second');
    expect(ran).toEqual([]);
    tapOk();
    nativeDismissed();
    expect(ran).toEqual(['picker']);
  });
});

describe('on Android', () => {
  beforeEach(() => {
    mockPlatform.OS = 'android';
  });

  it('OK is the dismissal: the queue runs at once', () => {
    mount();
    const ran: string[] = [];
    act(() => showGlobalError('E2005', 'none'));
    afterErrorDismissed(() => ran.push('picker'));
    expect(ran).toEqual([]);
    tapOk();
    expect(modal().props.visible).toBe(false);
    expect(ran).toEqual(['picker']);
  });

  it('the back button (onRequestClose) dismisses the same way', () => {
    mount();
    const ran: string[] = [];
    act(() => showGlobalError('E2005', 'none'));
    afterErrorDismissed(() => ran.push('picker'));
    act(() => modal().props.onRequestClose());
    expect(ran).toEqual(['picker']);
  });
});
