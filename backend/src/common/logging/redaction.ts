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

import { routeOf, type RoutedRequest, UNMATCHED_ROUTE } from '../http/matched-route';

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
  // #411: the digest of a platform API key.
  'keyHash',
  'key_hash',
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
  'policy_number',
  // The insurance number at rest: ciphertext and lookup digest (#410).
  'policyNumberEnc',
  'policy_number_enc',
  'policyNumberHash',
  'policy_number_hash',
  // #55: patient-identifying DTO fields that had no entry. Bodies are never
  // serialised (layer 1 above); these cover an object that strays in anyway.
  'patientName',
  'emergencyContacts',
  'relationship',
  'insurance',
  'ipAddress',
  'pushToken',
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
  // #55: clinical DTO fields that had no entry. `message`, `content` and
  // `title` are deliberately absent: `*.message` would censor `err.message`,
  // the collision `error-description.ts` describes for `name` and `code`.
  'chronicConditions',
  'medicalNotes',
  'allergen',
  'reaction',
  'condition',
  'dosage',
  'prompt',
  'completion',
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
  'req.headers["x-api-key"]',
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
 * A whole platform API key (`mdra_live_<6 hex>.<secret>`, `api-key.service.ts`).
 * Group 1 is its prefix. The dot may be percent-encoded, also more than once.
 * Every part before the secret is bounded, so the run time stays linear.
 */
export const API_KEY = /(mdra_live_[0-9a-f]{1,6})(?:\.|%(?:25){0,2}2e)[A-Za-z0-9_-]+/gi;

/**
 * Removes the secret of every platform API key in `text` (#411). The prefix
 * stays: it is shown in the key list, and says which key to revoke.
 */
export function maskApiKeys(text: string): string {
  return text.replace(API_KEY, `$1.${REDACTION_CENSOR}`);
}

/**
 * The identifiers that may stand in a logged path, each matching a whole
 * path parameter: a uuid, a record handle as the sequences issue it, a
 * patient handle and a platform API key. The last two are masked.
 */
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const RECORD_HANDLE = /^(?:APT|MR|LAB|RX)-[1-9][0-9]{0,18}$/i;
const WHOLE_PATIENT_ID = new RegExp(`^${PATIENT_ID.source}$`, 'i');
const WHOLE_API_KEY = new RegExp(`^${API_KEY.source}$`, 'i');

/** The path parameter as it may be logged, or `undefined` when it is not an identifier. */
function loggableIdentifier(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  if (UUID.test(value) || RECORD_HANDLE.test(value)) return value;
  if (WHOLE_PATIENT_ID.test(value)) return maskPatientIds(value);
  if (WHOLE_API_KEY.test(value)) return maskApiKeys(value);
  return undefined;
}

/** Stands for a request that was answered before a route was looked for. */
const BEFORE_ROUTING = '<before routing>';

/**
 * What a log line says about where a request went: the route that answered
 * it, with the identifiers of our own making filled in.
 *
 * MG §11.6 forbids PHI in URLs, but a client can put anything in a path: a
 * name, an email address, a record number. None of it may become a permanent
 * record in the log store, so the line is built from the matched route and
 * not from the path that was sent. A parameter that is not one of the
 * identifiers above stays as the pattern names it
 * (`/api/v1/patients/:patientId`). The query string is never part of it.
 *
 * Without a route the status says why: a 404 is a path no route serves,
 * `<unmatched>` as in the metrics, and any other answer was given before the
 * routes were asked (`<before routing>`: a middleware, a client that left).
 *
 * Patient handles are masked on **every** route, not only clinical ones
 * (#55, ADR-061 §3 item 11): a `PT-…` handle in an admin, AI or notification
 * path names a patient just as well.
 *
 * The access log and the exception filter both write it, as `path`.
 */
export function loggablePath(request: RoutedRequest, status: number): string {
  const route = routeOf(request);
  if (route === UNMATCHED_ROUTE) return status === 404 ? UNMATCHED_ROUTE : BEFORE_ROUTING;
  return route.replace(
    /:([A-Za-z0-9_]+)/g,
    (pattern: string, name: string) => loggableIdentifier(request.params?.[name]) ?? pattern,
  );
}

/**
 * An email address, for free text. The TLD must be letters, so a versioned
 * path in a stack (`.pnpm/pino@9.1.0/…`) is not mistaken for one.
 */
const EMAIL_ADDRESS = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;

/** A cheap pre-check: every handle `PATIENT_ID` and every key `API_KEY` matches contains one of these. */
const MAY_HOLD_HANDLE = /pt|mdra_/i;

/** What replaces an email address in free text. */
export const EMAIL_MASK = '[email]';

/**
 * Free text as it may be logged: an error message, a stack, a message
 * string a call site built (#55, ADR-061 §3 item 11).
 *
 * Key-based redaction (`REDACTION_PATHS`) cannot reach a value inside a
 * sentence — `Key (public_id)=(PT-1002) already exists`, `550 <a@b.example>
 * rejected` — so free text gets its own pass: every email address is
 * replaced whole, then every public patient handle is masked as
 * `maskPatientIds` does. The secret of a platform API key is removed before
 * both. Emails go first so a handle-shaped local part
 * (`pt-1@…`) cannot leave the domain behind.
 *
 * Phone numbers, names and record handles (`MR-…`, `LAB-…`, `RX-…`) are NOT
 * masked here: a digit pattern loose enough to catch a phone also eats
 * durations, ports and line numbers, and a name has no shape. Those are
 * open questions for the security review
 * (`backend/docs/PHI_LOG_REDACTION_REVIEW.md`).
 */
export function maskLoggedText(text: string): string {
  // Fast path, run on every string of every log line: an address needs an
  // `@`, a handle a `pt` in some case, a key its `mdra_`. Text with none of
  // them is returned as the same string, with no regex replacement run.
  if (!text.includes('@') && !MAY_HOLD_HANDLE.test(text)) return text;
  return maskPatientIds(maskApiKeys(text).replace(EMAIL_ADDRESS, EMAIL_MASK));
}

/**
 * The same pass over a log call's arguments, as pino's `logMethod` hook
 * applies it (`logger.config.ts`): every string argument, and every string
 * value of the merge object and of the plain objects and arrays directly
 * inside it. Nothing deeper, and nothing that is not a plain object or an
 * array — an `Error`, a request or a response keeps its own serialiser.
 * The caller's objects are copied, never mutated. Never throws: a logging
 * path that throws loses the line it was writing.
 */
export function maskLogArguments(args: readonly unknown[]): readonly unknown[] {
  try {
    // Copy-on-write: when nothing needed masking — the common case — the
    // caller's own argument list is returned, and nothing is allocated.
    let out: unknown[] | undefined;
    args.forEach((arg, index) => {
      const masked = maskValue(arg, 1);
      if (masked !== arg) (out ??= [...args])[index] = masked;
    });
    return out ?? args;
  } catch {
    return args;
  }
}

/** The value masked, or the very same value when nothing in it changed. */
function maskValue(value: unknown, depth: number): unknown {
  if (typeof value === 'string') return maskLoggedText(value);
  if (depth < 0) return value;

  if (Array.isArray(value)) {
    let copy: unknown[] | undefined;
    value.forEach((entry: unknown, index) => {
      const masked = maskValue(entry, depth - 1);
      if (masked !== entry) (copy ??= [...(value as unknown[])])[index] = masked;
    });
    return copy ?? value;
  }
  if (!isPlainObject(value)) return value;

  let copy: Record<string, unknown> | undefined;
  for (const [key, entry] of Object.entries(value)) {
    const masked = maskValue(entry, depth - 1);
    if (masked !== entry) (copy ??= { ...value })[key] = masked;
  }
  return copy ?? value;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null) return false;
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}
