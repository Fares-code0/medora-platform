/**
 * Error text for logs and metrics, and the classification written to
 * `job_dead_letters.error` (ADR-051, #137).
 *
 * The durable row holds **only** `classifyFailure`'s classification (class,
 * code, constraint identifiers) — never message text. The redactor below is
 * best-effort protection for the process log and the metrics `lastError`.
 *
 * ## Database errors are classified, never quoted (H2)
 *
 * A Prisma or PostgreSQL error message can carry the very row that failed
 * (`Invalid prisma.patient.create() invocation: { data: { firstName: … } }`,
 * `Key (national_id)=(…)`, `Failing row contains (…)`). A dead letter is kept
 * for days, has no RLS and is shown to administrators who hold no standing
 * PHI (ADR-047), so for those errors `describeFailure` keeps **only** the
 * class name, the code (Prisma `P2002`, SQLSTATE) and the constraint or
 * `meta.target` name — never message text. For every other error the log
 * text keeps the redacted message, with those row-quoting segments cut out;
 * the dead letter keeps no message at all.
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

import { API_KEY } from '../../common/logging/redaction';

export const DEAD_LETTER_ERROR_MAX_CHARS = 1000;

const FALLBACK = 'The job failed without a message.';

const SECRET_KEYWORD =
  '(?:password|passwd|pwd|passphrase|secret|token|api[_-]?key|credential|authorization|auth|session[_-]?id|otp)';
/**
 * A whole key token that contains a secret keyword, matched once. The
 * lookbehind pins the token's start; the first lookahead requires the
 * keyword within the token (bounded, so at most 64 steps per position); the
 * second captures the token greedily (a lookahead never backtracks into
 * itself) and the backreference consumes exactly that. The earlier form,
 * `[A-Za-z0-9_.-]*(?:keyword)[A-Za-z0-9_.-]*`, backtracked cubically on
 * `otp.otp.otp.…` (3.2 s at 4096 characters).
 */
const KEY_TOKEN = String.raw`(?<![A-Za-z0-9_.-])(?=[A-Za-z0-9_.-]{0,64}?${SECRET_KEYWORD})(?=([A-Za-z0-9_.-]{1,64}))\1`;
const VALUE = String.raw`(?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|\S+)`;
// An optional closing quote of the key (JSON), then the separator.
const SEP = String.raw`["']?\s*[=:]\s*`;

const RULES: ReadonlyArray<readonly [RegExp, string]> = [
  // Statements that quote a row: everything after them is data.
  [/\binvocation:[\s\S]*/gi, 'invocation: [redacted]'],
  [/\bFailing row contains[\s\S]*/gi, 'Failing row contains [redacted]'],
  [/\bDETAIL:[\s\S]*/g, 'DETAIL: [redacted]'],
  [
    /\bKey\s*\([^)]*\)\s*=\s*\([\s\S]*?\)(?=\s+(?:already|is not|conflicts|violates)|\s*$)/gi,
    'Key [redacted]',
  ],
  // userinfo of a URL, up to the last `@` of the token, quotes and `)` included.
  [/\b([a-z][a-z0-9+.-]*:\/\/)(?:[^@\s"]|"[^"]*")*@/gi, '$1[redacted]@'],
  [/\b[a-z][a-z0-9+.-]*:\/\/[^\s'"<>)]+/gi, '[redacted-url]'],
  // `Authorization: Token abc` — the scheme and the value go together.
  [
    new RegExp(String.raw`\b(authorization${SEP})(?:${VALUE}(?:\s+${VALUE})?)`, 'gi'),
    '$1[redacted]',
  ],
  [new RegExp(String.raw`\b((?:set-)?cookie${SEP})[^\r\n]*`, 'gi'), '$1[redacted]'],
  [/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, '[redacted-token]'],
  [/\bsk-[A-Za-z0-9_-]{16,}/g, '[redacted-token]'],
  // A platform API key (#411): the prefix is displayable, the rest is not.
  [API_KEY, '$1.[redacted]'],
  [/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted]'],
  [/\bBasic\s+[A-Za-z0-9+/]{2,}={0,2}/g, 'Basic [redacted]'],
  [/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*/g, '[redacted-token]'],
  [new RegExp(String.raw`${KEY_TOKEN}(${SEP})${VALUE}`, 'gi'), '$1$2[redacted]'],
  [new RegExp(String.raw`\b(pass)(${SEP})${VALUE}`, 'gi'), '$1$2[redacted]'],
  [/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g, '[redacted-email]'],
  [/\b(?:APT|PT)-[A-Za-z0-9][A-Za-z0-9-]*/gi, '[redacted-id]'],
  [/\b[A-Za-z0-9+/_]{32,}={0,2}/g, '[redacted-token]'],
];

/** Zero-width, soft-hyphen, BOM and bidi marks: invisible, and used to split a key. */
const INVISIBLE = /[\u00AD\u200B-\u200F\u202A-\u202E\u2060-\u2064\uFEFF]/g;

/**
 * The most of a message any rule ever sees. Several rules scan from every
 * position and are quadratic in the worst case; a 100 000-character
 * adversarial message must not stall the run loop, so the input is cut
 * **before** the first regex runs. The final cap is applied after redaction.
 */
const MAX_SCAN_CHARS = 4096;

export function sanitizeDeadLetterError(raw: string): string {
  // NFKC folds full-width `＝` / `：` and look-alike letters before matching.
  let text = raw
    .slice(0, MAX_SCAN_CHARS)
    .normalize('NFKC')
    .replaceAll(INVISIBLE, '')
    .slice(0, MAX_SCAN_CHARS);

  for (const [pattern, replacement] of RULES) {
    text = text.replaceAll(pattern, replacement);
  }

  text = text.replaceAll(/\s+/g, ' ').trim();

  if (text.length === 0) return FALLBACK;

  return text.length > DEAD_LETTER_ERROR_MAX_CHARS
    ? `${text.slice(0, DEAD_LETTER_ERROR_MAX_CHARS - 1)}…`
    : text;
}

/**
 * The text for logs and metrics for a thrown value (H2).
 *
 * A Prisma error (`PrismaClient*` class or a `P####` code) or a `pg` error
 * (five-character SQLSTATE beside `severity`/`routine`/`constraint`) is
 * reduced to class, code and constraint / `meta.target` names; its message is
 * never read. Anything else keeps its redacted message (log text only).
 */
function describeUnsafe(error: unknown): string {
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
    const name =
      typeof candidate.name === 'string' && /^[A-Za-z0-9_]{1,80}$/.test(candidate.name)
        ? candidate.name
        : 'Error';
    const code = typeof candidate.code === 'string' ? candidate.code : '';
    const prisma =
      /^PrismaClient/.test(name) ||
      /^P\d{4}$/.test(code) ||
      typeof candidate.clientVersion === 'string';
    const postgres =
      /^[0-9A-Z]{5}$/.test(code) &&
      (typeof candidate.severity === 'string' ||
        typeof candidate.routine === 'string' ||
        typeof candidate.constraint === 'string');

    if (prisma || postgres) return classifyFailure(error);
  }

  return sanitizeDeadLetterError(error instanceof Error ? error.message : String(error));
}

/**
 * The text for logs and `lastError`: the redacted message, or — for a
 * database error — only its class, code and constraint. Never throws.
 */
export function describeFailure(error: unknown): string {
  try {
    return describeUnsafe(error);
  } catch {
    return 'Error';
  }
}

const CLASS_NAME = /^[A-Z][A-Za-z0-9]{0,60}(?:Error|Exception)$/;
const CODE_SHAPES: readonly RegExp[] = [
  /^P\d{4}$/, // Prisma
  /^[0-9A-Z]{5}$/, // SQLSTATE
  /^E[A-Z0-9_]{2,30}$/, // Node / libuv
  /^[a-z][a-z0-9_]{1,60}$/, // this repository's own error codes
];
const DB_IDENTIFIER = /^[a-z_][a-z0-9_]{0,62}$/;
const MAX_TARGETS = 5;

function readString(read: () => unknown): string | null {
  try {
    const value = read();

    return typeof value === 'string' ? value : null;
  } catch {
    return null;
  }
}

function identifiersOf(value: unknown): string[] {
  const candidates = Array.isArray(value) ? value.slice(0, 50) : [value];

  return candidates.filter(
    (item): item is string => typeof item === 'string' && DB_IDENTIFIER.test(item),
  );
}

/**
 * What the **durable** dead-letter row keeps (ADR-051): a classification and
 * nothing a person typed. Built only from
 *
 * · the error class — `name`, else the constructor name — if it looks like
 *   `FooError` / `FooException`, otherwise `Error`;
 * · the `code`, if it has the shape of a Prisma, SQLSTATE, Node or this
 *   repository's own code;
 * · up to five lowercase database identifiers from `meta.target`,
 *   `meta.constraint` and `constraint`.
 *
 * Every field is read behind its own guard, so a throwing getter, a Proxy, a
 * null-prototype object or a non-Error throwable yields a shorter result,
 * never an exception. Free text — `message`, `detail`, `cause` — is not read.
 * Example: `PrismaClientKnownRequestError P2002 (patients_national_id_key)`.
 */
export function classifyFailure(error: unknown): string {
  try {
    if (typeof error !== 'object' || error === null) return 'Error';

    const target = error as Record<string, unknown>;
    const name = [
      readString(() => target['name']),
      readString(() => (target['constructor'] as { name?: unknown } | undefined)?.name),
    ].find((candidate): candidate is string => candidate !== null && CLASS_NAME.test(candidate));
    const code = readString(() => target['code']);
    const meta = ((): Record<string, unknown> | null => {
      try {
        const value = target['meta'];

        return typeof value === 'object' && value !== null
          ? (value as Record<string, unknown>)
          : null;
      } catch {
        return null;
      }
    })();
    const identifiers = new Set<string>();

    for (const read of [
      () => meta?.['target'],
      () => meta?.['constraint'],
      () => target['constraint'],
    ]) {
      try {
        for (const id of identifiersOf(read())) identifiers.add(id);
      } catch {
        // Skip an unreadable field.
      }
    }

    return [
      name ?? 'Error',
      code !== null && CODE_SHAPES.some((shape) => shape.test(code)) ? code : null,
      identifiers.size > 0 ? `(${[...identifiers].slice(0, MAX_TARGETS).join(',')})` : null,
    ]
      .filter((part): part is string => part !== null)
      .join(' ');
  } catch {
    return 'Error';
  }
}
