/**
 * Verifier contracts of the Android packages, per environment, signer variant
 * and circuit id.
 *
 * An Android proof of `coinbase_attestation`, `coinbase_country_attestation`, `oidc_domain_attestation`,
 * `giwa_attestation`, `dojang_playground` or `binance_attestation` is
 * made by another circuit than the iPhone's (`*_android`, `*_android_factory`:
 * other vk), so it verifies only on that package's own contract. The address
 * in FALLBACK_VERIFIERS is the iPhone circuit's and rejects every Android
 * proof; it is never used for one. A variant / environment / circuit with no
 * row here is refused by name (AndroidVerifierMissingError), never answered
 * with the standard address.
 *
 * Coinbase Country v2 rows: circuits 744900e (Base Sepolia) and a5bf7ba
 * (Base), deployed 2026-10-30, pinned by core 0.4.0-beta.2.
 *
 * Testnet rows: the bb 6.0.0 OPRF-nullifier contracts deployed 2026-11-20
 * (circuits 954eb90 records), pinned by core 0.4.0-beta.9. Production rows
 * are the bb 4.2 contracts core 0.4.0-beta.9 lists in AWAITING_REDEPLOY; they
 * move with the production release.
 *
 * Earlier rows (circuits e02e674, deployed 2026-10-28; @zkproofport-app/core
 * 0.4.0-beta.1 pins all of them in PINNED_VARIANT_VERIFIERS, held to it by
 * verifierAddressesComeFromCore.test.ts; on-chain verification asks core for
 * the contract by signerVariant and passes these only as the claim):
 *   Base Sepolia (84532), development and staging -- the chain these circuits
 *   already use in those builds. The same packages are also on Ethereum
 *   Sepolia (oidc android 0xbb430a01...e62f, oidc android_factory
 *   0x17ed7935...367a, coinbase android 0x9432c878...b794, coinbase
 *   android_factory 0xeb101079...4100); the app does not use that chain for
 *   these circuits.
 *   Base mainnet (8453), production -- circuits da21683, deployed 2026-10-29,
 *   the same runtime code as the Base Sepolia contracts
 *   (circuits scripts/compare-verifier-code.py). Also on Ethereum mainnet
 *   (oidc android 0x6f36db49...bca0, oidc android_factory 0xe60947dd...2880,
 *   coinbase android 0x099bacd6...c117, coinbase android_factory
 *   0x5798eee0...b72b); the app does not use that chain for these circuits.
 */
import type {CircuitName} from './circuitIds';
import {CIRCUIT_NETWORKS, type Environment} from './contracts';

export type AndroidVerifierVariant = 'android' | 'android_factory';

export interface VariantVerifier {
  address: string;
  chainId: number;
}

const BASE_SEPOLIA = 84532;
const BASE = 8453;
const GIWA_SEPOLIA = 91342;
const BSC_TESTNET = 97;

/*
 * GIWA KYC and the Dojang Playground v2 (device status statement), Android
 * packages, GIWA Sepolia in every build, deployed 2026-11-27 (circuits
 * deployments/91342/GiwaAttestationV2Android*.json, DojangPlaygroundV2Android*.json).
 */
const GIWA_ANDROID = Object.freeze({
  giwa_attestation: Object.freeze({address: '0x428074597be3D784535e40F9b1cDfe048AF57F03', chainId: GIWA_SEPOLIA}),
  dojang_playground: Object.freeze({address: '0x7fc2059a73cEF2b572C8deEe911c72963dCB4A8a', chainId: GIWA_SEPOLIA}),
});
const GIWA_ANDROID_FACTORY = Object.freeze({
  giwa_attestation: Object.freeze({address: '0x465FAB030D82241BD95268704537A782B8109807', chainId: GIWA_SEPOLIA}),
  dojang_playground: Object.freeze({address: '0x0b3Af3DFc67dC65E0145c37ee00230139d579F64', chainId: GIWA_SEPOLIA}),
});

/*
 * Binance KYC, Android packages, BNB Smart Chain testnet in every build,
 * deployed 2026-12-25 (circuits deployments/97/BinanceAttestationAndroid*.json).
 */
const BINANCE_ANDROID = Object.freeze({
  binance_attestation: Object.freeze({address: '0xE67D6164CB401f0755C288d79eE8408955557542', chainId: BSC_TESTNET}),
});
const BINANCE_ANDROID_FACTORY = Object.freeze({
  binance_attestation: Object.freeze({address: '0x4502104005440668Bb05221Dd0CD7cF05f1eC0C2', chainId: BSC_TESTNET}),
});

const TESTNET_ROWS: Readonly<Record<AndroidVerifierVariant, Readonly<Partial<Record<CircuitName, VariantVerifier>>>>> = Object.freeze({
  android: Object.freeze({
    oidc_domain_attestation: Object.freeze({address: '0x31feA05b9Fa197B591D66cFf0FEF5698e6A5D9C0', chainId: BASE_SEPOLIA}),
    coinbase_attestation: Object.freeze({address: '0x551AF332B494658eCe6124C1a5c48202c0580E28', chainId: BASE_SEPOLIA}),
    coinbase_country_attestation: Object.freeze({address: '0x8e86Cc23c908792AD4F2EB1Df9A485a518eeea0e', chainId: BASE_SEPOLIA}),
    ...GIWA_ANDROID,
    ...BINANCE_ANDROID,
  }),
  android_factory: Object.freeze({
    oidc_domain_attestation: Object.freeze({address: '0xaef0AF1b129035B6CEEf40241fD75871D15A5f41', chainId: BASE_SEPOLIA}),
    coinbase_attestation: Object.freeze({address: '0xE0982A6ECfFc0eF1bD43d1D8bFE8C5089f3fF5BD', chainId: BASE_SEPOLIA}),
    coinbase_country_attestation: Object.freeze({address: '0x26D4Cfae6654C31d10D669C0EbC6428802ADF9d0', chainId: BASE_SEPOLIA}),
    ...GIWA_ANDROID_FACTORY,
    ...BINANCE_ANDROID_FACTORY,
  }),
});

export const ANDROID_VARIANT_VERIFIERS: Readonly<Record<Environment, Readonly<Record<AndroidVerifierVariant, Readonly<Partial<Record<CircuitName, VariantVerifier>>>>>>> =
  Object.freeze({
    development: TESTNET_ROWS,
    staging: TESTNET_ROWS,
    production: Object.freeze({
      android: Object.freeze({
        oidc_domain_attestation: Object.freeze({address: '0x3D99a36B39231Bc35f6E840f18AC443bf5D229de', chainId: BASE}),
        coinbase_attestation: Object.freeze({address: '0x836D8b0fd01Bed4e34220EBCeE6d63265951fbF9', chainId: BASE}),
        coinbase_country_attestation: Object.freeze({address: '0xB57182062141F59Ddbb98DA73764Ec1676689832', chainId: BASE}),
        ...GIWA_ANDROID,
        ...BINANCE_ANDROID,
      }),
      android_factory: Object.freeze({
        oidc_domain_attestation: Object.freeze({address: '0x1b8E60dB8b51015CDB1983F64C1210AC40d8F532', chainId: BASE}),
        coinbase_attestation: Object.freeze({address: '0x87d9a66CAcaC95b2Bc43bAc8E610c59ACB67c5E0', chainId: BASE}),
        coinbase_country_attestation: Object.freeze({address: '0x1F2975abd0711Cf6B98084829e04712eE105d8f7', chainId: BASE}),
        ...GIWA_ANDROID_FACTORY,
        ...BINANCE_ANDROID_FACTORY,
      }),
    }),
  });

export class AndroidVerifierMissingError extends Error {
  constructor(readonly circuit: string, readonly env: string, readonly variant: string) {
    super(
      `No ${variant} verifier for ${circuit} in the ${env} build: an Android proof of it cannot be checked by anyone, ` +
        "so it is not made or sent (the iPhone circuit's verifier rejects it). src/config/variantVerifiers.ts",
    );
    this.name = 'AndroidVerifierMissingError';
  }
}

/**
 * The contract an Android proof of `circuit` verifies on, in `env`. Throws
 * AndroidVerifierMissingError for a missing row, and an Error when the row's
 * chain is not the chain the app uses for the circuit in that build.
 */
export function androidVerifierFor(circuit: string, env: Environment, variant: AndroidVerifierVariant): VariantVerifier {
  const byEnv = Object.prototype.hasOwnProperty.call(ANDROID_VARIANT_VERIFIERS, env) ? ANDROID_VARIANT_VERIFIERS[env] : undefined;
  if (!byEnv) throw new Error(`Unknown environment '${env}'. Known: ${Object.keys(ANDROID_VARIANT_VERIFIERS).join(', ')}.`);
  const byVariant = Object.prototype.hasOwnProperty.call(byEnv, variant) ? byEnv[variant] : undefined;
  if (!byVariant) throw new Error(`Unknown Android signer variant '${variant}'. Known: ${Object.keys(byEnv).join(', ')}.`);
  const row = Object.prototype.hasOwnProperty.call(byVariant, circuit) ? byVariant[circuit as CircuitName] : undefined;
  if (!row || !row.address) throw new AndroidVerifierMissingError(circuit, env, variant);
  const network = CIRCUIT_NETWORKS[env][circuit as CircuitName];
  if (!network || network.chainId !== row.chainId) {
    throw new Error(
      `The ${variant} verifier for ${circuit} is on chain ${row.chainId}, but the ${env} build uses chain ${network?.chainId} for it`,
    );
  }
  return row;
}
