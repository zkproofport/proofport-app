/**
 * The device statement for Binance KYC: right before proving, read the token
 * contract on BNB Smart Chain, and only if this wallet holds exactly one token
 * have this iPhone's App Attest key sign a 201-byte statement saying so. The
 * circuit verifies the statement and its signer.
 *
 * Layout (circuits `binance-libs/src/statement.nr`, which checks every field
 * but the token id):
 *
 *   off  len  field
 *     0   16  "ZKProofport/TH/1"
 *    16   32  keccak256("binance_attestation")
 *    48   20  wallet                         = the proven wallet
 *    68    8  attested_at, unix seconds, BE  = public attested_at
 *    76    8  chain id, BE                   56
 *    84   20  token contract
 *   104   32  token id (tokenIdOf)           carried, not checked
 *   136    1  balance (balanceOf)            1
 *   137   32  the digest the wallet will sign
 *   169   32  scope Field, BE                = public scope
 *
 * iPhone only: the circuit has one package. On Android this ends at E2029
 * before anything is read or signed.
 */
import {ethers} from 'ethers';
import type {TypedAction} from '../config/circuitIds';
import {currentSignerPlatform, type SignerPlatform} from '../config/signerPlatform';
import {BABT_CONTRACT, BNB_CHAIN_ID} from '../config/holdingSources';
import {oprfScopeBytesOf} from '../oprf/circuitInputs';
import {getCircuitDisplayName} from '../utils/circuit';
import {signedDigestOf, walletSigning} from '../utils/signedAction';
import {requireTokenHolding, TokenHoldingError, type TokenHolding} from '../utils/tokenHolding';
import {assertClientData, ensureAttestedKey, type AppAttestDeps} from './appAttestKey';
import {getAppAttestNative, type AppAttestNative} from './nativeAppAttest';
import {requireProductionCredential, type AppAttestWitness} from './revocationStatement';

export const HOLDING_CIRCUIT = 'binance_attestation' as const;
export const HOLDING_STATEMENT_LEN = 201;
/** Where the statement holds what the input builder and the hook compare. */
export const HOLDING_OFFSET = Object.freeze({tag: 16, wallet: 48, chainId: 76, token: 84, balance: 136, digest: 137, scope: 169});
const MAGIC = 'ZKProofport/TH/1';
const MAX_SECONDS = 253402300799;

function u64be(value: number, what: string): number[] {
  if (!Number.isSafeInteger(value) || value <= 0 || value > MAX_SECONDS) {
    throw new Error(`${what} must be a whole number from 1 to ${MAX_SECONDS}, got ${value}`);
  }
  return Array.from(ethers.utils.zeroPad(ethers.utils.arrayify(value), 8));
}

function word(value: string | Uint8Array, what: string): number[] {
  const b = ethers.utils.arrayify(value);
  if (b.length !== 32) throw new Error(`${what} is ${b.length} bytes, not 32`);
  return Array.from(b);
}

export interface HoldingStatementFields {
  wallet: string;
  attestedAt: number;
  tokenId: string;
  requestDigest: string;
  scope: Uint8Array;
}

/**
 * The 201 bytes. There is no balance argument: the statement can only say 1,
 * and only a TokenHolding (a balance of exactly 1) has a token id to give.
 */
export function buildHoldingStatement(f: HoldingStatementFields): Uint8Array {
  if (!ethers.utils.isAddress(f.wallet)) throw new Error(`wallet is not an address: ${f.wallet}`);
  const out = Uint8Array.from([
    ...ethers.utils.toUtf8Bytes(MAGIC),
    ...ethers.utils.arrayify(ethers.utils.id(HOLDING_CIRCUIT)),
    ...ethers.utils.arrayify(ethers.utils.getAddress(f.wallet)),
    ...u64be(f.attestedAt, 'attestedAt'),
    ...u64be(BNB_CHAIN_ID, 'chain id'),
    ...ethers.utils.arrayify(BABT_CONTRACT),
    ...word(f.tokenId, 'token id'),
    0x01,
    ...word(f.requestDigest, 'request digest'),
    ...word(f.scope, 'scope'),
  ]);
  if (out.length !== HOLDING_STATEMENT_LEN) throw new Error(`statement is ${out.length} bytes, not ${HOLDING_STATEMENT_LEN}`);
  return out;
}

export interface HoldingStatementRequest {
  walletAddress: string;
  scopeString: string;
  /** The request id the wallet's typed request names; the hook must be given the same one. */
  requestId: string;
  action?: TypedAction;
  /** The token whose mint transaction is being proved. */
  tokenId: string;
  log: (msg: string) => void;
}

/** The digest the wallet will sign for this request (the statement's offset 137). */
export function holdingRequestDigest(scopeString: string, requestId: string, action?: TypedAction): string {
  return signedDigestOf(walletSigning({scope: scopeString, circuitId: HOLDING_CIRCUIT, requestId}, action).signed);
}

export interface HoldingStatementOverrides {
  platform?: SignerPlatform;
  native?: AppAttestNative;
  keyDeps?: Pick<AppAttestDeps, 'storage' | 'pinnedCaKeyHash'>;
  /** Tests only: the on-chain read and the clock. */
  requireHolding?: typeof requireTokenHolding;
  now?: () => number;
}

/** Refuses a phone this circuit has no package for (E2029). Called before any lookup. */
export function requireHoldingPlatform(platform: SignerPlatform = currentSignerPlatform()): void {
  if (platform === 'ios') return;
  throw new TokenHoldingError('iphone_only', `${getCircuitDisplayName(HOLDING_CIRCUIT)} is proved on iPhone; this phone is '${platform}'.`);
}

/** The proof screen's one call: the statement, or an error whose code is the modal to show. */
export async function prepareHoldingStatement(req: HoldingStatementRequest, o: HoldingStatementOverrides = {}): Promise<AppAttestWitness> {
  requireHoldingPlatform(o.platform);
  const appAttest: AppAttestDeps = {...o.keyDeps, native: o.native ?? getAppAttestNative(), log: req.log};
  const label = getCircuitDisplayName(HOLDING_CIRCUIT);
  // The key first: a phone without App Attest is told so before any lookup.
  const key = await ensureAttestedKey(appAttest);
  requireProductionCredential(key.credential, label);
  // Read again, right now: the search for the mint transaction took seconds,
  // and the statement is about this moment.
  const attestedAt = Math.floor((o.now ?? (() => Date.now() / 1000))());
  const holding: TokenHolding = await (o.requireHolding ?? requireTokenHolding)(req.walletAddress, {log: req.log});
  if (holding.tokenId.toLowerCase() !== req.tokenId.toLowerCase()) {
    throw new TokenHoldingError('mint_transaction_unusable', 'The wallet now holds another token than the one whose issuing transaction was found.');
  }
  const statement = buildHoldingStatement({
    wallet: req.walletAddress,
    attestedAt,
    tokenId: holding.tokenId,
    requestDigest: holdingRequestDigest(req.scopeString, req.requestId, req.action),
    scope: oprfScopeBytesOf(req.scopeString),
  });
  const signed = await assertClientData(appAttest, statement);
  requireProductionCredential(signed.credential, label);
  req.log(`[AppAttest] ${label} holding statement signed with key ${signed.keyId} (counter ${signed.assertion.counter})`);
  return {clientData: statement, attestedAt, credential: signed.credential, assertion: signed.assertion};
}
