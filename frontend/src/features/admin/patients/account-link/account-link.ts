/**
 * Staff-mediated patient account linking (ADR-048) — the port and the code's
 * shape, typed from the backend contract:
 *
 * - `POST   /patients/:patientId/account-link` — body
 *   `{ code, verification: { method: 'in_person_id_document', documentType } }`
 *   (`patient-account-link.schema.ts`); answers `{ patient: { id }, linkedAt }`.
 * - `DELETE /patients/:patientId/account-link` — answers
 *   `{ patient: { id }, unlinkedAt, sessionsRevoked }`; the account is signed
 *   out everywhere.
 *
 * Both need `patients.manageAccounts` at hospital scope. A record the
 * caller's hospital does not hold, or holds without a clinical relationship
 * with the patient (D4), is the same 404. Once the record is found, every
 * code that cannot link it is one 422 `link_code_invalid` (D3, #96) — unknown,
 * expired, used, a non-patient account, or an account or record already
 * linked, possibly at another hospital — so the desk never learns another
 * hospital's link state. The matched code is consumed. Unlinking a record
 * that is not linked is 409 `patient_account_not_linked`. Linking is rate
 * limited: 429 `rate_limited` with `Retry-After`, or 503
 * `rate_limit_unavailable` when the limiter cannot count.
 *
 * The patient payloads do not say whether a record is linked, so this
 * client cannot show the current link state — only what a link or unlink it
 * made just now answered.
 */

/** `ID_DOCUMENT_TYPES` in the backend schema — the document *type* only, never its number. */
export const ID_DOCUMENT_TYPES = [
  'national_id',
  'passport',
  'residence_permit',
  'driving_licence',
] as const;

export type IdDocumentType = (typeof ID_DOCUMENT_TYPES)[number];

/** The backend's `LINK_CODE_ALPHABET` (`services/link-code.ts`): no 0/O, 1/I/L. */
export const LINK_CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const LINK_CODE_LENGTH = 8;

const CODE_PATTERN = new RegExp(`^[${LINK_CODE_ALPHABET}]{${LINK_CODE_LENGTH}}$`);

/** What staff typed, without separators and upper-cased — `abcd-efgh` → `ABCDEFGH`. */
export function compactLinkCode(input: string): string {
  return input.replace(/[\s-]/g, '').toUpperCase();
}

/**
 * The field's display value: letters and digits only, at most eight, grouped
 * `ABCD-EFGH` as the app shows it. Typing or pasting with or without the
 * hyphen, spaces or lower case gives the same value.
 */
export function formatLinkCodeInput(input: string): string {
  const compact = input
    .replace(/[^A-Za-z0-9]/g, '')
    .toUpperCase()
    .slice(0, LINK_CODE_LENGTH);
  return compact.length > 4 ? `${compact.slice(0, 4)}-${compact.slice(4)}` : compact;
}

/** Whether the input can be a code at all — the server's `normalizeLinkCode` rule. */
export function isLinkCode(input: string): boolean {
  return CODE_PATTERN.test(compactLinkCode(input));
}

export interface AccountLinked {
  readonly patientId: string;
  readonly linkedAt: string;
}

export interface AccountUnlinked {
  readonly patientId: string;
  readonly unlinkedAt: string;
  readonly sessionsRevoked: number;
}

export interface AccountLinkInput {
  /** As typed; the adapter sends it compacted. */
  readonly code: string;
  readonly documentType: IdDocumentType;
}

export interface AccountLinkService {
  link(patientId: string, input: AccountLinkInput): Promise<AccountLinked>;
  unlink(patientId: string): Promise<AccountUnlinked>;
}
