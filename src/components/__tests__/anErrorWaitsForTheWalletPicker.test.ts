/**
 * WalletPickerPresence reports AppKit's `isOpen` to the error bridge, so an
 * error raised while the picker is up (an expired relay request answering
 * late, the post-picker retry's E1007 / E2006 / E1002, a settings read failing
 * in ThemeContext) waits for it instead of being presented over it.
 *
 * EDGE-CASE MATRIX (CLAUDE.md) -> coverage here
 *   boundary   -> closed at mount (nothing claimed); open; closed again (held
 *                 for the settle, shown at the settle and not before)
 *   race       -> the error raised 300 ms into the settle still waits
 *   external   -> the presence unmounting with the picker open (the tree
 *                 swapped for the update screen) still releases the slot
 *   empty / hostile / UTF-8 / large / authz -> N/A: one boolean from AppKit
 */
import React from 'react';
import {act, create, type ReactTestRenderer} from 'react-test-renderer';

let mockOpen = false;
jest.mock('@reown/appkit-react-native', () => ({useAppKitState: () => ({isOpen: mockOpen})}));

import {WalletPickerPresence} from '../WalletPickerPresence';
import {
  presentErrorWhenClear,
  resetErrorBridge,
  rootModalsUp,
  WALLET_PICKER_CLOSE_SETTLE_MS,
} from '../../utils/errorBridge';

const onScreen: string[] = [];
let tree: ReactTestRenderer | null = null;
const render = () => act(() => {
  if (tree) tree.update(React.createElement(WalletPickerPresence));
  else tree = create(React.createElement(WalletPickerPresence));
});

beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  jest.useFakeTimers();
  resetErrorBridge();
  onScreen.length = 0;
  mockOpen = false;
  tree = null;
  jest.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => {
  if (tree) act(() => tree!.unmount());
  resetErrorBridge();
  jest.useRealTimers();
  jest.restoreAllMocks();
});

it('closed at mount claims nothing', () => {
  render();
  expect(rootModalsUp()).toEqual([]);
  presentErrorWhenClear(() => onScreen.push('E5002'));
  expect(onScreen).toEqual(['E5002']);
});

it('THE DEFECT: an error raised while the picker is open waits until it has closed and settled', () => {
  render();
  mockOpen = true;
  render();
  presentErrorWhenClear(() => onScreen.push('E1003'));
  expect(onScreen).toEqual([]);
  mockOpen = false;
  render();
  jest.advanceTimersByTime(300);
  presentErrorWhenClear(() => onScreen.push('E1007'));
  jest.advanceTimersByTime(WALLET_PICKER_CLOSE_SETTLE_MS - 301);
  expect(onScreen).toEqual([]);
  jest.advanceTimersByTime(1);
  expect(onScreen).toEqual(['E1007']);
});

it('unmounted with the picker open, the slot is still released', () => {
  mockOpen = true;
  render();
  presentErrorWhenClear(() => onScreen.push('E2019'));
  act(() => tree!.unmount());
  tree = null;
  jest.advanceTimersByTime(WALLET_PICKER_CLOSE_SETTLE_MS);
  expect(onScreen).toEqual(['E2019']);
});
