#!/usr/bin/env python3
"""
Break each "one native modal at a time" guard on purpose and check that a test
notices.

WHY THIS EXISTS. On an iPhone (2026-12-13) a failed attestation lookup showed
the ErrorModal and reopened the wallet picker in the same tick. Both are React
Native `Modal`s; UIKit refused the second presentation, the next error never
appeared, and the app ended up taking no touches. The guards are: the gate
opens every picker through `afterErrorDismissed`; each of the three callers of
`recordLookupFailure` shows its error first; the bridge holds queued work while
an error is up or sliding out; the ErrorModal stays mounted, reports
`onDismiss` on iOS and its hiding render on Android. The second half covers
the other direction and the other root modals: an error raised while the proof
review, the return notice or the AppKit wallet picker is up is held until that
one has gone, and the review / notice are presented only after an error has
gone (App.tsx, WalletPickerPresence). Each mutation removes one guard and
asserts the named test case goes red.

At every step it checks that (1) the substitution matched exactly once,
(2) the mutated file really differs from the original, (3) the named case is
reported FAILED (a `✕` line), not merely present in the output, and (4) the
file is restored byte-identical (sha256).

Prerequisite: node on PATH. NODE_OPTIONS is removed from the child
environment, because a shell that points it at a missing preload file makes
every node process exit before jest starts. Do not run it while an iOS build
or a Metro-served app is reading these files.

Run from anywhere inside the parent repository or the app.

Usage:
    python3 scripts/mutate-modal-collision-guards.py
    python3 scripts/mutate-modal-collision-guards.py --list
    python3 scripts/mutate-modal-collision-guards.py -k screen

Exit code is 0 only when every mutation was applied, caught, and reverted.
"""

from __future__ import annotations

import argparse
import hashlib
import os
import re
import subprocess
import sys
from dataclasses import dataclass
from pathlib import Path


def project_home() -> Path:
    """The parent repository, asked from the working directory (CLAUDE.md)."""
    def ask(flag: str) -> str:
        return subprocess.run(["git", "rev-parse", flag], capture_output=True,
                              text=True, check=True).stdout.strip()
    return Path(ask("--show-superproject-working-tree") or ask("--show-toplevel"))


APP = project_home() / "proofport-app"

GATE = "src/hooks/useCircuitWalletGate.ts"
SCREEN = "src/screens/proof/ProofGenerationScreen.tsx"
BRIDGE = "src/utils/errorBridge.ts"
MODAL = "src/components/ErrorModal.tsx"
CONTEXT = "src/context/ErrorContext.tsx"
GATE_TEST = "src/hooks/__tests__/theWalletPickerWaitsForTheError.test.ts"
SCREEN_TEST = "src/screens/__tests__/aFailedLookupOpensThePickerAfterTheError.test.ts"
BRIDGE_TEST = "src/utils/__tests__/oneNativeModalAtATime.test.ts"
MODAL_TEST = "src/components/__tests__/theErrorModalSaysWhenItHasGone.test.ts"
APP_FILE = "App.tsx"
PRESENCE = "src/components/WalletPickerPresence.tsx"
TURNS_TEST = "src/utils/__tests__/rootModalsTakeTurns.test.ts"
PRESENCE_TEST = "src/components/__tests__/anErrorWaitsForTheWalletPicker.test.ts"
APP_TEST = "src/__tests__/proofRequestReviewLifecycle.test.ts"


@dataclass(frozen=True)
class Mutation:
    name: str
    path: str
    old: str
    new: str
    guard: str
    expect_case: str


MUTATIONS: list[Mutation] = [
    # --- the defect itself: the picker opens beside the error ---------------
    Mutation("gate-opens-picker-immediately", GATE,
             "    afterErrorDismissed(() => {\n      expectWalletPicker();",
             "    ((run: () => void) => run())(() => {\n      expectWalletPicker();",
             GATE_TEST, "THE DEFECT: with the error up"),
    Mutation("gate-opens-picker-immediately-screen", GATE,
             "    afterErrorDismissed(() => {\n      expectWalletPicker();",
             "    ((run: () => void) => run())(() => {\n      expectWalletPicker();",
             SCREEN_TEST, "GIWA with no attestation"),
    Mutation("screen-coinbase-giwa-picker-before-error", SCREEN,
             "      if (!txResult) {\n",
             "      if (!txResult) {\n        await recordLookupFailure(configName, walletAddress);\n",
             SCREEN_TEST, "GIWA with no attestation"),
    Mutation("screen-dojang-picker-before-error", SCREEN,
             "          else if (noIssuance) code = 'E2007';\n",
             "          else if (noIssuance) code = 'E2007';\n"
             "          if (noIssuance) await recordLookupFailure(configName, walletAddress);\n",
             SCREEN_TEST, "Dojang Playground with no issuance"),
    Mutation("screen-passport-picker-before-error", SCREEN,
             "            noScoreAnywhere = passportNoScoreAnywhere(states, refused);\n",
             "            noScoreAnywhere = passportNoScoreAnywhere(states, refused);\n"
             "            if (noScoreAnywhere) await recordLookupFailure(configName, walletAddress);\n",
             SCREEN_TEST, "Human Passport with no score on any chain"),
    # --- the bridge ------------------------------------------------------------
    Mutation("bridge-ignores-showing-error", BRIDGE,
             "  if (_phase === 'idle' && _afterDismissal.length === 0) {",
             "  if (true) {",
             BRIDGE_TEST, "THE DEFECT: an error shown in the same tick"),
    Mutation("bridge-presents-over-sliding-sheet", BRIDGE,
             "  if (_phase === 'closing') {\n    _nextError = present;",
             "  if (false) {\n    _nextError = present;",
             BRIDGE_TEST, "while the previous one slides out"),
    Mutation("bridge-drain-ignores-new-error", BRIDGE,
             "  while (_phase === 'idle' && _afterDismissal.length > 0) {",
             "  while (_afterDismissal.length > 0) {",
             BRIDGE_TEST, "a queued step that raises an error stops the rest"),
    Mutation("bridge-releases-on-tap-not-dismissal", BRIDGE,
             "  if (_phase !== 'showing') return;\n  _phase = 'closing';",
             "  if (_phase !== 'showing') return;\n  _phase = 'closing';\n  finishErrorDismissal();",
             BRIDGE_TEST, "THE DEFECT: an error shown in the same tick"),
    Mutation("held-error-not-counted", BRIDGE,
             "  if (_phase === 'idle') _phase = 'showing';\n",
             "",
             BRIDGE_TEST, "an error held before the modal exists counts as showing"),
    # --- the modal and its context -------------------------------------------
    Mutation("modal-ios-dismiss-not-reported", MODAL,
             "      onDismiss={finishErrorDismissal}\n      onRequestClose={clearError}>",
             "      onRequestClose={clearError}>",
             MODAL_TEST, "the queue waits for onDismiss"),
    Mutation("modal-android-clear-not-reported", MODAL,
             "    if (!error && Platform.OS !== 'ios') finishErrorDismissal();",
             "    void error;",
             MODAL_TEST, "OK is the dismissal: the queue runs at once"),
    Mutation("modal-blank-while-sliding-out", MODAL,
             "  const shown = error ?? lastErrorRef.current;",
             "  const shown = error;",
             MODAL_TEST, "keeps its text while it slides out"),
    Mutation("context-clear-not-reported", CONTEXT,
             "    setError(null);\n    beginErrorDismissal();",
             "    setError(null);",
             MODAL_TEST, "the queue waits for onDismiss"),
    Mutation("context-bypasses-bridge", CONTEXT,
             "    presentErrorWhenClear(() => setError(appError));",
             "    setError(appError);",
             SCREEN_TEST, "GIWA with no attestation"),
    # --- the other root modals: review, notice, picker (the bridge) ----------
    Mutation("bridge-error-ignores-other-modals", BRIDGE,
             "  if (_phase !== 'showing' && _occupants.size > 0) {",
             "  if (false) {",
             TURNS_TEST, "THE DEFECT: an error raised while the review is up"),
    Mutation("bridge-release-forgets-held-error", BRIDGE,
             "  if (present) presentErrorWhenClear(present);\n  else drain();",
             "  void present;\n  drain();",
             TURNS_TEST, "THE DEFECT: an error raised while the review is up"),
    Mutation("bridge-next-error-skips-other-modals", BRIDGE,
             "  if (next) {\n    presentErrorWhenClear(next);",
             "  if (next) {\n    _phase = 'showing';\n    next();",
             TURNS_TEST, "waits for a modal that came up meanwhile"),
    Mutation("bridge-handler-skips-other-modals", BRIDGE,
             "  if (_phase === 'showing') _phase = 'idle';\n",
             "",
             TURNS_TEST, "still waits for a modal already up"),
    Mutation("picker-released-without-settle", BRIDGE,
             "  _pickerTimer = setTimeout(() => {\n    _pickerTimer = null;\n    releaseRootModal('picker');\n"
             "  }, WALLET_PICKER_CLOSE_SETTLE_MS);",
             "  releaseRootModal('picker');",
             TURNS_TEST, "waits until it has closed and settled"),
    Mutation("picker-open-watchdog-missing", BRIDGE,
             "  clearPickerTimer();\n  _pickerTimer = setTimeout(() => {\n    _pickerTimer = null;\n    if (_pickerOpen) return;",
             "  clearPickerTimer();\n  if (Date.now() > 0) return;\n  _pickerTimer = setTimeout(() => {\n    _pickerTimer = null;\n    if (_pickerOpen) return;",
             TURNS_TEST, "never opened: the watchdog releases it"),
    # --- the picker: the gate and the presence component ---------------------
    Mutation("gate-does-not-claim-picker", GATE,
             "      expectWalletPicker();\n",
             "",
             GATE_TEST, "the slot is claimed in the same step"),
    Mutation("gate-rejected-open-keeps-slot", GATE,
             "      walletPickerDidNotOpen();\n",
             "",
             GATE_TEST, "a connect that rejects releases the slot"),
    Mutation("presence-does-not-report", PRESENCE,
             "    walletPickerOpenChanged(isOpen);",
             "    void isOpen;",
             PRESENCE_TEST, "THE DEFECT: an error raised while the picker is open"),
    Mutation("presence-unmount-keeps-slot", PRESENCE,
             "  useLayoutEffect(() => () => walletPickerOpenChanged(false), []);",
             "",
             PRESENCE_TEST, "unmounted with the picker open"),
    Mutation("app-presence-not-mounted", APP_FILE,
             "      <WalletPickerPresence />\n",
             "",
             APP_TEST, "the wallet picker is reported from inside AppKitProvider"),
    # --- App.tsx: the review and the notice ---------------------------------
    Mutation("app-review-ignores-error", APP_FILE,
             "    if (modalOwner.current !== 'review' && isErrorShowing()) {",
             "    if (false) {",
             APP_TEST, "THE DEFECT: an error raised as the attempt ends"),
    Mutation("app-review-ignores-error-link", APP_FILE,
             "    if (modalOwner.current !== 'review' && isErrorShowing()) {",
             "    if (false) {",
             APP_TEST, "a link arriving under an error"),
    Mutation("app-review-not-claimed", APP_FILE,
             "    claimRootModal('review');\n",
             "",
             APP_TEST, "an error raised while the review is up is held"),
    Mutation("app-review-dismissal-not-released", APP_FILE,
             "    releaseRootModal('review');\n    showPendingReview();",
             "    showPendingReview();",
             APP_TEST, "an error raised while the review is up is held"),
    Mutation("app-android-review-hide-not-released", APP_FILE,
             "      if (modalOwner.current === null) releaseRootModal('review');",
             "",
             APP_TEST, "on Android the review"),
    Mutation("app-notice-ignores-error", APP_FILE,
             "    if (modalOwner.current !== 'notice' && isErrorShowing()) {",
             "    if (false) {",
             APP_TEST, "a return notice raised under an error"),
    Mutation("app-notice-not-claimed", APP_FILE,
             "    claimRootModal('notice');\n",
             "",
             APP_TEST, "an error raised while the notice is up"),
    Mutation("app-notice-dismissal-not-released", APP_FILE,
             "    releaseRootModal('notice');\n    setReturnNotice(null);",
             "    setReturnNotice(null);",
             APP_TEST, "an error raised while the notice is up"),
    Mutation("app-update-screen-keeps-slots", APP_FILE,
             "    forgetUnmountedModals();\n    const waiting = pendingRequestRef.current;",
             "    const waiting = pendingRequestRef.current;",
             APP_TEST, "the update screen unmounting the review"),
]


def sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def run_guard(guard: str) -> tuple[int, str]:
    env = {k: v for k, v in os.environ.items() if k != "NODE_OPTIONS"}
    proc = subprocess.run(
        ["npx", "jest", "--ci", "--runInBand", guard],
        cwd=APP,
        capture_output=True,
        text=True,
        env=env,
    )
    return proc.returncode, proc.stdout + proc.stderr


def failed_case(out: str, case: str) -> bool:
    return any("✕" in line and case in line for line in out.splitlines())


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--list", action="store_true")
    ap.add_argument("-k", dest="filter", default="")
    args = ap.parse_args()

    chosen = [m for m in MUTATIONS if args.filter in m.name]
    if args.list:
        for m in chosen:
            print(f"{m.name:42s} {m.path}")
        return 0

    print(f"{len(chosen)} mutations\n")
    failures: list[str] = []

    for m in chosen:
        target = APP / m.path
        original_bytes = target.read_bytes()
        before = sha256(target)
        text = original_bytes.decode("utf-8")

        hits = text.count(m.old)
        if hits != 1:
            failures.append(f"{m.name}: anchor matched {hits} times, expected 1")
            print(f"  SKIP  {m.name}: anchor matched {hits} times")
            continue

        target.write_text(text.replace(m.old, m.new), encoding="utf-8")
        try:
            if sha256(target) == before:
                failures.append(f"{m.name}: the mutation left {m.path} unchanged")
                print(f"  NOOP  {m.name}: file unchanged")
                continue
            code, out = run_guard(m.guard)
            ran = re.search(r"Tests:.*?(\d+) total", out)
            if not ran or ran.group(1) == "0":
                failures.append(f"{m.name}: no tests ran")
                print(f"  EMPTY {m.name}: no tests ran")
                continue
            if code != 0 and failed_case(out, m.expect_case):
                red = len([l for l in out.splitlines() if "✕" in l])
                print(f"  RED   {m.name}  ({red} case(s) failed)")
            else:
                why = "guard stayed green" if code == 0 else "failed, but not the named case"
                failures.append(f"{m.name}: {why}")
                print(f"  MISS  {m.name}: {why}")
                for line in out.splitlines():
                    if re.search(r"✕|Tests:", line):
                        print(f"        {line.strip()}")
        finally:
            target.write_bytes(original_bytes)
            if sha256(target) != before:
                failures.append(f"{m.name}: restore left {m.path} changed")
                print(f"  DIRTY {m.name}: {m.path} not restored")

    print()
    if failures:
        print(f"{len(failures)} problem(s):")
        for f in failures:
            print(f"  - {f}")
        return 1
    print(f"all {len(chosen)} mutations were caught, and every file restored")
    return 0


if __name__ == "__main__":
    sys.exit(main())
