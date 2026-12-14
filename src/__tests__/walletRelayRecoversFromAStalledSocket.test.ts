/**
 * The WalletConnect relay connection must recover by itself after the phone
 * switches to a wallet app on the same device and back.
 *
 * On 2026-12-14 an Android phone running ZKProofport 1.10.1 (WalletConnect
 * core 2.23.1) and MetaMask on the same phone failed every wallet request with
 * E4002 "Failed to publish payload ... tag:1108". The relay never acknowledged
 * the request in 60 seconds, including 43 seconds with the app in the
 * foreground. The log also showed `MaxListenersExceededWarning: 11 disconnect
 * listeners`: eleven connection attempts were running at once against the
 * relay, and nothing in the client ever restarted the stalled socket.
 *
 * Three behaviours of the relayer in `@walletconnect/core` decide whether
 * that state heals. 2.23.1 has none of them; 2.23.5 added the restart on a
 * stall, and 2.23.9 added the other two. `package.json` pins the version
 * through `overrides`, so these tests fail if the pin goes back.
 *
 *   1. Callers that find the socket down share ONE connection attempt.
 *      In 2.23.1 `toEstablishConnection()` called `connect()` directly. Every
 *      publish retry (once per 5 s heartbeat), every subscribe and every
 *      request started its own attempt, and each attempt replaced the socket
 *      the others were waiting on.
 *   2. A new socket closes the previous one. In 2.23.1 `createProvider()`
 *      dropped the old provider's listeners and left its socket open.
 *   3. A publish or subscribe that stalls restarts the transport. In 2.23.1
 *      `connection_stalled` was emitted and nobody listened.
 */
import {EventEmitter} from 'events';
import {Relayer, RELAYER_EVENTS} from '@walletconnect/core';

import {readFileSync} from 'fs';
import {join} from 'path';

const APP = join(__dirname, '..', '..');
// The packages' `exports` maps do not expose package.json, so read the
// installed copy the app resolves -- there is exactly one of each.
const installed = (name: string) =>
  JSON.parse(readFileSync(join(APP, 'node_modules', name, 'package.json'), 'utf8')) as {version: string};
const corePackage = installed('@walletconnect/core');
const signClientPackage = installed('@walletconnect/sign-client');
const universalProviderPackage = installed('@walletconnect/universal-provider');
const appPackage = JSON.parse(readFileSync(join(APP, 'package.json'), 'utf8')) as {overrides: Record<string, string>};

type AnyRelayer = Record<string, any>;

/** A relayer instance without running its constructor (which needs a whole core). */
function bareRelayer(): AnyRelayer {
  const r = Object.create((Relayer as unknown as {prototype: object}).prototype) as AnyRelayer;
  r.logger = {trace() {}, debug() {}, info() {}, warn() {}, error() {}, fatal() {}};
  r.events = new EventEmitter();
  r.transportExplicitlyClosed = false;
  r.connectPromise = undefined;
  r.confirmOnlineStateOrThrow = async () => {};
  return r;
}

/** A provider whose socket reports the given WebSocket readyState. */
function providerWithSocket(readyState: number) {
  return {
    connection: {socket: {readyState}},
    on: jest.fn(),
    off: jest.fn(),
    disconnect: jest.fn(async () => {}),
  };
}

const flush = () => new Promise(resolve => setImmediate(resolve));

function versionAtLeast(version: string, min: [number, number, number]): boolean {
  const parts = version.split(/[.-]/).slice(0, 3).map(Number);
  for (let i = 0; i < 3; i++) {
    if (parts[i] !== min[i]) return parts[i] > min[i];
  }
  return true;
}

describe('the WalletConnect relay recovers from a stalled socket', () => {
  it('runs a WalletConnect core, sign client and universal provider that contain the fixes', () => {
    for (const [name, version] of [
      ['@walletconnect/core', corePackage.version],
      ['@walletconnect/sign-client', signClientPackage.version],
      ['@walletconnect/universal-provider', universalProviderPackage.version],
    ]) {
      if (!versionAtLeast(version, [2, 23, 9])) {
        throw new Error(`${name} is ${version}; the relay reconnect fixes are in 2.23.9 and later.`);
      }
    }
    // The three packages move together: a sign client from one release over a
    // core from another is not a combination WalletConnect publishes.
    expect(signClientPackage.version).toBe(corePackage.version);
    expect(universalProviderPackage.version).toBe(corePackage.version);
  });

  it('pins the same version in package.json overrides that is installed', () => {
    expect(appPackage.overrides['@walletconnect/core']).toBe(corePackage.version);
    expect(appPackage.overrides['@walletconnect/universal-provider']).toBe(universalProviderPackage.version);
  });

  it('starts one connection attempt however many callers find the socket down', async () => {
    const r = bareRelayer();
    r.provider = providerWithSocket(3); // CLOSED
    let release: () => void = () => {};
    r.connect = jest.fn(
      () =>
        new Promise<void>(resolve => {
          release = () => {
            r.provider = providerWithSocket(1);
            resolve();
          };
        }),
    );

    // A publish, its heartbeat retry, a subscribe check and a second request,
    // all arriving while the socket is down.
    const callers = [1, 2, 3, 4].map(() => r.toEstablishConnection());
    await flush();
    expect(r.connect).toHaveBeenCalledTimes(1);

    release();
    await Promise.all(callers);
    expect(r.connect).toHaveBeenCalledTimes(1);
    expect(r.connectPromise).toBeUndefined();
  });

  it('starts a fresh attempt after the previous one has finished', async () => {
    const r = bareRelayer();
    r.provider = providerWithSocket(3);
    r.connect = jest.fn(async () => {});
    await r.toEstablishConnection();
    await r.toEstablishConnection();
    // The socket never opened, so each later caller tries again rather than
    // waiting on an attempt that is already over.
    expect(r.connect).toHaveBeenCalledTimes(2);
  });

  it('does not connect when the socket is already open', async () => {
    const r = bareRelayer();
    r.provider = providerWithSocket(1);
    r.connect = jest.fn(async () => {});
    await r.toEstablishConnection();
    expect(r.connect).not.toHaveBeenCalled();
  });

  it('a failed attempt reaches every waiting caller and clears the way for the next', async () => {
    const r = bareRelayer();
    r.provider = providerWithSocket(3);
    let fail: (e: Error) => void = () => {};
    r.connect = jest.fn(() => new Promise<void>((_, reject) => (fail = reject)));
    const callers = [1, 2, 3].map(() => r.toEstablishConnection().then(() => 'ok', (e: Error) => e.message));
    await flush();
    fail(new Error('relay unreachable'));
    expect(await Promise.all(callers)).toEqual(['relay unreachable', 'relay unreachable', 'relay unreachable']);
    expect(r.connect).toHaveBeenCalledTimes(1);
    expect(r.connectPromise).toBeUndefined();
  });

  it('closes the previous socket when it opens a new one', async () => {
    const r = bareRelayer();
    const previous = providerWithSocket(1); // still OPEN
    r.provider = previous;
    r.relayUrl = 'wss://relay.walletconnect.org';
    r.projectId = 'test-project';
    r.protocol = 'wc';
    r.version = 2;
    r.core = {crypto: {signJWT: jest.fn(async () => 'jwt')}};
    // An instance field the skipped constructor would have set.
    r.registerProviderListeners = jest.fn();
    await r.createProvider();
    expect(previous.disconnect).toHaveBeenCalledTimes(1);
    expect(r.provider).not.toBe(previous);
  });

  it('restarts the transport when a publish or subscribe stalls', async () => {
    const r = bareRelayer();
    r.core = {heartbeat: {on: jest.fn()}};
    r.restartTransport = jest.fn(async () => {});
    await r.registerEventListeners();

    r.events.emit(RELAYER_EVENTS.connection_stalled);
    // The first restart is immediate (no backoff); give its timer a turn.
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(r.restartTransport).toHaveBeenCalledTimes(1);
  });

  it('does not restart a transport the app closed on purpose', async () => {
    const r = bareRelayer();
    r.core = {heartbeat: {on: jest.fn()}};
    r.restartTransport = jest.fn(async () => {});
    await r.registerEventListeners();
    r.transportExplicitlyClosed = true;

    r.events.emit(RELAYER_EVENTS.connection_stalled);
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(r.restartTransport).not.toHaveBeenCalled();
  });
});
