/**
 * PHI- and secret-safe log redaction (RM M1.3, MG §11.6, DB §10).
 *
 * Two layers, because redaction alone is not a sufficient control:
 *
 *  1. **Request and response bodies are never serialised into logs.**
 *     A clinical payload is PHI by definition, and an allow-list of
 *     fields would leak the moment a new field lands. The serialisers in
 *     `logger.config.ts` emit method, route, status and timing only.
 *  2. **These paths are redacted** wherever an object does reach the
 *     logger — an error object carrying `err.config.headers`, a stray
 *     `logger.info({ user })`, a driver error echoing a bound parameter.
 *
 * MG §11.6 is binding: no PHI in URLs, logs, or error messages. The
 * classification below follows DB §10.
 */

/** Credentials and secrets — DB §10 "Credentials/secrets". */
const SECRET_PATHS = [
  'password',
  'newPassword',
  'currentPassword',
  'confirmPassword',
  'passwordHash',
  'password_hash',
  'token',
  'accessToken',
  'refreshToken',
  'otpToken',
  'code',
  'secret',
  'totpSecret',
  'recoveryCodes',
  // Owner decisions R1 and Q7 / R4: a code being redeemed, and the token
  // carrying a not-yet-confirmed second factor.
  'recoveryCode',
  'enrolmentToken',
  'apiKey',
  'key',
  'authorization',
  'cookie',
];

/** Direct patient identifiers — DB §10 "PII". */
const IDENTIFIER_PATHS = [
  'mrn',
  'ssn',
  'nationalId',
  'dateOfBirth',
  'dob',
  'phone',
  'email',
  'address',
  'fullName',
  'firstName',
  'lastName',
  'name',
  'photoUrl',
  'policyNumber',
];

/** Clinical content — DB §10 "PHI (HIPAA-sensitive)". */
const CLINICAL_PATHS = [
  'diagnosis',
  'diagnoses',
  'allergies',
  'allergy',
  'medications',
  'medication',
  'chiefComplaint',
  'historyOfPresentIllness',
  'physicalExamination',
  'treatmentPlan',
  'notes',
  'note',
  'body',
  'interpretation',
  'results',
  'vitals',
  'clinicalIndication',
  'reason',
];

const SENSITIVE_KEYS = [...SECRET_PATHS, ...IDENTIFIER_PATHS, ...CLINICAL_PATHS];

/**
 * pino `redact.paths`. Each key is covered at the log-object root, one
 * level down, and under the common `req`/`err`/`user`/`data` containers.
 * pino matches literal paths and single-level `*` wildcards, so the
 * containers are enumerated rather than globbed.
 */
export const REDACTION_PATHS: readonly string[] = [
  'req.headers.authorization',
  'req.headers.cookie',
  'req.headers["set-cookie"]',
  'res.headers["set-cookie"]',
  ...SENSITIVE_KEYS.flatMap((key) => [
    key,
    `*.${key}`,
    `req.body.${key}`,
    `req.query.${key}`,
    `err.${key}`,
    `user.${key}`,
    `data.${key}`,
  ]),
];

export const REDACTION_CENSOR = '[redacted]';

/** Exported for the redaction test — the assertion should name real keys. */
export const REDACTED_KEYS: readonly string[] = SENSITIVE_KEYS;

/**
 * The public patient handle as it can appear in a URL: `PT-` (any case, or
 * its percent-encoded `PT%2D` — Express decodes route params, so that form
 * reaches the same chart), then the handle's own characters.
 *
 * The generator issues `PT-<sequence>` (`patient.service.ts`), but the
 * database only checks the prefix (`patients_public_id_prefix`), so the body
 * is any run of letters, digits, `_` and `-` rather than digits alone — test
 * and imported records use `PT-T…` and similar.
 *
 * The lookbehind is the load-bearing part: `APT-…` (appointment handles)
 * contains `PT-` as a substring and must not be touched, so `PT` only
 * matches where it does not continue a word. A hyphen before it is allowed
 * on purpose (`MR-PT-…` is masked): over-masking a log line costs nothing,
 * under-masking leaks.
 */
const PATIENT_ID = /(?<![A-Za-z0-9_])(pt)(-|%2d)([A-Za-z0-9_-]+)/gi;

/** What replaces the hidden part of a handle — ADR-061 §3 item 11. */
export const PATIENT_ID_MASK = '****';

/**
 * Masks every public patient handle in `text` (ADR-061 §3 item 11, owner,
 * 2026-12-10: "Mask identifiers in logs (example: PT-****45)").
 *
 * `PT-7K2M9Q45` → `PT-****45`: the prefix and the last two characters stay,
 * so a support engineer can still tell two requests about different charts
 * apart, and nothing else does. A handle of three characters or fewer after
 * the prefix is masked whole (`PT-12` → `PT-****`): keeping two of them
 * would keep most of it. The prefix is written as `PT-` whatever case or
 * encoding the client sent.
 */
export function maskPatientIds(text: string): string {
  return text.replace(PATIENT_ID, (_match, _pt: string, _dash: string, body: string) => {
    const kept = body.length >= 4 ? body.slice(-2) : '';
    return `PT-${PATIENT_ID_MASK}${kept}`;
  });
}

/**
 * A request URL as it may be logged: the path, never the query string, and
 * no public patient handle in the clear.
 *
 * MG §11.6 forbids PHI in URLs, but a client that puts a patient's name in
 * `?q=` must not turn that into a permanent record in the log store. The
 * access log and the exception filter both log a URL, so the rule lives here
 * once rather than in each — the filter used to log `request.url` whole.
 *
 * Patient handles are masked on **every** route, not only clinical ones
 * (#55, ADR-061 §3 item 11). The logger sees a raw URL before routing has
 * decided anything, so it cannot reliably tell a clinical route from any
 * other — and a `PT-…` handle in an admin, AI or notification path names a
 * patient just as well. Masking everywhere is the reading that cannot leak.
 */
export function loggableUrl(url: string | undefined): string | undefined {
  const path = url?.split('?')[0];
  return path === undefined ? undefined : maskPatientIds(decodedForLog(path));
}

/**
 * The path as the router will see it, so an encoded handle cannot slip past
 * the mask: Express decodes route params, which makes `PT-%37K2M9Q45`,
 * `%50T-7K2M9Q45` and `…%2CPT-7K2M9Q45` reach the same chart as the plain
 * form, but the pattern above only reads plain characters. A malformed
 * escape (`%E0%A4%A`) cannot be decoded, so the path is masked as it came:
 * still safe for every plain or `PT%2D` handle, and never a throw on the
 * logging path. The decoded text is only logged, never routed.
 */
function decodedForLog(path: string): string {
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}
