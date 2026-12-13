/**
 * What waits for the ErrorModal waits until it has actually left the screen.
 *
 * On an iPhone (2026-12-13) a failed attestation lookup showed the ErrorModal
 * and reopened the wallet picker in the same tick. UIKit refused the second
 * native modal, the next error never appeared, and the app ended up taking no
 * touches. The bridge now knows, synchronously, whether an error is up, and
 * runs queued work only after its dismissal.
 *
 * EDGE-CASE MATRIX (CLAUDE.md) -> coverage here
 *   boundary   -> nothing showing (runs now); one queued; several queued
 *   empty      -> a stray dismissal with nothing showing, or while showing,
 *                 changes nothing; `finish` without `begin` is ignored
 *   race       -> an error raised while the queue waits (replaces, still
 *                 waits); an error raised while the previous one is sliding
 *                 out (shown after it, before the queue); a queued step that
 *                 raises an error stops the rest; double dismissal runs once
 *   external   -> a queued step that throws does not strand the rest; a lost
 *                 `onDismiss` is released by the watchdog, and not before
 *   held       -> an error held before the modal exists counts as showing
 *   integrity  -> FIFO order; each step runs exactly once; reset forgets all
 *   hostile / UTF-8 / large / authz -> N/A: no input crosses this boundary
 */
import {
  afterErrorDismissed,
  beginErrorDismissal,
  ERROR_DISMISS_WATCHDOG_MS,
  finishErrorDismissal,
  isErrorShowing,
  presentErrorWhenClear,
  registerErrorHandler,
  resetErrorBridge,
  showGlobalError,
} from '../errorBridge';

/** An error shown the way ErrorContext shows one. */
function show(onScreen: string[] = [], label = 'E2005') {
  presentErrorWhenClear(() => onScreen.push(label));
}

/** The person taps OK and, on iOS, the sheet finishes sliding out. */
function dismiss() {
  beginErrorDismissal();
  finishErrorDismissal();
}

let logs: jest.SpyInstance;
beforeEach(() => {
  jest.useFakeTimers();
  resetErrorBridge();
  logs = jest.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => {
  resetErrorBridge();
  jest.useRealTimers();
  logs.mockRestore();
});

describe('the queue behind the ErrorModal', () => {
  it('with no error on screen a step runs at once', () => {
    const ran: string[] = [];
    afterErrorDismissed(() => ran.push('picker'));
    expect(ran).toEqual(['picker']);
    expect(isErrorShowing()).toBe(false);
  });

  it('THE DEFECT: an error shown in the same tick holds the picker until it has gone', () => {
    const ran: string[] = [];
    show();
    expect(isErrorShowing()).toBe(true);
    afterErrorDismissed(() => ran.push('picker'));
    expect(ran).toEqual([]);
    beginErrorDismissal();
    // Tapped OK, still sliding out: UIKit cannot present yet.
    expect(ran).toEqual([]);
    expect(isErrorShowing()).toBe(true);
    finishErrorDismissal();
    expect(ran).toEqual(['picker']);
    expect(isErrorShowing()).toBe(false);
  });

  it('runs each step once, however often the dismissal is reported', () => {
    const ran: string[] = [];
    show();
    afterErrorDismissed(() => ran.push('picker'));
    dismiss();
    finishErrorDismissal();
    dismiss();
    expect(ran).toEqual(['picker']);
  });

  it('several steps run in the order they were asked for', () => {
    const ran: number[] = [];
    show();
    for (let i = 0; i < 5; i += 1) afterErrorDismissed(() => ran.push(i));
    dismiss();
    expect(ran).toEqual([0, 1, 2, 3, 4]);
  });

  it('an error raised while the queue waits replaces the first, and the queue waits for it too', () => {
    const onScreen: string[] = [];
    const ran: string[] = [];
    show(onScreen, 'E2005');
    afterErrorDismissed(() => ran.push('picker'));
    show(onScreen, 'E2014');
    expect(onScreen).toEqual(['E2005', 'E2014']);
    dismiss();
    expect(ran).toEqual(['picker']);
  });

  it('an error raised while the previous one slides out is shown after it, before the queue', () => {
    const onScreen: string[] = [];
    const ran: string[] = [];
    show(onScreen, 'E2005');
    afterErrorDismissed(() => ran.push('picker'));
    beginErrorDismissal();
    show(onScreen, 'E2014');
    // Not presented over a sheet still on its way down.
    expect(onScreen).toEqual(['E2005']);
    finishErrorDismissal();
    expect(onScreen).toEqual(['E2005', 'E2014']);
    expect(ran).toEqual([]);
    expect(isErrorShowing()).toBe(true);
    dismiss();
    expect(ran).toEqual(['picker']);
  });

  it('a queued step that raises an error stops the rest until that one is dismissed', () => {
    const ran: string[] = [];
    show();
    afterErrorDismissed(() => {
      ran.push('first');
      show();
    });
    afterErrorDismissed(() => ran.push('second'));
    dismiss();
    expect(ran).toEqual(['first']);
    dismiss();
    expect(ran).toEqual(['first', 'second']);
  });

  it('a step that throws is logged and does not strand the ones after it', () => {
    const ran: string[] = [];
    show();
    afterErrorDismissed(() => {
      throw new Error('boom');
    });
    afterErrorDismissed(() => ran.push('after'));
    dismiss();
    expect(ran).toEqual(['after']);
    expect(logs).toHaveBeenCalledWith(expect.stringContaining('boom'));
  });

  it('a dismissal event with nothing being dismissed changes nothing', () => {
    const ran: string[] = [];
    finishErrorDismissal();
    expect(isErrorShowing()).toBe(false);
    show();
    afterErrorDismissed(() => ran.push('picker'));
    // `onDismiss` without the person having dismissed anything (still showing).
    finishErrorDismissal();
    expect(ran).toEqual([]);
    expect(isErrorShowing()).toBe(true);
  });

  it('an error held before the modal exists counts as showing', () => {
    const ran: string[] = [];
    showGlobalError('E3005', 'offline');
    expect(isErrorShowing()).toBe(true);
    afterErrorDismissed(() => ran.push('picker'));
    // The modal arrives and shows it the way ErrorContext does.
    registerErrorHandler(() => show());
    expect(ran).toEqual([]);
    dismiss();
    expect(ran).toEqual(['picker']);
  });

  it('a lost onDismiss is released by the watchdog, and not a moment before', () => {
    const ran: string[] = [];
    show();
    afterErrorDismissed(() => ran.push('picker'));
    beginErrorDismissal();
    jest.advanceTimersByTime(ERROR_DISMISS_WATCHDOG_MS - 1);
    expect(ran).toEqual([]);
    jest.advanceTimersByTime(1);
    expect(ran).toEqual(['picker']);
    expect(logs).toHaveBeenCalledWith(expect.stringContaining('No dismissal event'));
  });

  it('the watchdog does not cut short an error raised after it was armed', () => {
    const ran: string[] = [];
    show();
    afterErrorDismissed(() => ran.push('picker'));
    beginErrorDismissal();
    finishErrorDismissal();
    show();
    afterErrorDismissed(() => ran.push('again'));
    jest.advanceTimersByTime(ERROR_DISMISS_WATCHDOG_MS * 2);
    expect(ran).toEqual(['picker']);
  });

  it('reset forgets the queue and the modal state', () => {
    const ran: string[] = [];
    show();
    afterErrorDismissed(() => ran.push('stale'));
    resetErrorBridge();
    expect(isErrorShowing()).toBe(false);
    dismiss();
    expect(ran).toEqual([]);
  });
});
