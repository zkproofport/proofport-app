/**
 * The circuit inputs that say who signed a device statement, from
 * `statement_sig` (iPhone: `signer_kind`) up to the OPRF inputs, in the order
 * every circuit built on circuits `statement-signer` declares them:
 *
 *   app_attest       signer_kind, statement_sig 64, credential_tbs,
 *                    credential_tbs_len, credential_sig 96, att_auth_data,
 *                    att_auth_data_len, att_client_data_hash 32,
 *                    assertion_auth_data, assertion_auth_data_len
 *   android,         the key attestation chain, and the Play Integrity verdict
 *   android_factory  on a factory-provisioned phone (flattenAnyAndroidSigner)
 */
import type {AppAttestWitness} from '../appAttest/revocationStatement';
import {appSignerInputs} from '../appAttest/appSignerInputs';
import {
  flattenAnyAndroidSigner,
  isAndroidFactorySignerInputs,
  isAndroidSignerInputs,
  isAndroidStatementWitness,
  type AndroidStatementWitness,
} from '../androidAttest/androidSignerInputs';
import type {StatementSignerVariant} from '../config/signerPlatform';
import {bytesToNoirInput} from './circuitHelpers';

/** A signed device statement, from either platform. */
export type StatementWitness = AppAttestWitness | AndroidStatementWitness;

const hexOfBytes = (b: Uint8Array | number[]): string[] => bytesToNoirInput(Array.from(b));

/** `pinnedCaKeyHash`: SHA256(X || Y) of the App Attest intermediate; the iPhone package requires it. */
export function statementSignerInputs(variant: StatementSignerVariant, witness: StatementWitness, pinnedCaKeyHash: string | undefined): string[] {
  const SIGNER: Readonly<Record<StatementSignerVariant, () => string[]>> = {
    app_attest: () => {
      if (isAndroidStatementWitness(witness)) throw new Error('An Android statement cannot prove the iPhone circuit');
      if (!pinnedCaKeyHash) throw new Error('The iPhone package needs the pinned App Attest intermediate hash');
      const w = witness as AppAttestWitness;
      const s = appSignerInputs(w.credential, w.assertion, pinnedCaKeyHash);
      return [
        String(s.signer_kind),
        ...hexOfBytes(s.statement_sig),
        ...hexOfBytes(s.credential_tbs),
        String(s.credential_tbs_len),
        ...hexOfBytes(s.credential_sig),
        ...hexOfBytes(s.att_auth_data),
        String(s.att_auth_data_len),
        ...hexOfBytes(s.att_client_data_hash),
        ...hexOfBytes(s.assertion_auth_data),
        String(s.assertion_auth_data_len),
      ];
    },
    android: () => androidPart('android', witness),
    android_factory: () => androidPart('android_factory', witness),
  };
  if (!Object.prototype.hasOwnProperty.call(SIGNER, variant)) {
    throw new Error(`No signer inputs for variant '${variant}'. Known: ${Object.keys(SIGNER).join(', ')}.`);
  }
  return SIGNER[variant]();
}

function androidPart(variant: 'android' | 'android_factory', witness: StatementWitness): string[] {
  if (!isAndroidStatementWitness(witness) || witness.variant !== variant) {
    throw new Error(`Only a ${variant} Android statement proves the ${variant} circuit`);
  }
  const signer = witness.signer;
  const matches = variant === 'android' ? isAndroidSignerInputs(signer) : isAndroidFactorySignerInputs(signer);
  if (!matches || signer.variant !== variant) throw new Error(`The Android statement's signer inputs are not ${variant}'s`);
  return flattenAnyAndroidSigner(signer, b => bytesToNoirInput([b])[0], n => String(n), v => v.toString());
}
