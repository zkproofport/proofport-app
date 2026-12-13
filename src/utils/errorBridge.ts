// Bridge to trigger error modals from outside the React tree
// (e.g., from App.tsx's handleDeepLink before ErrorProvider is in scope)
import type {ErrorCode} from '../constants/errorCodes';

type ErrorHandler = (code: ErrorCode, details?: string) => void;

let _errorHandler: ErrorHandler | null = null;

/*
 * AN ERROR RAISED BEFORE THE MODAL EXISTS IS HELD, NOT DROPPED.
 *
 * THE DEFECT THIS REPLACES, on a phone 2026-08-27. `ErrorProvider` wraps the
 * main tree; the loading screen returns before it, so nothing is registered
 * while circuits download. With the phone offline those downloads reject in
 * under a second — well inside the loading window — and this function's old
 * shape wrote one console line and returned. The app opened with no circuit
 * files, no warning, and no retry until the next launch; the first the person
 * heard of it was a proof that failed later for no stated reason.
 *
 * ONE is held rather than a queue. The earliest failure is the one that
 * explains the others, and three modals stacked at launch is its own defect.
 * Later ones are counted into the detail line so they are not silent either.
 */
let _pending: {code: ErrorCode; details?: string} | null = null;
let _suppressed = 0;

export function registerErrorHandler(handler: ErrorHandler) {
  _errorHandler = handler;
  if (!_pending) return;
  const held = _pending;
  const alsoDropped = _suppressed;
  _pending = null;
  _suppressed = 0;
  // Counted as showing while there was no modal; the handler now decides
  // afresh, so another root modal already up makes it wait like any error.
  if (_phase === 'showing') _phase = 'idle';
  const detail =
    alsoDropped > 0
      ? `${held.details ?? ''} (+${alsoDropped} more)`.trim()
      : held.details;
  handler(held.code, detail);
}

/** Test seam: forget the handler, anything held for it, and the modal's state. */
export function resetErrorBridge() {
  _errorHandler = null;
  _pending = null;
  _suppressed = 0;
  _phase = 'idle';
  _nextError = null;
  _heldError = null;
  _afterDismissal.length = 0;
  _occupants.clear();
  clearWatchdog();
  clearPickerTimer();
  _pickerOpen = false;
}

export function showGlobalError(code: ErrorCode, details?: string) {
  if (_errorHandler) {
    _errorHandler(code, details);
    return;
  }
  // Held for a modal that does not exist yet: it will show, so it counts.
  if (_phase === 'idle') _phase = 'showing';
  if (_pending) {
    _suppressed += 1;
    console.log(`[Error] ${code}: ${details || ''} (held one already; counted)`);
    return;
  }
  _pending = {code, details};
  console.log(`[Error] ${code}: ${details || ''} (held until the modal exists)`);
}

/*
 * ONE NATIVE MODAL AT A TIME: WHAT RUNS AFTER THE ERROR IS GONE.
 *
 * THE DEFECT THIS REPLACES, on an iPhone 2026-12-13. A failed attestation
 * lookup showed this modal and, in the same tick, reopened the wallet picker
 * (another React Native `Modal`). UIKit refused the second presentation
 * ("Attempt to present ... which is already presenting"), React Native kept
 * believing the error modal was up, the next error never appeared, and after
 * the person picked the right wallet and finished the proof the app took no
 * touches at all.
 *
 * So the state of the modal lives HERE, synchronously, not only in React
 * state: a caller that shows an error and then asks for the picker in the
 * same tick must already see "an error is showing".
 *
 *   idle     nothing on screen; `afterErrorDismissed(fn)` runs fn now
 *   showing  an error is up (or held for a modal that does not exist yet)
 *   closing  the person dismissed it; on iOS the sheet is still sliding out,
 *            and UIKit cannot present anything until `onDismiss` says it has
 *            gone. Android has no such event; its clear IS the dismissal.
 *
 * An error raised while closing is shown after the dismissal, before anything
 * queued: the queue is for things that come after the person has read why.
 *
 *   held     an error was raised while ANOTHER root modal (the proof review,
 *            the return notice, the wallet picker) is up or sliding out; it is
 *            shown the moment the last of them has gone. See "THE OTHER ROOT
 *            MODALS" below.
 */
type Phase = 'idle' | 'held' | 'showing' | 'closing';
let _phase: Phase = 'idle';
let _nextError: (() => void) | null = null;
const _afterDismissal: Array<() => void> = [];
let _watchdog: ReturnType<typeof setTimeout> | null = null;

/**
 * How long a dismissal may go without the native `onDismiss` before the queue
 * is released anyway. The slide-out takes about a third of a second; this only
 * matters if the event never comes, which would otherwise leave the picker
 * closed for good. Logged when it fires, because it means the event was lost.
 */
export const ERROR_DISMISS_WATCHDOG_MS = 2000;

function clearWatchdog() {
  if (_watchdog !== null) clearTimeout(_watchdog);
  _watchdog = null;
}

/** True from the moment an error is raised (shown or held) until it has actually left the screen. */
export function isErrorShowing(): boolean {
  return _phase !== 'idle';
}

/**
 * Show an error through the modal: `present` sets the modal's content. While a
 * previous error is still sliding out it waits for that one to be gone (the
 * latest such error wins, as it would on screen).
 */
export function presentErrorWhenClear(present: () => void) {
  if (_phase === 'closing') {
    _nextError = present;
    return;
  }
  if (_phase !== 'showing' && _occupants.size > 0) {
    if (_phase !== 'held') {
      console.log(`[ErrorModal] Held until ${[..._occupants].join(', ')} has gone`);
    }
    _phase = 'held';
    _heldError = present;
    return;
  }
  _phase = 'showing';
  present();
}

/** The person dismissed the error; the native sheet is now sliding out (iOS). */
export function beginErrorDismissal() {
  if (_phase !== 'showing') return;
  _phase = 'closing';
  clearWatchdog();
  _watchdog = setTimeout(() => {
    _watchdog = null;
    if (_phase !== 'closing') return;
    console.log(`[ErrorModal] No dismissal event after ${ERROR_DISMISS_WATCHDOG_MS} ms; releasing what waited for it`);
    finishErrorDismissal();
  }, ERROR_DISMISS_WATCHDOG_MS);
}

/**
 * The error has actually left the screen: iOS `onDismiss`, or right after
 * `beginErrorDismissal` on Android, where the clear is the dismissal. Only a
 * dismissal in progress is finished; a stray call is ignored.
 */
export function finishErrorDismissal() {
  if (_phase !== 'closing') return;
  clearWatchdog();
  const next = _nextError;
  _nextError = null;
  _phase = 'idle';
  // Through the same door as any error: a root modal that came up while this
  // one slid out (the picker, opened elsewhere) makes it wait.
  if (next) {
    presentErrorWhenClear(next);
    return;
  }
  drain();
}

function drain() {
  while (_phase === 'idle' && _afterDismissal.length > 0) {
    const fn = _afterDismissal.shift()!;
    try {
      fn();
    } catch (e) {
      console.log(`[ErrorModal] A step queued after the error failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
}

/**
 * Run `fn` once no error is on screen: now when none is, otherwise once the
 * one showing (and any raised after it) has been dismissed. In the order asked.
 */
export function afterErrorDismissed(fn: () => void) {
  if (_phase === 'idle' && _afterDismissal.length === 0) {
    fn();
    return;
  }
  _afterDismissal.push(fn);
  drain();
}

/*
 * THE OTHER ROOT MODALS: THE REVIEW, THE RETURN NOTICE, THE WALLET PICKER.
 *
 * The same UIKit rule binds them. On 2026-12-13 two more collisions were left:
 * a failed attempt showed its error and, in the same tick, the proof review
 * held during the attempt was presented (`failAttempt` -> `endAttemptTiming`
 * -> `markGenerationScreenIdle` -> App's `showPendingReview`); and an error
 * raised while the AppKit wallet picker was open was presented over it (an
 * expired relay request answering late, the post-picker retry's E1007 /
 * E2006 / E1002 starting 300 ms after the account changed, a settings read
 * failing in ThemeContext).
 *
 * So this module is the one place that knows what is on screen:
 *
 *   - Another modal is presented only through `afterErrorDismissed`, and
 *     claims its slot (`claimRootModal`) in the same synchronous step, so no
 *     error can slip in between the check and the presentation.
 *   - It releases the slot (`releaseRootModal`) when it has actually gone:
 *     its `onDismiss` on iOS, the hiding render on Android.
 *   - An error raised while any slot is claimed is held, and shown when the
 *     last one is released. The latest held error wins, as on screen.
 *
 * App.tsx still decides between the review and the notice (`modalOwner`); this
 * only keeps the error out of their way and them out of the error's.
 */
export type RootModal = 'review' | 'notice' | 'picker';
const _occupants = new Set<RootModal>();
let _heldError: (() => void) | null = null;

/** `name` is about to be presented. Call only from a step that found no error up. */
export function claimRootModal(name: RootModal) {
  _occupants.add(name);
}

/** `name` has actually left the screen. A name not claimed is ignored. */
export function releaseRootModal(name: RootModal) {
  if (!_occupants.delete(name)) return;
  if (_occupants.size > 0 || _phase !== 'held') return;
  const present = _heldError;
  _heldError = null;
  _phase = 'idle';
  if (present) presentErrorWhenClear(present);
  else drain();
}

/** Test seam and log aid: the modals other than the error now on screen. */
export function rootModalsUp(): RootModal[] {
  return [..._occupants];
}

/*
 * THE WALLET PICKER HAS NO DISMISSAL EVENT, SO ITS RELEASE IS TIMED.
 *
 * AppKit 2.0.1 exposes the picker's state as `useAppKitState().isOpen`
 * (`ModalController.state.open`). It turns false the moment closing BEGINS.
 * The picker's own sheet (`@reown/appkit-ui-react-native`, `wui-modal`) then
 * runs a 150 ms slide-out and only after that sets its React Native `Modal`'s
 * `visible` to false; it does not forward `onDismiss`, so nothing reports the
 * native dismissal. The slot is therefore released a settle time after
 * `isOpen` goes false: the slide-out, the render that hides the native modal,
 * and UIKit's non-animated dismissal, with margin.
 *
 * Opening has the opposite gap: the gate calls AppKit's `open()`, which awaits
 * a prefetch before `isOpen` turns true. `expectWalletPicker` claims the slot
 * at the call; if `isOpen` never turns true the watchdog releases it and logs.
 */
export const WALLET_PICKER_CLOSE_SETTLE_MS = 500;
export const WALLET_PICKER_OPEN_WATCHDOG_MS = 2000;
let _pickerOpen = false;
let _pickerTimer: ReturnType<typeof setTimeout> | null = null;

function clearPickerTimer() {
  if (_pickerTimer !== null) clearTimeout(_pickerTimer);
  _pickerTimer = null;
}

/** The gate is about to call AppKit's `open()`. */
export function expectWalletPicker() {
  claimRootModal('picker');
  if (_pickerOpen) return;
  clearPickerTimer();
  _pickerTimer = setTimeout(() => {
    _pickerTimer = null;
    if (_pickerOpen) return;
    console.log(`[WalletPicker] Not open ${WALLET_PICKER_OPEN_WATCHDOG_MS} ms after it was asked for; releasing what waited for it`);
    releaseRootModal('picker');
  }, WALLET_PICKER_OPEN_WATCHDOG_MS);
}

/** AppKit's `open()` failed: nothing was presented. */
export function walletPickerDidNotOpen() {
  if (_pickerOpen) return;
  clearPickerTimer();
  releaseRootModal('picker');
}

/** AppKit's `isOpen`, reported on every change (WalletPickerPresence). */
export function walletPickerOpenChanged(open: boolean) {
  if (open) {
    _pickerOpen = true;
    clearPickerTimer();
    claimRootModal('picker');
    return;
  }
  if (!_pickerOpen) return;
  _pickerOpen = false;
  clearPickerTimer();
  _pickerTimer = setTimeout(() => {
    _pickerTimer = null;
    releaseRootModal('picker');
  }, WALLET_PICKER_CLOSE_SETTLE_MS);
}
