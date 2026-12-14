#!/usr/bin/env python3
"""Install a Play-signed build on a USB-connected phone, straight from Play.

    scripts/play-install-build.py <versionCode> <adb-serial>

Why: the Play Store app on a test phone does not always offer a build that is
live on a testing track (2026-12-14: "removing your account from the testing
program" with no install button, while the console showed the tester listed).
This fetches the same Play-signed APKs Play would deliver and installs them
with adb, so a device test runs the exact R8-processed, Play-signed binary.

It takes the UNPROTECTED split APKs. The protected set (and the universal APK)
carries Play's automatic protection and refuses to run unless installed by the
Play Store ("Get this app from Play"). Play Integrity still recognises the
unprotected build: the proofs on 2026-12-14 passed its verdict checks.

Splits picked: base, the phone's ABI, its screen density bucket and the en/ko
language splits. The existing app is uninstalled first (its signature may
differ), which clears the app's data.

Uses the Play publisher key through play-api.py (see that file for the key).
"""
import importlib.util
import json
import os
import subprocess
import sys
import tempfile
import urllib.parse
import urllib.request

PACKAGE = "com.masselabs.zkproofport"
API = f"https://androidpublisher.googleapis.com/androidpublisher/v3/applications/{PACKAGE}"
HERE = os.path.dirname(os.path.abspath(__file__))


def density_bucket(dpi: int) -> str:
    for limit, name in ((140, "ldpi"), (200, "mdpi"), (280, "hdpi"), (400, "xhdpi"), (560, "xxhdpi")):
        if dpi < limit:
            return f"config.{name}"
    return "config.xxxhdpi"


def adb(serial, *args):
    return subprocess.run(["adb", "-s", serial, *args], capture_output=True, text=True, check=True).stdout.strip()


def main():
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    version_code, serial = sys.argv[1], sys.argv[2]

    spec = importlib.util.spec_from_file_location("play_api", os.path.join(HERE, "play-api.py"))
    play_api = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(play_api)
    token = play_api.access_token()

    def get(url):
        return urllib.request.urlopen(urllib.request.Request(url, headers={"Authorization": f"Bearer {token}"})).read()

    sets = json.loads(get(f"{API}/generatedApks/{version_code}"))["generatedApks"]
    if len(sets) != 1:
        sys.exit(f"Expected one signing certificate for {version_code}, got {len(sets)}.")
    splits = sets[0].get("unprotectedGeneratedSplitApks")
    if not splits:
        sys.exit(f"Play holds no unprotected split APKs for {version_code}.")

    abi = adb(serial, "shell", "getprop", "ro.product.cpu.abi").replace("-", "_")
    dpi = int(adb(serial, "shell", "wm", "density").split(":")[-1].strip().split()[0])
    sdk = int(adb(serial, "shell", "getprop", "ro.build.version.sdk"))
    want = {None, f"config.{abi}", density_bucket(dpi), "config.en", "config.ko"}

    variants = sorted({s["variantId"] for s in splits})
    # The highest variant is the one for the newest SDK range; older phones
    # would need the targeting info, which this script does not read.
    variant = variants[-1]
    chosen = [s for s in splits if s["variantId"] == variant and s.get("splitId") in want]
    names = {s.get("splitId") for s in chosen}
    missing = want - names
    if missing:
        sys.exit(f"Variant {variant} lacks {sorted(m or 'base' for m in missing)} (phone: {abi}, {dpi} dpi, SDK {sdk}).")

    out = tempfile.mkdtemp(prefix=f"play-{version_code}-")
    paths = []
    for s in chosen:
        data = get(f"{API}/generatedApks/{version_code}/downloads/"
                   f"{urllib.parse.quote(s['downloadId'], safe='')}:download?alt=media")
        path = os.path.join(out, (s.get("splitId") or "base") + ".apk")
        with open(path, "wb") as f:
            f.write(data)
        paths.append(path)
        print(f"{os.path.basename(path)} {len(data)} bytes")

    subprocess.run(["adb", "-s", serial, "uninstall", PACKAGE], capture_output=True, text=True)
    subprocess.run(["adb", "-s", serial, "install-multiple", *paths], check=True)
    installed = adb(serial, "shell", "dumpsys", "package", PACKAGE)
    line = next((l.strip() for l in installed.splitlines() if "versionCode=" in l), "")
    if f"versionCode={version_code}" not in line:
        sys.exit(f"Install finished but the phone reports: {line or 'no package'}")
    print(f"Installed {PACKAGE} {line}")


if __name__ == "__main__":
    main()
