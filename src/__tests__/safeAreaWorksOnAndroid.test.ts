/**
 * React Native's own SafeAreaView pads only on iOS. With edge-to-edge on
 * Android (gradle.properties `edgeToEdgeEnabled=true`, and forced by Android 16
 * for targetSdk 36), a screen wrapped in it draws under the status bar.
 * Every screen takes SafeAreaView from react-native-safe-area-context instead.
 */
import * as fs from 'fs';
import * as path from 'path';

const ROOT = path.resolve(__dirname, '..', '..');

function sourceFiles(dir: string): string[] {
  return fs.readdirSync(dir, {withFileTypes: true}).flatMap(entry => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      return entry.name === '__tests__' || entry.name === 'node_modules' ? [] : sourceFiles(full);
    }
    return /\.(tsx?|jsx?)$/.test(entry.name) ? [full] : [];
  });
}

const CORE_SAFE_AREA = /import\s*\{[^}]*\bSafeAreaView\b[^}]*\}\s*from\s*['"]react-native['"]/;

describe('safe area on Android', () => {
  const files = [...sourceFiles(path.join(ROOT, 'src')), path.join(ROOT, 'App.tsx')];

  it('scans the app source', () => {
    expect(files.length).toBeGreaterThan(50);
  });

  it("no file imports React Native's iOS-only SafeAreaView", () => {
    const offenders = files
      .filter(file => CORE_SAFE_AREA.test(fs.readFileSync(file, 'utf8')))
      .map(file => path.relative(ROOT, file));
    expect(offenders).toEqual([]);
  });

  // On iOS the library's SafeAreaView pads by the whole window's insets, not
  // by where the view sits. Left at the default (all four edges), a screen
  // under a navigation header gains the status bar height a second time, and
  // one above the tab bar gains the home indicator. Measured 2026-12-02 on the
  // country screen: content at 201 pt instead of 139. Each screen states the
  // edges it actually touches; only views that cover the whole window use the
  // default.
  const FULL_WINDOW = new Set(['src/screens/UpdateRequiredScreen.tsx', 'src/components/ProofRequestModal.tsx']);

  it('every SafeAreaView that is not full-window names its edges', () => {
    const missing = files
      .filter(file => !FULL_WINDOW.has(path.relative(ROOT, file)))
      .flatMap(file => {
        const text = fs.readFileSync(file, 'utf8');
        return [...text.matchAll(/<SafeAreaView\b[^>]*>/g)]
          .filter(m => !/\bedges=/.test(m[0]))
          .map(() => path.relative(ROOT, file));
      });
    expect(missing).toEqual([]);
  });

  // A Modal reaches the bottom of the window, behind the Android navigation bar
  // once the app is edge-to-edge. Measured 2026-12-08 on KProof (same change):
  // an error sheet's button sat half under the bar. Every Modal screen accounts
  // for the bar, through useSafeAreaInsets or a library SafeAreaView.
  it('every file that draws a Modal accounts for the navigation bar', () => {
    const missing = files
      .filter(file => {
        const text = fs.readFileSync(file, 'utf8');
        return /<Modal\b/.test(text) && !/useSafeAreaInsets\(\)|<SafeAreaView\b/.test(text);
      })
      .map(file => path.relative(ROOT, file));
    expect(missing).toEqual([]);
  });

  it('the pattern catches the import shape it guards against', () => {
    expect(CORE_SAFE_AREA.test("import {Text, SafeAreaView, View} from 'react-native';")).toBe(true);
    expect(CORE_SAFE_AREA.test("import {SafeAreaView} from 'react-native-safe-area-context';")).toBe(false);
  });
});
