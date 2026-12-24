/**
 * JSON-RPC over several public endpoints: which failures are worth another
 * try, and how long to wait before it.
 *
 * An endpoint can refuse in four ways, and they are not the same answer:
 * `busy` (HTTP 429 / 503 / 529, or a rate-limit error in a 200 body) is asked
 * again after a pause; `transport` and `rpc` move on to the next endpoint;
 * `revert` is the CONTRACT's answer, and no other endpoint would say
 * otherwise, so it is never retried.
 */
export type RpcFailure = 'busy' | 'transport' | 'rpc' | 'revert';

export class ChainRpcError extends Error {
  constructor(readonly kind: RpcFailure, message: string, readonly retryAfterMs: number | null = null) {
    super(message);
    this.name = 'ChainRpcError';
  }
}

export interface RpcDeps {
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  timeoutMs?: number;
}

const BUSY_STATUS = new Set([429, 503, 529]);
const REVERTED = /revert/i;
const RATE_LIMITED = /rate.?limit|too many requests|limit exceeded|capacity|throttl/i;
const TIMEOUT_MS = 8_000;
/** Longest pause a server's Retry-After is honoured for. */
const MAX_PAUSE_MS = 5_000;
const BASE_PAUSE_MS = 400;
/** Times the whole endpoint list is walked before giving up. */
export const RPC_ROUNDS = 4;

const realSleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

/** The endpoint's host, for the log: a path can carry more than a name. */
export function endpointName(url: string): string {
  return url.replace(/^https?:\/\//, '').split('/')[0];
}

function retryAfter(res: Response): number | null {
  const raw = res.headers?.get?.('retry-after');
  if (!raw || !/^\d+$/.test(raw.trim())) return null;
  return Math.min(Number(raw) * 1000, MAX_PAUSE_MS);
}

/** One request to one endpoint. Throws ChainRpcError for every failure. */
export async function rpcOnce(url: string, method: string, params: unknown[], deps: RpcDeps = {}): Promise<unknown> {
  const doFetch = deps.fetchImpl ?? fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), deps.timeoutMs ?? TIMEOUT_MS);
  const where = `${method} at ${endpointName(url)}`;
  try {
    let res: Response;
    let body: {result?: unknown; error?: {code?: unknown; message?: unknown}};
    try {
      res = await doFetch(url, {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({jsonrpc: '2.0', id: 1, method, params}),
        signal: controller.signal,
      });
      if (BUSY_STATUS.has(res.status)) {
        throw new ChainRpcError('busy', `${where}: HTTP ${res.status}`, retryAfter(res));
      }
      body = (await res.json().catch(() => {
        throw new ChainRpcError('transport', `${where}: HTTP ${res.status}, not JSON`);
      })) as typeof body;
    } catch (e) {
      if (e instanceof ChainRpcError) throw e;
      throw new ChainRpcError('transport', `${where}: ${e instanceof Error ? e.message : String(e)}`);
    }
    if (body === null || typeof body !== 'object') throw new ChainRpcError('transport', `${where}: not a JSON-RPC answer`);
    if (body.error) {
      const message = String(body.error.message ?? JSON.stringify(body.error));
      if (body.error.code === 3 || REVERTED.test(message)) throw new ChainRpcError('revert', `${where}: ${message}`);
      if (RATE_LIMITED.test(message)) throw new ChainRpcError('busy', `${where}: ${message}`);
      throw new ChainRpcError('rpc', `${where}: ${message}`);
    }
    if (!res.ok) throw new ChainRpcError('transport', `${where}: HTTP ${res.status}`);
    if (!Object.prototype.hasOwnProperty.call(body, 'result')) throw new ChainRpcError('transport', `${where}: no result`);
    return body.result;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * `ask` on each endpoint in turn, starting at `start`, until one answers.
 * After every full walk that found a busy endpoint, a growing pause. A revert
 * is thrown at once: it is the contract's answer.
 */
export async function askInTurn<T>(
  urls: readonly string[],
  ask: (url: string) => Promise<T>,
  deps: RpcDeps & {start?: number; rounds?: number} = {},
): Promise<T> {
  if (urls.length === 0) throw new Error('No endpoint to ask.');
  const failures: string[] = [];
  const rounds = deps.rounds ?? RPC_ROUNDS;
  for (let round = 0; round < rounds; round++) {
    let pause = BASE_PAUSE_MS * 2 ** round;
    for (let i = 0; i < urls.length; i++) {
      try {
        return await ask(urls[((deps.start ?? 0) + i) % urls.length]);
      } catch (e) {
        if (!(e instanceof ChainRpcError) || e.kind === 'revert') throw e;
        failures.push(e.message);
        if (e.retryAfterMs !== null) pause = Math.max(pause, e.retryAfterMs);
      }
    }
    if (round < rounds - 1) await (deps.sleep ?? realSleep)(pause);
  }
  throw new ChainRpcError('transport', `No endpoint answered: ${failures.join('; ')}`);
}

/**
 * All endpoints at once; the first non-null answer wins. `null` when every
 * endpoint answered null; a ChainRpcError when none had it and at least one
 * did not answer (after the retries), so silence never reads as "no".
 */
export async function firstAnswer<T>(
  urls: readonly string[],
  ask: (url: string) => Promise<T | null>,
  deps: RpcDeps & {rounds?: number} = {},
): Promise<T | null> {
  if (urls.length === 0) throw new Error('No endpoint to ask.');
  const rounds = deps.rounds ?? RPC_ROUNDS;
  for (let round = 0; ; round++) {
    try {
      return await raceForAnswer(urls, ask);
    } catch (e) {
      if (!(e instanceof ChainRpcError) || round >= rounds - 1) throw e;
      await (deps.sleep ?? realSleep)(BASE_PAUSE_MS * 2 ** round);
    }
  }
}

function raceForAnswer<T>(urls: readonly string[], ask: (url: string) => Promise<T | null>): Promise<T | null> {
  return new Promise((resolve, reject) => {
    let left = urls.length;
    const failures: string[] = [];
    const done = () => {
      left -= 1;
      if (left > 0) return;
      if (failures.length > 0) reject(new ChainRpcError('transport', `Not every endpoint answered: ${failures.join('; ')}`));
      else resolve(null);
    };
    for (const url of urls) {
      ask(url).then(
        value => {
          if (value !== null) resolve(value);
          else done();
        },
        e => {
          failures.push(e instanceof Error ? e.message : String(e));
          done();
        },
      );
    }
  });
}
