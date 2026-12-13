/**
 * Every wallet picker the gate opens waits until no error is on screen.
 *
 * The picker and the ErrorModal are both native modals; UIKit presents one at
 * a time. On 2026-12-13 a failed lookup showed E2005 and reopened the picker in
 * the same tick, UIKit refused the ErrorModal, and the app later took no
 * touches. The real gate and the real error bridge run here; the wallet's
 * connect / disconnect and the binding store are stubbed.
 *
 * EDGE-CASE MATRIX (CLAUDE.md) -> coverage here
 *   contract   -> recordLookupFailure with an error up: failed address
 *                 recorded, latch set and session dropped NOW; picker only
 *                 after the dismissal, exactly once
 *   empty      -> no error up: the picker opens at once (unchanged); a null
 *                 address records nothing and still opens the picker later
 *   race       -> runGate's picker branches (no binding; binding not
 *                 connected; another wallet connected) wait for an error up
 *   external   -> disconnect throws: the picker is still scheduled; connect
 *                 rejects: logged, nothing unhandled
 *   integrity  -> the latch and wasFailedAddress behave as before
 *   reverse    -> the picker's slot is claimed as it is asked for, so an error
 *                 raised before AppKit reports it open waits for it; a connect
 *                 that rejects releases the slot and the error shows
 *   hostile / UTF-8 / large / authz -> N/A: addresses come from the wallet
 */
import React from 'react';
import {act, create, type ReactTestRenderer} from 'react-test-renderer';

const mockEntry = jest.fn();
jest.mock('../../stores', () => ({
  getCircuitWalletEntry: (...a: unknown[]) => mockEntry(...a),
  setCircuitWallet: jest.fn().mockResolvedValue(undefined),
  clearCircuitWallet: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('../../stores/circuitWalletStore', () => ({walletGroupKey: (c: string) => `group:${c}`}));

import {useCircuitWalletGate} from '../useCircuitWalletGate';
import {
  beginErrorDismissal,
  finishErrorDismissal,
  presentErrorWhenClear,
  resetErrorBridge,
  rootModalsUp,
} from '../../utils/errorBridge';

const A = '0xdb78799b00000000000000000000000000000001';
const B = '0x2222222222222222222222222222222222222222';

type Gate = ReturnType<typeof useCircuitWalletGate>;
let gate: Gate;
let tree: ReactTestRenderer | null = null;
const connect = jest.fn();
const disconnect = jest.fn();
const log = jest.fn();
const order: string[] = [];

function Harness({account}: {account: string | null}) {
  gate = useCircuitWalletGate({account, connectWallet: connect, disconnectWallet: disconnect, onPending: () => {}, log});
  return null;
}
function mount(account: string | null) {
  act(() => {
    tree = create(React.createElement(Harness, {account}));
  });
}
/** An error on screen, shown the way ErrorContext shows one. */
const showError = () => presentErrorWhenClear(() => order.push('error'));
const dismissError = () => {
  beginErrorDismissal();
  finishErrorDismissal();
};

beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  resetErrorBridge();
  order.length = 0;
  connect.mockReset().mockImplementation(async () => {
    order.push('picker');
  });
  disconnect.mockReset().mockImplementation(async () => {
    order.push('disconnect');
  });
  log.mockReset();
  mockEntry.mockReset().mockResolvedValue(null);
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  if (tree) act(() => tree!.unmount());
  tree = null;
  resetErrorBridge();
  jest.restoreAllMocks();
});

describe('recordLookupFailure', () => {
  it('THE DEFECT: with the error up, the picker waits for its dismissal and opens once', async () => {
    mount(A);
    showError();
    await act(async () => {
      await gate.recordLookupFailure('giwa_attestation' as never, A);
    });
    expect(order).toEqual(['error', 'disconnect']);
    expect(connect).not.toHaveBeenCalled();
    // Bookkeeping is immediate.
    expect(gate.wasFailedAddress('giwa_attestation' as never, A.toUpperCase().replace('0X', '0x'))).toBe(true);
    expect(gate.isPostPicker).toBe(true);
    act(() => dismissError());
    expect(order).toEqual(['error', 'disconnect', 'picker']);
    act(() => dismissError());
    expect(connect).toHaveBeenCalledTimes(1);
  });

  it('with no error up the picker opens at once', async () => {
    mount(A);
    await act(async () => {
      await gate.recordLookupFailure('coinbase_attestation' as never, A);
    });
    expect(order).toEqual(['disconnect', 'picker']);
  });

  it('a null address records nothing and the picker still waits', async () => {
    mount(null);
    showError();
    await act(async () => {
      await gate.recordLookupFailure('dojang_playground' as never, null);
    });
    expect(gate.wasFailedAddress('dojang_playground' as never, A)).toBe(false);
    expect(connect).not.toHaveBeenCalled();
    act(() => dismissError());
    expect(connect).toHaveBeenCalledTimes(1);
  });

  it('a disconnect that throws still leaves the picker scheduled for after the error', async () => {
    disconnect.mockRejectedValue(new Error('relay down'));
    mount(A);
    showError();
    await act(async () => {
      await gate.recordLookupFailure('human_passport_score' as never, A);
    });
    expect(connect).not.toHaveBeenCalled();
    act(() => dismissError());
    expect(connect).toHaveBeenCalledTimes(1);
  });

  it('a connect that rejects is logged, not left unhandled', async () => {
    connect.mockRejectedValue(new Error('modal busy'));
    mount(A);
    await act(async () => {
      await gate.recordLookupFailure('coinbase_attestation' as never, A);
    });
    await act(async () => {});
    expect(log).toHaveBeenCalledWith('[Gate] connect error: modal busy');
  });
});

describe('runGate opens no picker over an error', () => {
  it.each([
    ['no binding, no wallet', null, null],
    ['no binding, another wallet connected', A, null],
    ['binding, nothing connected', null, {address: B, expired: false}],
    ['binding, another wallet connected', A, {address: B, expired: false}],
  ])('%s: pending, and the picker opens after the dismissal', async (_label, account, entry) => {
    mockEntry.mockResolvedValue(entry);
    mount(account);
    showError();
    let result: unknown;
    await act(async () => {
      result = await gate.runGate('coinbase_attestation' as never, 'Coinbase KYC');
    });
    expect(result).toBe('pending');
    expect(connect).not.toHaveBeenCalled();
    act(() => dismissError());
    expect(connect).toHaveBeenCalledTimes(1);
  });

  it('with nothing on screen the picker opens during runGate, as before', async () => {
    mount(null);
    await act(async () => {
      await gate.runGate('coinbase_attestation' as never, 'Coinbase KYC');
    });
    expect(connect).toHaveBeenCalledTimes(1);
  });

  it('the matching wallet proceeds without any picker', async () => {
    mockEntry.mockResolvedValue({address: A, expired: false});
    mount(A);
    let result: unknown;
    await act(async () => {
      result = await gate.runGate('coinbase_attestation' as never, 'Coinbase KYC');
    });
    expect(result).toEqual({address: A});
    expect(connect).not.toHaveBeenCalled();
  });
});

describe('an error raised as the picker is asked for waits for the picker', () => {
  it('the slot is claimed in the same step that calls open()', async () => {
    // AppKit's open() awaits a prefetch before it reports the picker open.
    connect.mockImplementation(() => new Promise(() => {}));
    mount(null);
    await act(async () => {
      await gate.runGate('coinbase_attestation' as never, 'Coinbase KYC');
    });
    expect(connect).toHaveBeenCalledTimes(1);
    expect(rootModalsUp()).toEqual(['picker']);
    showError();
    expect(order).toEqual([]);
  });

  it('a connect that rejects releases the slot, and an error held for it shows', async () => {
    let reject!: (e: Error) => void;
    connect.mockImplementation(() => new Promise((_ok, no) => { reject = no; }));
    mount(null);
    await act(async () => {
      await gate.runGate('coinbase_attestation' as never, 'Coinbase KYC');
    });
    showError();
    expect(order).toEqual([]);
    await act(async () => reject(new Error('prefetch failed')));
    expect(order).toEqual(['error']);
    expect(rootModalsUp()).toEqual([]);
  });
});
