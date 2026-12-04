/**
 * What may be written to `job_dead_letters.error` (ADR-051, #137).
 *
 * A dead letter now outlives the process and is read by every replica, so
 * the message is sanitized **before** it is persisted — not on the way out
 * of the screen. The runner's `messageOf` already collapses whitespace and
 * caps the text at 300 characters; this is the persistence boundary's own
 * rule and does not rely on the caller having done that.
 *
 * Removed, in this order (a URL is stripped before the pieces inside it can
 * be matched on their own):
 *
 * · connection strings and URLs — `postgresql://user:pw@host/db`,
 *   `redis://…`, `https://…?token=…`;
 * · bearer / basic authorization values and JWTs;
 * · `name=value` / `name: value` pairs whose name says secret, password,
 *   token, api key, credential or authorization;
 * · e-mail addresses;
 * · patient and appointment public ids (`PT-1004`, `APT-20260101-0001`);
 * · any unbroken 32+ character token (hex digests, base64 keys). A UUID is
 *   deliberately left alone: its hyphen groups are shorter than that, and a
 *   correlation or row id is what an operator needs.
 *
 * Then the text is whitespace-normalised and cut to
 * `DEAD_LETTER_ERROR_MAX_CHARS`. Redaction runs first so a cut can never
 * leave the head of a secret behind; the replacement markers are short and
 * fixed, so they never reveal how long the removed value was.
 *
 * Pure and synchronous, so it can be unit-tested exhaustively.
 */

export const DEAD_LETTER_ERROR_MAX_CHARS = 1000;

const FALLBACK = 'The job failed without a message.';

const RULES: ReadonlyArray<readonly [RegExp, string]> = [
  [/\b[a-z][a-z0-9+.-]*:\/\/[^\s'"<>)]+/gi, '[redacted-url]'],
  [/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted]'],
  [/\bBasic\s+[A-Za-z0-9+/=]{8,}/g, 'Basic [redacted]'],
  [/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*/g, '[redacted-token]'],
  [
    /\b([A-Za-z0-9_.-]*(?:password|passwd|pwd|secret|token|api[_-]?key|credential|authorization|auth)[A-Za-z0-9_.-]*)(\s*[=:]\s*)(?:"[^"]*"|'[^']*'|\S+)/gi,
    '$1$2[redacted]',
  ],
  [/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g, '[redacted-email]'],
  [/\b(?:APT|PT)-[A-Za-z0-9][A-Za-z0-9-]*/gi, '[redacted-id]'],
  [/\b[A-Za-z0-9+/_]{32,}={0,2}/g, '[redacted-token]'],
];

export function sanitizeDeadLetterError(raw: string): string {
  let text = raw;

  for (const [pattern, replacement] of RULES) {
    text = text.replaceAll(pattern, replacement);
  }

  text = text.replaceAll(/\s+/g, ' ').trim();

  if (text.length === 0) return FALLBACK;

  return text.length > DEAD_LETTER_ERROR_MAX_CHARS
    ? `${text.slice(0, DEAD_LETTER_ERROR_MAX_CHARS - 1)}…`
    : text;
}
