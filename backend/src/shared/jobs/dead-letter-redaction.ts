/**
 * What may be written to `job_dead_letters.error` (ADR-051, #137).
 *
 * A dead letter now outlives the process and is read by every replica, so
 * the message is sanitized **before** it is persisted — not on the way out
 * of the screen. The runner's `messageOf` already collapses whitespace and
 * caps the text at 300 characters; this is the persistence boundary's own
 * rule and does not rely on the caller having done that.
 *
 * ## Database errors are classified, never quoted (H2)
 *
 * A Prisma or PostgreSQL error message can carry the very row that failed
 * (`Invalid prisma.patient.create() invocation: { data: { firstName: … } }`,
 * `Key (national_id)=(…)`, `Failing row contains (…)`). A dead letter is kept
 * for days, has no RLS and is shown to administrators who hold no standing
 * PHI (ADR-047), so for those errors `describeFailure` keeps **only** the
 * class name, the code (Prisma `P2002`, SQLSTATE) and the constraint or
 * `meta.target` name — never message text. For every other error the message
 * is kept, with those row-quoting segments cut out as a second line of defence.
 *
 * ## Removed from a message, in this order (a URL is stripped before the pieces inside it can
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

const SECRET_NAME =
  '[A-Za-z0-9_.-]*(?:password|passwd|pwd|secret|token|api[_-]?key|credential|authorization|auth)[A-Za-z0-9_.-]*';
const VALUE = String.raw`(?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|\S+)`;
// An optional closing quote of the key (JSON), then the separator.
const SEP = String.raw`["']?\s*[=:]\s*`;

const RULES: ReadonlyArray<readonly [RegExp, string]> = [
  // Statements that quote a row: everything after them is data.
  [/\binvocation:[\s\S]*/gi, 'invocation: [redacted]'],
  [/\bFailing row contains[\s\S]*/gi, 'Failing row contains [redacted]'],
  [/\bDETAIL:[\s\S]*/g, 'DETAIL: [redacted]'],
  [/\bKey\s*\([^)]*\)\s*=\s*\([\s\S]*?\)(?=\s+(?:already|is not|conflicts|violates)|\s*$)/gi, 'Key [redacted]'],
  // userinfo of a URL, up to the last `@` of the token, quotes and `)` included.
  [/\b([a-z][a-z0-9+.-]*:\/\/)(?:[^@\s]|"[^"]*")*@/gi, '$1[redacted]@'],
  [/\b[a-z][a-z0-9+.-]*:\/\/[^\s'"<>)]+/gi, '[redacted-url]'],
  // `Authorization: Token abc` — the scheme and the value go together.
  [new RegExp(String.raw`\b(authorization${SEP})(?:${VALUE}(?:\s+${VALUE})?)`, 'gi'), '$1[redacted]'],
  [/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted]'],
  [/\bBasic\s+[A-Za-z0-9+/=]{8,}/g, 'Basic [redacted]'],
  [/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*/g, '[redacted-token]'],
  [new RegExp(String.raw`\b(${SECRET_NAME})(${SEP})${VALUE}`, 'gi'), '$1$2[redacted]'],
  [new RegExp(String.raw`\b(pass)(${SEP})${VALUE}`, 'gi'), '$1$2[redacted]'],
  [/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g, '[redacted-email]'],
  [/\b(?:APT|PT)-[A-Za-z0-9][A-Za-z0-9-]*/gi, '[redacted-id]'],
  [/\b[A-Za-z0-9+/_]{32,}={0,2}/g, '[redacted-token]'],
];

/** Zero-width, soft-hyphen, BOM and bidi marks: invisible, and used to split a key. */
const INVISIBLE = /[\u00AD\u200B-\u200F\u202A-\u202E\u2060-\u2064\uFEFF]/g;

export function sanitizeDeadLetterError(raw: string): string {
  // NFKC folds full-width `＝` / `：` and look-alike letters before matching.
  let text = raw.normalize('NFKC').replaceAll(INVISIBLE, '');

  for (const [pattern, replacement] of RULES) {
    text = text.replaceAll(pattern, replacement);
  }

  text = text.replaceAll(/\s+/g, ' ').trim();

  if (text.length === 0) return FALLBACK;

  return text.length > DEAD_LETTER_ERROR_MAX_CHARS
    ? `${text.slice(0, DEAD_LETTER_ERROR_MAX_CHARS - 1)}…`
    : text;
}

const IDENTIFIER = /^[A-Za-z0-9_.,() -]{1,100}$/;

function identifier(value: unknown): string | null {
  if (typeof value === 'string') return IDENTIFIER.test(value) ? value : null;
  if (Array.isArray(value)) {
    const parts = value.filter((part): part is string => typeof part === 'string' && IDENTIFIER.test(part));

    return parts.length > 0 ? parts.join(',') : null;
  }

  return null;
}

/**
 * The text a dead letter may keep for a thrown value (H2).
 *
 * A Prisma error (`PrismaClient*` class or a `P####` code) or a `pg` error
 * (five-character SQLSTATE beside `severity`/`routine`/`constraint`) is
 * reduced to class, code and constraint / `meta.target` names; its message is
 * never read. Anything else keeps its sanitized message.
 */
export function describeFailure(error: unknown): string {
  if (typeof error === 'object' && error !== null) {
    const candidate = error as {
      name?: unknown;
      code?: unknown;
      meta?: { target?: unknown; constraint?: unknown } | null;
      constraint?: unknown;
      severity?: unknown;
      routine?: unknown;
      clientVersion?: unknown;
    };
    const name = typeof candidate.name === 'string' && /^[A-Za-z0-9_]{1,80}$/.test(candidate.name) ? candidate.name : 'Error';
    const code = typeof candidate.code === 'string' ? candidate.code : '';
    const prisma =
      /^PrismaClient/.test(name) || /^P\d{4}$/.test(code) || typeof candidate.clientVersion === 'string';
    const postgres =
      /^[0-9A-Z]{5}$/.test(code) &&
      (typeof candidate.severity === 'string' ||
        typeof candidate.routine === 'string' ||
        typeof candidate.constraint === 'string');

    if (prisma || postgres) {
      const where = identifier(candidate.meta?.target) ?? identifier(candidate.meta?.constraint) ?? identifier(candidate.constraint);

      return [
        name,
        /^[A-Za-z0-9]{1,10}$/.test(code) ? code : null,
        where === null ? null : `(${where})`,
        '— database error text withheld',
      ]
        .filter((part) => part !== null)
        .join(' ');
    }
  }

  return sanitizeDeadLetterError(error instanceof Error ? error.message : String(error));
}
