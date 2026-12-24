/**
 * Which OPRF network a proof of each circuit talks to in each build, which
 * proof type it names there, and which key hash its answers must carry.
 *
 * The key hash is core's (`getPinnedOprfKeyHash` from `@zkproofport-app/core`),
 * looked up under core's name for this build's environment
 * ({@link OPRF_ENVIRONMENT_OF}). Every lookup is keyed by the app's environment
 * or the circuit id and ends at an error naming the key; nothing falls back to
 * another environment's network or key. Production has NO network here and no
 * key in core, so a production build refuses every wallet credential proof by
 * name (E3011, {@link OprfUnavailableError}) before anything is fetched or
 * signed, rather than using the test network.
 *
 * The network is chosen per (environment, circuit) ({@link OPRF_NETWORKS}):
 * in development and staging, the four production-bound circuits use TACEO's
 * staging network, which holds one key per proof type and checks our request
 * proof; dojang_playground, a development-only circuit with no staging key,
 * stays on the public test network. The proof type a request names is core's
 * (`getOprfProofType`), so it cannot drift from the key hash pinned beside it.
 *
 * Where a proof publishes the OPRF values is core's too
 * (`OPRF_PUBLIC_INPUT_LAYOUTS`, `readOprfPublicInputs`); import those from core.
 */
import {
  OPRF_CIRCUIT_IDS,
  OPRF_KEY_HASHES,
  getOprfProofType,
  getPinnedOprfKeyHash,
  type OprfCircuitId,
  type OprfEnvironment,
  type OprfProofType,
} from '@zkproofport-app/core';
import type {Environment} from '../config/contracts';

export {OPRF_CIRCUIT_IDS};
export type {OprfCircuitId};

export function isOprfCircuit(circuit: unknown): circuit is OprfCircuitId {
  return typeof circuit === 'string' && (OPRF_CIRCUIT_IDS as readonly string[]).includes(circuit);
}

function requireOprfCircuit(circuit: unknown): OprfCircuitId {
  if (!isOprfCircuit(circuit)) {
    throw new Error(`'${String(circuit)}' has no OPRF nullifier. Circuits that do: ${OPRF_CIRCUIT_IDS.join(', ')}.`);
  }
  return circuit;
}

/** This app's environment -> the environment name core uses for the same build. */
export const OPRF_ENVIRONMENT_OF: Readonly<Record<Environment, OprfEnvironment>> = Object.freeze({
  development: 'local',
  staging: 'staging',
  production: 'production',
});

/** Raised when a build has no OPRF network or key: shown as E3011. */
export class OprfUnavailableError extends Error {
  constructor(readonly environment: string, detail: string) {
    super(detail);
    this.name = 'OprfUnavailableError';
  }
}

const knownEnvironment = (env: unknown): env is Environment =>
  typeof env === 'string' && Object.prototype.hasOwnProperty.call(OPRF_ENVIRONMENT_OF, env);

function requireEnvironment(env: unknown): Environment {
  if (!knownEnvironment(env)) {
    throw new Error(`Unknown environment '${String(env)}'. Known: ${Object.keys(OPRF_ENVIRONMENT_OF).join(', ')}.`);
  }
  return env;
}

/**
 * The key hash a `circuit` proof made in `environment` must carry: core's
 * pinned row for {@link OPRF_ENVIRONMENT_OF}[environment]. An environment
 * whose core row is empty is refused with {@link OprfUnavailableError} naming
 * both names, before core is asked, so the screen shows E3011 rather than a
 * generic failure.
 */
export function pinnedOprfKeyHash(environment: unknown, circuit: unknown): string {
  const {coreEnv, id} = coreLookup(environment, circuit);
  return getPinnedOprfKeyHash(coreEnv, id);
}

/**
 * Core's environment name for `environment` and the circuit id, after
 * refusing an unknown environment, a circuit without an OPRF nullifier, and
 * an environment whose core row is empty ({@link OprfUnavailableError}).
 */
function coreLookup(environment: unknown, circuit: unknown): {coreEnv: OprfEnvironment; id: OprfCircuitId} {
  const env = requireEnvironment(environment);
  const id = requireOprfCircuit(circuit);
  const coreEnv = OPRF_ENVIRONMENT_OF[env];
  if (OPRF_KEY_HASHES[coreEnv] === null) {
    throw new OprfUnavailableError(env, `No OPRF key is registered for the '${env}' environment (core environment '${coreEnv}').`);
  }
  return {coreEnv, id};
}

/**
 * The proof type a request for a `circuit` proof made in `environment` names
 * (core's row for {@link OPRF_ENVIRONMENT_OF}[environment]); `null` for a
 * circuit evaluated on the public test network. An environment with no core
 * row is refused with {@link OprfUnavailableError}, like the key hash.
 */
export function oprfProofTypeFor(environment: unknown, circuit: unknown): OprfProofType | null {
  const {coreEnv, id} = coreLookup(environment, circuit);
  return getOprfProofType(coreEnv, id);
}

/** How a request is authorised at the nodes. */
export type OprfAuthMode =
  /**
   * The public test network's `basic` module: the public test API key, plus
   * the request-auth fields (which that module ignores), and no proof type.
   */
  | {kind: 'test-api-key'; apiKey: string}
  /**
   * TACEO's staging network: no API key; the request names its proof type,
   * which selects the circuit's key, and carries the wallet's EIP-712
   * OprfRequest proven by the app (circuits/oprf-request-auth), which the
   * request verifier beside each node checks (proofport-oprf/REQUEST-VERIFIER.md).
   */
  | {kind: 'proof-type'};

export interface OprfNetwork {
  /** Node base URLs, https. */
  nodes: readonly string[];
  threshold: number;
  /** The auth module's path segment. */
  module: string;
  auth: OprfAuthMode;
  /** The node client protocol version sent as `version=` (taceo-oprf-client 0.10.8). */
  clientVersion: string;
  /**
   * Per round, milliseconds. A cold test node took 7.5 s on 2026-11-17; the
   * first staging request after idle took 15.7 s in all on 2026-12-12.
   */
  roundTimeoutMs: number;
}

/**
 * The public test network: three nodes, any two answer. Its `basic` module
 * takes the public test API key (published in the network's own quickstart)
 * and evaluates any point; it has no module that checks our request proof.
 * The app still signs and proves every request and sends the request-auth
 * fields beside the key, so the flow is the same as on the staging network:
 * measured 2026-11-20 (src/oprf/__tests__/theTestNetworkAnswersTheAppsClient.network.test.ts),
 * the `basic` module answers a request whose auth carries the extra fields,
 * and refuses a wrong key with close code 4500 on every node. Used only by
 * dojang_playground.
 */
export const OPRF_TEST_NETWORK: OprfNetwork = Object.freeze({
  nodes: Object.freeze([
    'https://node0.eu.test.oprf.taceo.network',
    'https://node1.eu.test.oprf.taceo.network',
    'https://node2.eu.test.oprf.taceo.network',
  ]),
  threshold: 2,
  module: 'basic',
  auth: Object.freeze({kind: 'test-api-key', apiKey: 'taceo_3ZfE55WkcNWRweh5rcfpUNpi'}) as OprfAuthMode,
  clientVersion: '0.10.8',
  roundTimeoutMs: 20_000,
});

/**
 * TACEO's staging network: three nodes, any two answer, module `zkproofport`,
 * no API key. One key per proof type (core's TACEO_STAGING_OPRF_KEYS); a
 * request with an unknown proof type is closed with 4002, and one whose
 * request proof does not verify with 4506 (measured 2026-12-12).
 */
export const OPRF_STAGING_NETWORK: OprfNetwork = Object.freeze({
  nodes: Object.freeze([
    'https://eu.node0.test.starter.oprf.taceo.network',
    'https://eu.node1.test.starter.oprf.taceo.network',
    'https://eu.node2.test.starter.oprf.taceo.network',
  ]),
  threshold: 2,
  module: 'zkproofport',
  auth: Object.freeze({kind: 'proof-type'}) as OprfAuthMode,
  clientVersion: '0.10.8',
  roundTimeoutMs: 20_000,
});

const stagingRoutes: Readonly<Record<OprfCircuitId, OprfNetwork>> = Object.freeze({
  coinbase_attestation: OPRF_STAGING_NETWORK,
  coinbase_country_attestation: OPRF_STAGING_NETWORK,
  giwa_attestation: OPRF_STAGING_NETWORK,
  human_passport_score: OPRF_STAGING_NETWORK,
  // Asks with Coinbase KYC's proof type and key (core's temporary row).
  binance_attestation: OPRF_STAGING_NETWORK,
  dojang_playground: OPRF_TEST_NETWORK,
} satisfies Record<OprfCircuitId, OprfNetwork>);

/** environment -> circuit -> network. `null`: none exists for that environment. */
export const OPRF_NETWORKS: Readonly<Record<Environment, Readonly<Record<OprfCircuitId, OprfNetwork>> | null>> = Object.freeze({
  development: stagingRoutes,
  staging: stagingRoutes,
  production: null,
});

/**
 * The network a `circuit` proof made in `environment` talks to.
 *
 * @throws Error naming an unknown environment or a circuit without an OPRF
 *   nullifier; {@link OprfUnavailableError} for an environment with no
 *   network (production today).
 */
export function oprfNetworkFor(environment: unknown, circuit: unknown): OprfNetwork {
  if (!knownEnvironment(environment)) {
    throw new Error(`Unknown environment '${String(environment)}'. Known: ${Object.keys(OPRF_NETWORKS).join(', ')}.`);
  }
  const routes = OPRF_NETWORKS[environment];
  if (routes === null) {
    throw new OprfUnavailableError(environment, `No OPRF network is configured for the '${environment}' environment.`);
  }
  const id = requireOprfCircuit(circuit);
  const net = routes[id];
  if (net === undefined) {
    throw new Error(`No OPRF network is configured for ${id} in the '${environment}' environment.`);
  }
  return net;
}
