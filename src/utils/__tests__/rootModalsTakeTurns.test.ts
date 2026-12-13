/**
 * The ErrorModal and the other root native modals take turns.
 *
 * On 2026-12-13 two collisions were left after the picker fix: a failed
 * attempt showed its error and presented the held proof review in the same
 * tick, and an error raised while the AppKit wallet picker was open was
 * presented over it. UIKit presents one modal at a time and refuses the rest,
 * while React Native goes on believing the refused one is up.
 *
 * EDGE-CASE MATRIX (CLAUDE.md) -> coverage here
 *   boundary   -> no other modal (error shows at once); one claimed; two
 *                 claimed (shown only after the last); picker settle and open
 *                 watchdog at ms-1 / ms
 *   empty      -> releasing a modal never claimed, twice, or with no error
 *                 held changes nothing; the first `isOpen=false` report (the
 *                 picker was never open) arms nothing
 *   race       -> several errors while held (latest wins, shown once); the
 *                 queue behind a held error waits for it to be dismissed; an
 *                 error raised while one slides out, with the picker opened
 *                 meanwhile, waits for the picker; the picker reopening during
 *                 its settle keeps the slot; an error held before the modal
 *                 exists still waits for a modal already up
 *   external   -> AppKit `open()` rejecting releases at once; `isOpen` never
 *                 turning true is released by the watchdog and logged
 *   integrity  -> each held error is presented exactly once; reset forgets
 *                 slots, held error and timers
 *   hostile / UTF-8 / large / authz -> N/A: no input crosses this boundary
 */
import {
  afterErrorDismissed,
  beginErrorDismissal,
  claimRootModal,
  expectWalletPicker,
  finishErrorDismissal,
  isErrorShowing,
  presentErrorWhenClear,
  registerErrorHandler,
  releaseRootModal,
  resetErrorBridge,
  rootModalsUp,
  showGlobalError,
  WALLET_PICKER_CLOSE_SETTLE_MS,
  WALLET_PICKER_OPEN_WATCHDOG_MS,
  walletPickerDidNotOpen,
  walletPickerOpenChanged,
} from '../errorBridge';

const onScreen: string[] = [];
/** An error raised the way ErrorContext raises one. */
const raise = (label = 'E2005') => presentErrorWhenClear(() => onScreen.push(label));
const dismiss = () => {
  beginErrorDismissal();
  finishErrorDismissal();
};

let logs: jest.SpyInstance;
beforeEach(() => {
  jest.useFakeTimers();
  resetErrorBridge();
  onScreen.length = 0;
  logs = jest.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => {
  resetErrorBridge();
  jest.useRealTimers();
  logs.mockRestore();
});

describe('an error raised while another root modal is up', () => {
  it('THE DEFECT: an error raised while the review is up is held until the review has gone', () => {
    claimRootModal('review');
    raise('E1003');
    expect(onScreen).toEqual([]);
    expect(isErrorShowing()).toBe(true);
    releaseRootModal('review');
    expect(onScreen).toEqual(['E1003']);
    expect(isErrorShowing()).toBe(true);
  });

  it('with no other modal up the error shows at once', () => {
    raise();
    expect(onScreen).toEqual(['E2005']);
  });

  it('two modals up: shown only after the last has gone', () => {
    claimRootModal('notice');
    claimRootModal('picker');
    raise();
    releaseRootModal('notice');
    expect(onScreen).toEqual([]);
    releaseRootModal('picker');
    expect(onScreen).toEqual(['E2005']);
  });

  it('several errors while held: the latest is shown, once', () => {
    claimRootModal('review');
    raise('E1006');
    raise('E1003');
    releaseRootModal('review');
    releaseRootModal('review');
    expect(onScreen).toEqual(['E1003']);
  });

  it('what waits for the error waits for a held one until it is dismissed', () => {
    const ran: string[] = [];
    claimRootModal('notice');
    raise();
    afterErrorDismissed(() => ran.push('review'));
    releaseRootModal('notice');
    expect(ran).toEqual([]);
    dismiss();
    expect(ran).toEqual(['review']);
  });

  it('releasing a modal never claimed, or with nothing held, changes nothing', () => {
    releaseRootModal('picker');
    expect(isErrorShowing()).toBe(false);
    claimRootModal('review');
    releaseRootModal('review');
    expect(isErrorShowing()).toBe(false);
    expect(rootModalsUp()).toEqual([]);
    raise();
    expect(onScreen).toEqual(['E2005']);
  });

  it('an error raised while one slides out waits for a modal that came up meanwhile', () => {
    raise('E2005');
    beginErrorDismissal();
    raise('E2014');
    walletPickerOpenChanged(true);
    finishErrorDismissal();
    expect(onScreen).toEqual(['E2005']);
    walletPickerOpenChanged(false);
    jest.advanceTimersByTime(WALLET_PICKER_CLOSE_SETTLE_MS);
    expect(onScreen).toEqual(['E2005', 'E2014']);
  });

  it('an error held before the modal exists still waits for a modal already up', () => {
    showGlobalError('E2019', 'interrupted');
    claimRootModal('picker');
    registerErrorHandler(code => raise(code));
    expect(onScreen).toEqual([]);
    releaseRootModal('picker');
    expect(onScreen).toEqual(['E2019']);
  });

  it('reset forgets the slots, the held error and the timers', () => {
    claimRootModal('review');
    expectWalletPicker();
    raise();
    resetErrorBridge();
    expect(rootModalsUp()).toEqual([]);
    expect(isErrorShowing()).toBe(false);
    jest.advanceTimersByTime(WALLET_PICKER_OPEN_WATCHDOG_MS * 2);
    expect(onScreen).toEqual([]);
  });
});

describe('the wallet picker, which reports no dismissal', () => {
  it('THE DEFECT: an error raised while the picker is open waits until it has closed and settled', () => {
    walletPickerOpenChanged(true);
    raise('E1003');
    expect(onScreen).toEqual([]);
    walletPickerOpenChanged(false);
    // AppKit's sheet is still sliding out.
    jest.advanceTimersByTime(WALLET_PICKER_CLOSE_SETTLE_MS - 1);
    expect(onScreen).toEqual([]);
    jest.advanceTimersByTime(1);
    expect(onScreen).toEqual(['E1003']);
  });

  it('the post-picker retry error, 300 ms after the account changed, waits for the settle', () => {
    walletPickerOpenChanged(true);
    walletPickerOpenChanged(false);
    jest.advanceTimersByTime(300);
    raise('E1007');
    expect(onScreen).toEqual([]);
    jest.advanceTimersByTime(WALLET_PICKER_CLOSE_SETTLE_MS - 300);
    expect(onScreen).toEqual(['E1007']);
  });

  it('reopened during the settle, it keeps the slot', () => {
    walletPickerOpenChanged(true);
    walletPickerOpenChanged(false);
    jest.advanceTimersByTime(WALLET_PICKER_CLOSE_SETTLE_MS - 1);
    walletPickerOpenChanged(true);
    raise();
    jest.advanceTimersByTime(WALLET_PICKER_CLOSE_SETTLE_MS * 4);
    expect(onScreen).toEqual([]);
    expect(rootModalsUp()).toEqual(['picker']);
  });

  it('asked for but not yet open: an error already waits', () => {
    expectWalletPicker();
    raise();
    expect(onScreen).toEqual([]);
    walletPickerOpenChanged(true);
    jest.advanceTimersByTime(WALLET_PICKER_OPEN_WATCHDOG_MS * 2);
    expect(onScreen).toEqual([]);
  });

  it('never opened: the watchdog releases it, and not a moment before', () => {
    expectWalletPicker();
    raise();
    jest.advanceTimersByTime(WALLET_PICKER_OPEN_WATCHDOG_MS - 1);
    expect(onScreen).toEqual([]);
    jest.advanceTimersByTime(1);
    expect(onScreen).toEqual(['E2005']);
    expect(logs).toHaveBeenCalledWith(expect.stringContaining('[WalletPicker] Not open'));
  });

  it('open() rejected: released at once', () => {
    expectWalletPicker();
    raise();
    walletPickerDidNotOpen();
    expect(onScreen).toEqual(['E2005']);
  });

  it('the first report (never open) arms nothing', () => {
    walletPickerOpenChanged(false);
    expect(rootModalsUp()).toEqual([]);
    raise();
    expect(onScreen).toEqual(['E2005']);
  });
});
