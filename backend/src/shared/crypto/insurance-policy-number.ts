import { insurancePolicyNumberAad } from './envelope-context';
import type { EnvelopeService } from './envelope.service';

/**
 * The insurance number at rest (`patient_insurance`, #410).
 *
 * `policy_number_enc` is the number under `EnvelopeService`, bound to its row
 * and patient. `policy_number_hash` is a keyed digest of the patient and the
 * exact number, so the database can still refuse the same policy twice for one
 * patient (the ciphertext differs every time). The patient is part of the
 * digest, so a number two patients share cannot be seen as shared.
 *
 * `policy_number` is the old plain column. It stays readable until an operator
 * has run `npm run insurance:encrypt` (PRODUCTION_SETUP.md §2.2). Whoever
 * writes a number stores `sealPolicyNumber` and never the plain column.
 */

/** `policy_number` was `varchar(60)`; the sealed number keeps the same limit. */
export const POLICY_NUMBER_MAX_LENGTH = 60;

const DIGEST_PURPOSE = 'medora:patient-insurance-policy-number-lookup:v1';

/** The row a number belongs to. Its id must be known before the number is sealed. */
export interface PolicyNumberOwner {
  readonly insuranceId: string;
  readonly patientId: string;
}

/** What a writer stores, always both columns together. */
export interface SealedPolicyNumber {
  readonly policyNumberEnc: Uint8Array<ArrayBuffer>;
  readonly policyNumberHash: string;
}

/** The stored number cannot be opened. Says which row, never what was in it. */
export class PolicyNumberUnreadableError extends Error {
  constructor(readonly insuranceId: string) {
    super(`The stored insurance number of row ${insuranceId} cannot be opened`);
    this.name = 'PolicyNumberUnreadableError';
  }
}

/** Digests under every configured key, the current one first. */
export function policyNumberDigests(
  envelope: EnvelopeService,
  patientId: string,
  policyNumber: string,
): readonly [string, ...string[]] {
  return envelope.lookupDigests(DIGEST_PURPOSE, `${patientId}\x1f${policyNumber}`);
}

export function sealPolicyNumber(
  envelope: EnvelopeService,
  owner: PolicyNumberOwner,
  policyNumber: string,
): SealedPolicyNumber {
  // Code points, as `varchar(60)` counts them.
  if (Array.from(policyNumber).length > POLICY_NUMBER_MAX_LENGTH) {
    throw new RangeError(
      `An insurance number has at most ${String(POLICY_NUMBER_MAX_LENGTH)} characters`,
    );
  }
  return {
    policyNumberEnc: envelope.encrypt(
      policyNumber,
      insurancePolicyNumberAad(owner.insuranceId, owner.patientId),
    ),
    policyNumberHash: policyNumberDigests(envelope, owner.patientId, policyNumber)[0],
  };
}

/**
 * The number of a row: the encrypted one, or the plain one of a row the
 * backfill has not reached. The plain column is used only when nothing is
 * encrypted. A ciphertext that does not open is an error, not a reason to look
 * elsewhere.
 */
export function openPolicyNumber(
  envelope: EnvelopeService,
  row: {
    readonly id: string;
    readonly patientId: string;
    readonly policyNumber: string | null;
    readonly policyNumberEnc: Uint8Array | null;
  },
): string {
  if (row.policyNumberEnc !== null) {
    try {
      return envelope.decrypt(row.policyNumberEnc, insurancePolicyNumberAad(row.id, row.patientId));
    } catch {
      throw new PolicyNumberUnreadableError(row.id);
    }
  }
  // Refused by `patient_insurance_policy_number_present`.
  if (row.policyNumber === null) throw new PolicyNumberUnreadableError(row.id);
  return row.policyNumber;
}
