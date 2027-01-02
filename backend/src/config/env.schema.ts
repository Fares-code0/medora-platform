import { z } from 'zod';

import { normalizeAppVersion } from './app-version';
import { DATABASE_SSL_MODES, urlTlsParams } from './database-tls';
import { isDecisionReference } from './decision-reference';
import { nodeTlsVerificationProblem, redisUrlTlsProblem, s3EndpointTlsProblem } from './service-tls';
import { parseTrustProxy } from './trust-proxy';

/**
 * The environment contract (RM M3.1).
 *
 * Every variable the application reads is declared here, and nothing
 * reads `process.env` outside this folder. A configuration mistake then
 * has exactly one failure mode — the process refuses to start and says
 * which variable is wrong — instead of surfacing hours later as an
 * `undefined` in a connection string.
 *
 * Two rules shape the schema:
 *
 *  1. **A default is only supplied when the value is genuinely safe
 *     everywhere.** Ports and TTLs have defaults; secrets and
 *     connection strings do not. A `DATABASE_URL` that silently defaults
 *     to localhost is how a staging box ends up talking to nothing.
 *  2. **Production tightens, never loosens** — see `productionRules`.
 */

export const APP_ENVS = ['development', 'test', 'staging', 'production'] as const;
export type AppEnv = (typeof APP_ENVS)[number];

const LOG_LEVELS = ['fatal', 'error', 'warn', 'info', 'debug', 'trace'] as const;

/**
 * Env values are always strings. `z.coerce.boolean()` is unusable here —
 * it treats the string `'false'` as true, which is the opposite of what
 * anyone writing `S3_FORCE_PATH_STYLE=false` means.
 */
const booleanish = z
  .enum(['true', 'false', '1', '0'])
  .transform((value) => value === 'true' || value === '1');

const port = z.coerce.number().int().min(1).max(65_535);
const positiveInt = z.coerce.number().int().positive();

/**
 * A bare hostname or IP, for a variable whose port lives in another one.
 * A URL or a `host:port` is refused at boot: the clients reading these
 * look the whole value up as a hostname and fail with `ENOTFOUND`, which
 * the mail and scanner ports both absorb by design — so the mistake would
 * otherwise surface only as a log line. IPv6 literals (`::1`) have more
 * than one colon and still pass.
 */
function bareHost(portVariable: string, example: string) {
  return z
    .string()
    .min(1)
    .refine((value) => !/^[a-z][a-z0-9+.-]*:\/\//i.test(value), {
      message: `must be a hostname, not a URL — e.g. ${example}`,
    })
    .refine((value) => !/^[^:]+:\d+$/.test(value), {
      message: `must not include a port — put the port in ${portVariable}`,
    });
}

/** A JWT signing key short enough to brute force is not a secret. */
const MIN_SECRET_LENGTH = 32;

/** AES-256-GCM — the envelope cipher of `DATA_ENCRYPTION_KEY`. */
const AES_KEY_BYTES = 32;

/**
 * Byte length of a base64 string, or `-1` when it is not base64 at all.
 *
 * `Buffer.from(value, 'base64')` never throws — it skips characters it
 * does not recognise — so a 44-character passphrase would decode to
 * *some* buffer and could pass a naive length check. Re-encoding and
 * comparing is what makes the check mean "this is base64 for 32 bytes"
 * rather than "this is 44-ish characters".
 */
function decodedByteLength(value: string): number {
  const decoded = Buffer.from(value, 'base64');
  return decoded.toString('base64') === value ? decoded.byteLength : -1;
}

/**
 * MG §11.1-1 fixes the access token at **≤15 minutes**. It is a ceiling,
 * not a default, so the schema rejects a longer one rather than quietly
 * accepting it — a 24-hour access token would make the whole refresh
 * design pointless and nothing else in the system would notice.
 */
const MAX_ACCESS_TTL_SECONDS = 900;

export const envSchema = z.object({
  // ── Runtime ──────────────────────────────────────────────────────────
  APP_ENV: z.enum(APP_ENVS).default('development'),
  PORT: port.default(3000),
  /**
   * Left without a default on purpose: the sensible level depends on
   * `APP_ENV` (debug locally, info elsewhere), and that decision lives
   * with the logger. The schema's job here is to reject `LOG_LEVEL=loud`,
   * not to choose.
   */
  LOG_LEVEL: z.enum(LOG_LEVELS).optional(),

  /**
   * Comma-separated exact origins. A wildcard is invalid with
   * credentialed CORS, which the httpOnly refresh cookie requires
   * (ADR-011), so this is never `*`.
   */
  CORS_ORIGINS: z.string().min(1),

  // ── Datastores (M4, M31) ─────────────────────────────────────────────
  DATABASE_URL: z.string().url(),
  /** `rediss://` in production and staging (#341, `service-tls.ts`). */
  REDIS_URL: z.string().url(),
  /**
   * OPS-03 — connection pool and session bounds for the `pg` pool behind
   * Prisma. All optional with safe defaults (no new required variable).
   * With the shadow on, `DATABASE_POOL_MAX` must exceed
   * `HOSPITAL_SCOPE_SHADOW_MAX_IN_FLIGHT` (`crossRules`), so the shadow cannot
   * hold the whole pool. The default of 10 is not a production value: the
   * budget is ADR-057's formula, its inputs the owner's (#57). The two server timeouts are
   * pool-wide session defaults sent as startup parameters; `0` disables one.
   * A transaction-local `set_config('statement_timeout', …, true)` (shadow
   * queries) overrides the session value for that transaction only.
   */
  DATABASE_POOL_MAX: z.coerce.number().int().min(1).max(200).default(10),
  DATABASE_CONNECTION_TIMEOUT_MS: z.coerce.number().int().min(100).max(120_000).default(5_000),
  DATABASE_IDLE_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(3_600_000).default(30_000),
  // Opt-in (0 = off by default): a pool-wide ceiling would also cut long
  // legitimate statements (exports, retention sweeps) that no test bounds
  // yet. Set it per deployment once those are measured.
  DATABASE_STATEMENT_TIMEOUT_MS: z.coerce.number().int().min(0).max(3_600_000).default(0),
  DATABASE_IDLE_IN_TRANSACTION_TIMEOUT_MS: z.coerce.number().int().min(0).max(3_600_000).default(60_000),
  /**
   * ADR-057 — further pool knobs, all defaulting to today's behaviour.
   * `DATABASE_POOL_MAX_LIFETIME_SECONDS=0` never recycles a connection (the
   * pg-pool default); `DATABASE_KEEPALIVE` off sends no TCP keepalive.
   * `DATABASE_APPLICATION_NAME` labels this process's sessions in
   * `pg_stat_activity` (CLIs set their own kind before the env is read).
   */
  DATABASE_POOL_MAX_LIFETIME_SECONDS: z.coerce.number().int().min(0).max(86_400).default(0),
  DATABASE_KEEPALIVE: booleanish.default(false),
  DATABASE_KEEPALIVE_INITIAL_DELAY_MS: z.coerce.number().int().min(0).max(3_600_000).default(10_000),
  DATABASE_APPLICATION_NAME: z
    .string()
    .regex(/^[A-Za-z0-9][A-Za-z0-9:._-]{0,62}$/, 'letters, digits and : . _ - only, at most 63 characters')
    .default('medora-api'),
  /**
   * #342 — transport TLS for every PostgreSQL connection (`database-tls.ts`).
   * `verify-full` encrypts and verifies the server certificate against
   * `DATABASE_SSL_CA_FILE` (a PEM bundle, read at startup) and the hostname.
   * `disable` (the default) uses `DATABASE_URL` as-is: local development and
   * CI only — production and staging refuse it. TLS is configured here, never
   * in the URL (`pg` lets URL parameters override these settings).
   */
  DATABASE_SSL_MODE: z.enum(DATABASE_SSL_MODES).default('disable'),
  DATABASE_SSL_CA_FILE: z.preprocess((value) => (value === '' ? undefined : value), z.string().min(1).optional()),

  /**
   * Node's own switch, read by Node and not by this application. Declared only
   * so that production and staging can refuse `0`, which would switch off
   * certificate verification for Redis and object storage (#341).
   */
  NODE_TLS_REJECT_UNAUTHORIZED: z.string().optional(),

  // ── Object storage (M25) ─────────────────────────────────────────────
  /** `https://` in production and staging (#341, `service-tls.ts`). */
  S3_ENDPOINT: z.string().url(),
  S3_REGION: z.string().min(1),
  S3_BUCKET: z.string().min(1),
  S3_ACCESS_KEY_ID: z.string().min(1),
  S3_SECRET_ACCESS_KEY: z.string().min(1),
  /** MinIO needs path-style addressing; real S3 does not. */
  S3_FORCE_PATH_STYLE: booleanish.default(true),

  // ── Auth (M6) ────────────────────────────────────────────────────────
  JWT_SECRET: z.string().min(MIN_SECRET_LENGTH),
  JWT_ACCESS_TTL: positiveInt.max(MAX_ACCESS_TTL_SECONDS).default(900),
  /** API §1.2 — "remember me" is 30 days. */
  REFRESH_TTL_REMEMBER: positiveInt.default(2_592_000),
  /** API §1.2 — a plain session is 12 hours. */
  REFRESH_TTL_DEFAULT: positiveInt.default(43_200),
  COOKIE_DOMAIN: z.string().min(1),

  /**
   * The HMAC key for the account-link code digest (R-18, #80). **Optional**:
   * unset, the key is derived (HKDF, domain-separated) from `JWT_SECRET`, so
   * no deployment breaks and none stores a bare hash. Set it to give the
   * digest its own lifecycle. Rotating either invalidates live codes
   * (15-minute TTL) and nothing else. 32+ characters; empty is unset.
   */
  LINK_CODE_HMAC_SECRET: z.preprocess(
    (value) => (value === '' ? undefined : value),
    z.string().min(MIN_SECRET_LENGTH).optional(),
  ),

  /**
   * Where the **web application** is served (M6.1).
   *
   * The verification and password-reset links land on frontend routes —
   * `/verify-email?token=…`, `/reset-password?token=…` — not on the API,
   * so the API cannot build them from its own address. No default: a
   * link that silently points at localhost is a reset email nobody can
   * use, and the failure appears in someone's inbox rather than in a log.
   */
  APP_PUBLIC_URL: z.string().url(),

  /**
   * The envelope key for application-layer encryption at rest (M6.4).
   *
   * It protects the TOTP secret and the recovery codes on
   * `user_credentials`, which DB §10 classes "never in API responses", and
   * the insurance number (#410).
   * Separate from `JWT_SECRET` on purpose: signing keys get rotated on a
   * schedule, and rotating a key that also encrypts stored ciphertext
   * would make every stored second factor undecryptable.
   */
  DATA_ENCRYPTION_KEY: z
    .string()
    .min(MIN_SECRET_LENGTH)
    .refine((value) => decodedByteLength(value) === AES_KEY_BYTES, {
      message: `must be base64 for exactly ${String(AES_KEY_BYTES)} bytes — generate one with \`openssl rand -base64 32\``,
    }),
  /**
   * Envelope keys that may **decrypt**, never encrypt (M37, key rotation
   * — `PRODUCTION_SETUP.md` §2.1). Comma-separated, each base64 for 32
   * bytes. Unset or empty is the normal state.
   *
   * Set only during a rotation, and in the order §2.1 gives so a rolling
   * restart never has an instance that cannot read another's writes:
   * first the **next** key goes here while the old one stays current
   * (pre-staging), then the two swap, `npm run crypto:reencrypt` re-seals
   * every envelope under the new key, and this is emptied only after that
   * command exits 0. A key here that is also the current key is refused —
   * it would make the re-encryption report a rotation that never happened.
   */
  DATA_ENCRYPTION_KEY_PREVIOUS: z
    .string()
    .default('')
    .transform((value) =>
      value
        .split(',')
        .map((entry) => entry.trim())
        .filter((entry) => entry.length > 0),
    )
    .superRefine((keys, ctx) => {
      keys.forEach((key, index) => {
        if (decodedByteLength(key) !== AES_KEY_BYTES) {
          ctx.addIssue({
            code: 'custom',
            message: `entry ${String(index + 1)} must be base64 for exactly ${String(AES_KEY_BYTES)} bytes`,
          });
        }
        if (keys.indexOf(key) !== index) {
          ctx.addIssue({
            code: 'custom',
            message: `entry ${String(index + 1)} repeats an earlier entry`,
          });
        }
      });
    }),

  /**
   * Which envelope layout this instance **writes** (review finding F2).
   * Both are always read.
   *
   * `legacy` (the default) is the layout every earlier build reads, so a
   * rolling deploy and a rollback stay safe: no older instance meets a
   * second factor it cannot open. `keyed` adds a key id; set it only once
   * no build older than the keyring will serve again, and set it back to
   * `legacy` and run `npm run crypto:reencrypt` before any such rollback
   * (`PRODUCTION_SETUP.md` §2.1).
   */
  DATA_ENCRYPTION_WRITE_FORMAT: z.enum(['legacy', 'keyed']).default('legacy'),

  // ── Mail (M19) ───────────────────────────────────────────────────────
  /**
   * A bare hostname or IP. The port is `SMTP_PORT`, never part of this.
   *
   * Refused at boot because nodemailer does not refuse it:
   * `SMTP_HOST=localhost:1025` is looked up as a hostname, fails with
   * `ENOTFOUND`, and the mailer port swallows delivery failures by design
   * (`shared/mail/mail.types.ts`). Registration then answers 201, nothing
   * reaches mailhog, and the only trace is one log line. IPv6 literals
   * (`::1`) have more than one colon and still pass.
   */
  SMTP_HOST: bareHost('SMTP_PORT', '`localhost`, or `mailhog` inside compose'),
  SMTP_PORT: port.default(1025),
  /** Blank in development: mailhog accepts unauthenticated mail. */
  SMTP_USER: z.string().optional(),
  SMTP_PASSWORD: z.string().optional(),
  SMTP_FROM: z.string().min(1),

  // ── Malware scanning (M25.3) ────────────────────────────────────────
  /**
   * The clamd daemon `files.malware-scan` streams uploads to. **Unset, no
   * engine is bound**: every file stays `pending` and undownloadable,
   * which is the gate working (RA-M30.2). An empty value is unset.
   */
  CLAMAV_HOST: z.preprocess(
    (value) => (value === '' ? undefined : value),
    bareHost('CLAMAV_PORT', '`localhost`, or `clamav` inside compose').optional(),
  ),
  CLAMAV_PORT: port.default(3310),
  /** One file's scan, connection to verdict (ms); past it the file stays `pending`. */
  CLAMAV_TIMEOUT_MS: positiveInt.default(30_000),

  // ── SMS (M19) ────────────────────────────────────────────────────────
  SMS_PROVIDER: z.string().default('stub'),
  SMS_API_KEY: z.string().optional(),

  // ── AI provider (M16) ────────────────────────────────────────────────
  // Optional throughout: the AI gateway is the only consumer and it does
  // not exist until M16. `/health` reports `ai: unconfigured` until then.
  AI_PROVIDER: z.string().optional(),
  AI_API_KEY: z.string().optional(),
  /**
   * Resilience around whatever adapter is bound behind `AI_GATEWAY`
   * (traceability M-8, `shared/ai/resilient-ai-gateway.ts`). Provider-
   * independent guardrails, not product rules: no source states them, and
   * none has been measured against a real provider (none is approved).
   *
   * - `AI_GATEWAY_DEADLINE_MS` — one generation, first byte to last token,
   *   retries and backoff included. Past it the stream ends `error`
   *   (`timeout`), keeping any partial answer.
   * - `AI_GATEWAY_FIRST_TOKEN_TIMEOUT_MS` — per attempt, request to first
   *   delta. Must not exceed the deadline.
   * - `AI_GATEWAY_MAX_RETRIES` — extra attempts for a *retryable* failure,
   *   and only before the first delta was emitted (0 disables retries).
   * - `AI_GATEWAY_RETRY_BASE_DELAY_MS` / `AI_GATEWAY_RETRY_MAX_DELAY_MS` —
   *   exponential backoff with full jitter between those attempts.
   * - `AI_GATEWAY_BREAKER_FAILURE_THRESHOLD` — consecutive failed
   *   generations that open the circuit (fail fast, `circuit_open`).
   * - `AI_GATEWAY_BREAKER_COOLDOWN_MS` — how long it stays open before one
   *   half-open probe is let through.
   */
  AI_GATEWAY_DEADLINE_MS: positiveInt.max(600_000).default(120_000),
  AI_GATEWAY_FIRST_TOKEN_TIMEOUT_MS: positiveInt.max(600_000).default(20_000),
  AI_GATEWAY_MAX_RETRIES: z.coerce.number().int().min(0).max(5).default(2),
  AI_GATEWAY_RETRY_BASE_DELAY_MS: positiveInt.max(60_000).default(250),
  AI_GATEWAY_RETRY_MAX_DELAY_MS: positiveInt.max(60_000).default(4_000),
  AI_GATEWAY_BREAKER_FAILURE_THRESHOLD: positiveInt.max(100).default(5),
  AI_GATEWAY_BREAKER_COOLDOWN_MS: positiveInt.max(3_600_000).default(30_000),
  /**
   * Doctor assistant sends one account may have streaming at once on this
   * instance (M-8). A further send answers 429 `rate_limited` before
   * anything is written. Per instance, like the in-memory rate-limit
   * fallback: it bounds one process's provider fan-out, not a global count.
   */
  AI_DOCTOR_MAX_CONCURRENT_GENERATIONS: positiveInt.max(20).default(2),

  // ── Communication content-access policy (ADR-006, M20.7) ─────────────
  // Second-admin approval: the project owner decided **self-serve plus a
  // complete audit trail** on 2026-08-12, and required the flow stay
  // policy-driven so the requirement can be switched on later. Both modes
  // are implemented; neither is hard-coded. RA-006.2 carries the matching
  // platform-settings field to M24.2, and this env layer is what
  // `PolicyService` resolves under it until then.
  COMMUNICATION_REQUIRE_SECOND_ADMIN_APPROVAL: booleanish.default(false),
  /**
   * How long a content-access grant stays active, in minutes.
   *
   * **Deliberately without a default.** ADR-006 §4 requires grants to
   * expire, and **RA-006.3 records that no source gives a duration** —
   * the ADR names the 15-minute PHI identity-reveal window as a
   * precedent and says in the same breath that whether it suits message
   * content "is a product question. Not decided."
   *
   * So the value is optional here and the grant endpoint fails closed
   * without it, rather than this file quietly inventing the most
   * privacy-sensitive timeout in the platform. Setting it is a
   * deployment decision an owner can make today; guessing it is not one
   * this schema may make for them.
   */
  COMMUNICATION_GRANT_TTL_MINUTES: z.preprocess(
    // An empty value means "not set", not "zero". `.env.example`
    // documents the key with no value precisely so a deployment sees it
    // and must choose — and `z.coerce.number()` would read that empty
    // string as 0, failing the positive check with a message about a
    // number nobody wrote.
    (value) => (value === '' || value === undefined ? undefined : value),
    positiveInt.optional(),
  ),

  // ── Security policy defaults (M3.3) ──────────────────────────────────
  // These are the env layer of the policy `PolicyService` resolves; M24's
  // platform-settings row overrides them. The default values are the
  // frontend's seeded `SecurityPolicySettings`
  // (`features/admin/admin-settings.api.ts`), because per the
  // source-of-truth hierarchy the frontend seed *is* the contract — a
  // backend that defaults differently would silently change the policy
  // an administrator already sees in the panel.
  SECURITY_TWO_FACTOR_REQUIRED: booleanish.default(false),
  /**
   * The announced date two-factor becomes mandatory for staff (OD-004, #404).
   * A full instant with its offset, so it cannot mean different days in
   * different places. Unset (or empty) means not announced: nothing changes.
   * Anything else refuses to boot rather than silently not enforcing.
   */
  SECURITY_STAFF_TWO_FACTOR_START: z.preprocess(
    (value) => (value === '' ? undefined : value),
    z
      .string()
      .datetime({ offset: true, message: 'Expected a date and time with an offset, e.g. 2030-01-31T00:00:00Z' })
      .transform((value) => new Date(value))
      .optional(),
  ),
  SECURITY_PASSWORD_EXPIRY_DAYS: positiveInt.default(180),
  SECURITY_SESSION_TIMEOUT_MINUTES: positiveInt.default(60),
  SECURITY_LOGIN_ATTEMPT_LIMIT: positiveInt.default(5),
  SECURITY_SINGLE_SESSION_PER_USER: booleanish.default(false),
  /**
   * How long a lockout lasts once `SECURITY_LOGIN_ATTEMPT_LIMIT`
   * consecutive failures are reached (M6.2).
   *
   * **No upstream source states this number.** MG §11.1-8 and the
   * frontend's `SecurityPolicySettings` give the *count* and nothing
   * else, so the duration is a backend default rather than a
   * transcription — recorded as such in ADR-025, and layered through
   * `PolicyService` like the five that do have a panel field, so the day
   * one appears no enforcement code changes.
   */
  SECURITY_LOCKOUT_MINUTES: positiveInt.default(15),

  // ── Platform mode (M24.6) ────────────────────────────────────────────
  // The maintenance flag lives in the `general` platform-settings slice
  // and is layered over these exactly as the security policy is. They
  // exist for the reason ADR-020 §4 gives for the five `SECURITY_*`
  // variables: M3.3 cannot layer a database value over a default that
  // does not exist, and a policy key with no env layer would be
  // undefined on a platform whose settings row has not been seeded.
  //
  // The middleware that turns this into a 503 for non-admin requests is
  // **M38.3**. Reading it here is what makes that middleware a lookup
  // rather than a second configuration path.
  MAINTENANCE_MODE: booleanish.default(false),
  MAINTENANCE_MESSAGE: z.string().max(300).default(''),

  // ── Patient app version floor (#500) ─────────────────────────────────
  /**
   * The oldest patient-app version still allowed to run, sent to the
   * mobile client as `X-Minimum-App-Version`. Unset or empty, no header is
   * sent. The accepted grammar is the app's own (`app-version.ts`):
   * the app ignores a value it cannot read, so a typo has to stop the boot
   * here or the block would silently not happen.
   */
  PATIENT_APP_MINIMUM_VERSION: z.preprocess(
    (value) => (value === '' ? undefined : value),
    z
      .string()
      .transform((value, ctx) => {
        const version = normalizeAppVersion(value);
        if (version === null) {
          ctx.addIssue({
            code: 'custom',
            message: 'must be a version such as 1.4.0 (major.minor.patch), or empty to send no minimum',
          });
          return z.NEVER;
        }
        return version;
      })
      .optional(),
  ),

  // ── Background jobs (M30.1) ────────────────────────────────────────
  /**
   * Whether this instance *fires* the schedules.
   *
   * On by default: an operator who deploys without setting anything gets
   * the retention purge and the notification drains running, which is
   * the safe failure. The variable exists for the two cases where that
   * is wrong — a test process, which declares the registry and drives it
   * by hand, and a replica that serves requests while a dedicated worker
   * owns the sweeps. It never suppresses *registration*; see
   * `JobsBootstrap`.
   */
  JOBS_ENABLED: booleanish.default(true),
  /**
   * Where a due job runs.
   *
   * `inline` keeps the schedules on this process's own timers; `bullmq`
   * hands them to Redis so that N replicas fire each schedule once. The
   * default is `inline` because requiring a broker to boot would mean
   * requiring one to run the test suite, and every registered job is an
   * idempotent sweep — the broker buys single-firing, not correctness.
   */
  JOBS_DRIVER: z.enum(['inline', 'bullmq']).default('inline'),
  /**
   * The operator's attestation that **exactly one process** runs with
   * `JOBS_ENABLED=true` while `JOBS_DRIVER=inline` (#138).
   *
   * Inline timers are process-local; since ADR-052 a slot lease in PostgreSQL
   * lets one replica run each tick. In `APP_ENV=production` an inline, enabled
   * configuration is refused at boot (`productionRules`) unless this is
   * `true`. Setting it does not make anything safe by itself — it only
   * records that a person decided the topology; nothing in the process can
   * verify that no other replica is also firing. It has no effect under
   * `bullmq` or with `JOBS_ENABLED=false`.
   */
  JOBS_INLINE_SINGLE_INSTANCE: booleanish.default(false),
  /**
   * How often every API instance clears lapsed refresh successors
   * (ADR-045, RA-045.2), in seconds.
   *
   * Deliberately **not** governed by `JOBS_ENABLED`/`JOBS_DRIVER`: those
   * may legitimately be off on every instance, and this bounds how long an
   * encrypted live refresh token stays at rest. So it cannot be turned off,
   * only tuned within 5–60 s; the ceiling is what makes ADR-045's stated
   * bound (30 s window + this interval + latency) true.
   */
  REFRESH_SUCCESSOR_SWEEP_INTERVAL_SECONDS: z.coerce.number().int().min(5).max(60).default(30),

  /**
   * Sends verification, password-reset, invitation and recovery-code mails from
   * the `auth.mail-run` job instead of inside the request (#537). Off until
   * Security approves it. Needs an instance with JOBS_ENABLED=true.
   */
  AUTH_MAIL_QUEUE_ENABLED: booleanish.default(false),

  /**
   * Who approved, clinically, whom a critical laboratory result goes to and what
   * happens when nobody answers (ADR-065, ADR-061 item 26): the reference of the
   * signed decision, such as a document number. Production and staging do not
   * start without it, or with a word such as `none` or `PENDING` in its place
   * (`productionRules`, `isDecisionReference`). It records a decision and changes no rule;
   * nothing here can check that the decision exists. Never a name or a date
   * somebody made up to get past the check.
   */
  CRITICAL_ROUTING_CLINICAL_APPROVAL: z.string().trim().max(200).default(''),

  // ── Client address and rate limiting (M37.2) ───────────────────────
  /**
   * Which proxy hops' `X-Forwarded-For` to believe. Empty trusts none, and
   * `true` is refused — see `trust-proxy.ts`. **Must be set from the
   * deployment's real proxy topology** before `req.ip` (audit rows,
   * `login_events`, the rate limit) means anything behind a load balancer.
   */
  TRUST_PROXY: z
    .string()
    .default('')
    .superRefine((value, ctx) => {
      const parsed = parseTrustProxy(value);
      if (typeof parsed === 'object' && 'error' in parsed) {
        ctx.addIssue({ code: 'custom', message: parsed.error });
      }
    }),
  /**
   * The per-client limit on the public credential routes (login, OTP,
   * registration, recovery, verification, invitation acceptance).
   *
   * **Off by default** until the deployment's proxy is verified: it keys on
   * `req.ip`, and with `TRUST_PROXY` unset behind a load balancer every
   * client is the balancer, so one limit would throttle everyone together.
   * The per-account controls (login lockout, OTP attempts, mail cooldowns)
   * do not depend on it and are always on.
   *
   * Production and staging refuse to start without it once an AI provider is
   * named (#269, `productionRules`). The assistants' own per-account limits do
   * not wait for it: they are always counted there.
   *
   * The numbers are guardrails, not product rules — the same footing as
   * the upload limits (`file-policy.ts`): no source states them.
   */
  RATE_LIMIT_ENABLED: booleanish.default(false),
  RATE_LIMIT_AUTH_MAX: positiveInt.default(20),
  RATE_LIMIT_AUTH_WINDOW_SECONDS: positiveInt.default(60),

  /**
   * Per-**user** limits (#78), counted while `RATE_LIMIT_ENABLED` is on and,
   * for these buckets, **always in `APP_ENV=production`** (D2): the flag
   * cannot leave booking and account-link unthrottled in production. Redis
   * is the primary counter; if it is down a per-instance in-memory counter
   * with the same max/window takes over, and when neither can count the
   * route answers 503 `rate_limit_unavailable` (never unlimited):
   * a patient's book (`patient_booking_create`), cancel
   * (`patient_booking_cancel`), reschedule-request
   * (`patient_reschedule_request`) and withdraw
   * (`patient_reschedule_withdraw`) actions, one counter per route per
   * account, and the desk's account-link route per staff account
   * (`account_link`). The values are the owner's decision on #78; the
   * open-booking cap is a separate product decision.
   */
  RATE_LIMIT_PATIENT_BOOKING_CREATE_MAX: positiveInt.default(5),
  RATE_LIMIT_PATIENT_BOOKING_CREATE_WINDOW_SECONDS: positiveInt.default(60),
  RATE_LIMIT_PATIENT_BOOKING_CANCEL_MAX: positiveInt.default(10),
  RATE_LIMIT_PATIENT_BOOKING_CANCEL_WINDOW_SECONDS: positiveInt.default(60),
  RATE_LIMIT_PATIENT_RESCHEDULE_REQUEST_MAX: positiveInt.default(5),
  RATE_LIMIT_PATIENT_RESCHEDULE_REQUEST_WINDOW_SECONDS: positiveInt.default(60),
  RATE_LIMIT_PATIENT_RESCHEDULE_WITHDRAW_MAX: positiveInt.default(10),
  RATE_LIMIT_PATIENT_RESCHEDULE_WITHDRAW_WINDOW_SECONDS: positiveInt.default(60),
  /**
   * Retired by the four per-route variables above. Still accepted so an
   * existing deployment boots, but they no longer govern any route: setting
   * either logs a boot warning (`rate-limit-boot.ts`). No default, so
   * "set" is distinguishable from "never set".
   */
  RATE_LIMIT_PATIENT_BOOKING_MAX: positiveInt.optional(),
  RATE_LIMIT_PATIENT_BOOKING_WINDOW_SECONDS: positiveInt.optional(),
  RATE_LIMIT_ACCOUNT_LINK_MAX: positiveInt.default(10),
  RATE_LIMIT_ACCOUNT_LINK_WINDOW_SECONDS: positiveInt.default(60),
  /**
   * Per-**user** limits on the assistants' send routes (#269): `ai_doctor`
   * (M-8) and `patient_ai`. Every send can reach a paid provider, so one
   * account cannot fan out unbounded generations. Protected: always counted
   * in `APP_ENV=production` and `staging`, 503 `rate_limit_unavailable` when
   * no counter can answer. The values are guardrails (the numbers both routes
   * had before), **pending Security/owner confirmation** (ADR-064 D16).
   */
  RATE_LIMIT_PATIENT_AI_MAX: positiveInt.default(20),
  RATE_LIMIT_PATIENT_AI_WINDOW_SECONDS: positiveInt.default(60),
  RATE_LIMIT_AI_DOCTOR_MAX: positiveInt.default(20),
  RATE_LIMIT_AI_DOCTOR_WINDOW_SECONDS: positiveInt.default(60),
  /**
   * Per-**user** limit on the clinician assistant's thread create and delete
   * (`ai_doctor_thread`, #269). Protected like the sends. The values are
   * **pending Security/owner confirmation**.
   */
  RATE_LIMIT_AI_DOCTOR_THREAD_MAX: positiveInt.default(20),
  RATE_LIMIT_AI_DOCTOR_THREAD_WINDOW_SECONDS: positiveInt.default(60),
  /**
   * Per-**user** limit on the patient assistant's thread create and delete
   * (`patient_ai_thread`, #269), a bucket of its own so creating threads does
   * not spend the send allowance. Protected like the patient booking buckets: counted
   * always in `APP_ENV=production` and `staging`, 503 `rate_limit_unavailable`
   * when no counter can answer. An engineering guardrail, **pending Security/owner
   * confirmation** of the values.
   */
  RATE_LIMIT_PATIENT_AI_THREAD_MAX: positiveInt.default(10),
  RATE_LIMIT_PATIENT_AI_THREAD_WINDOW_SECONDS: positiveInt.default(60),
  /**
   * Per-**user** limit on searching the masked patient directory
   * (`patient_directory_search`: `GET /patients` and its export with `q`, for
   * every role but `doctor`). Protected like the buckets above. The values are
   * **pending owner/Security confirmation**.
   */
  RATE_LIMIT_PATIENT_DIRECTORY_SEARCH_MAX: positiveInt.default(100),
  RATE_LIMIT_PATIENT_DIRECTORY_SEARCH_WINDOW_SECONDS: positiveInt.default(3600),
  /**
   * Per-**user** limit on a patient's messages to their care team
   * (`patient_message`, #203): starting a conversation and sending share one
   * allowance. Protected like the buckets above. An engineering guardrail,
   * **pending Security confirmation** of the values.
   */
  RATE_LIMIT_PATIENT_MESSAGE_MAX: positiveInt.default(20),
  RATE_LIMIT_PATIENT_MESSAGE_WINDOW_SECONDS: positiveInt.default(60),

  /**
   * Issue #100, option C: a per-instance budget partition for the protected
   * buckets while Redis is down. With N here, each instance admits at most
   * `floor(max / N)` per window from its in-memory fallback, so N instances
   * together stay within `max`. Left unset it is 1 (budget = max, the
   * behaviour before #100); it is optional in the schema, not defaulted, so
   * the boot log can tell "explicitly 1" from "never set". Read it through
   * `ConfigService.rateLimitFallback`. Must not exceed either protected max
   * (`crossRules`), and is not required in production.
   */
  RATE_LIMIT_MAX_INSTANCES: z.preprocess(
    // Empty means "not set" (the documented `.env.example` line), not 0.
    (value) => (value === '' || value === undefined ? undefined : value),
    positiveInt.max(64).optional(),
  ),
  /**
   * What a protected bucket does when only the per-instance memory counter
   * is available: `partition` enforces `floor(max / N)` (default); `refuse`
   * answers 503 `rate_limit_unavailable` (fail closed).
   */
  RATE_LIMIT_PROTECTED_FALLBACK: z.preprocess(
    // Empty means "not set", as for RATE_LIMIT_MAX_INSTANCES (review L6).
    (value) => (value === '' ? undefined : value),
    z.enum(['partition', 'refuse']).default('partition'),
  ),

  // ── Phase 22 hospital scope, shadow mode ────────────────────────────
  /**
   * Whether `PatientScopeService` also computes the hospital-aware shadow
   * decision and logs divergence from the enforced decision. Observation
   * only: on or off, the DR-05 rule alone grants or refuses access. On
   * costs at most one hospital-context query per request and one
   * assignment-scope query per comparison (not memoized since F6, #25),
   * bounded by the in-flight cap below; off costs
   * nothing (PHASE22_BACKEND_HANDOFF.md, correction 3). `GET /auth/session`
   * reports the hospital context either way.
   *
   * **Opt-in (default off).** Shadow queries share the application's pool
   * (10 connections per process by default) with no enforced query timeout
   * and an unbounded connection-wait queue, and the comparison is detached,
   * so a slow database lets them accumulate (resource-safety audit). Enable
   * it in a real-load environment only after shadow query execution is
   * bounded (condition C1: a statement timeout on the shadow queries and/or
   * an in-flight cap). Unknown values still fail startup.
   *
   * C1 is now implemented by the two bounds below; enabling the shadow under
   * real load remains a separate, deliberate decision (#26).
   */
  HOSPITAL_SCOPE_SHADOW_COMPARISON: booleanish.default(false),
  /**
   * Multi-hospital §2.15 — open every database transaction with the
   * request's transaction-local tenant context (`app.scope`,
   * `app.hospital_id`, …) for Row-Level Security. Required in production,
   * where the service must connect as the non-owner runtime role; off by
   * default elsewhere, where the owner connection bypasses RLS anyway.
   */
  DATABASE_TENANT_CONTEXT: booleanish.default(false),
  /**
   * D-01 — the key the application signs its tenant context with
   * (`app.ctx_sig`, HMAC-SHA256; `shared/database/tenant-context.ts`). Base64
   * for at least 32 bytes — `openssl rand -base64 32`. The database holds the
   * same key in the owner-only `app_rls_private.context_key`, installed by
   * the operator (`prisma/roles/provision-context-key.sql`), and once a key
   * is installed refuses every context that does not verify. Required in
   * production (with `DATABASE_TENANT_CONTEXT`); unset elsewhere means the
   * context is sent unsigned, which only a database with no key accepts.
   */
  DATABASE_CONTEXT_KEY: z.preprocess(
    (value) => (value === '' ? undefined : value),
    z
      .string()
      .refine((value) => decodedByteLength(value) >= MIN_SECRET_LENGTH, {
        message: `must be base64 for at least ${String(MIN_SECRET_LENGTH)} bytes — generate one with \`openssl rand -base64 32\``,
      })
      .optional(),
  ),
  /**
   * C1 — at most this many shadow comparisons in flight per process. At the
   * cap a comparison is **skipped** (never queued): the authorization
   * decision is already made and never waits for the shadow. Must stay below
   * `DATABASE_POOL_MAX` while the comparison is on (`crossRules`), so the
   * shadow can never hold the whole pool.
   */
  HOSPITAL_SCOPE_SHADOW_MAX_IN_FLIGHT: positiveInt.max(8).default(4),
  /**
   * C1 — PostgreSQL `statement_timeout` for the shadow's assignment query,
   * set **transaction-locally** (`set_config(…, true)`) so it never outlives
   * the shadow's own transaction or reaches the next user of the pooled
   * connection (proven in `database-statement-timeout.e2e-spec.ts`). The same
   * bound applies to waiting for a pool connection and to the transaction.
   */
  HOSPITAL_SCOPE_SHADOW_STATEMENT_TIMEOUT_MS: positiveInt.min(10).max(5_000).default(250),

  // ── Metrics (M38.1) ─────────────────────────────────────────────────
  /**
   * The bearer token `GET /metrics` requires. **Unset, the endpoint does
   * not exist** (404): request counts by route and process memory are
   * operational detail no anonymous caller should read, and a scraper is
   * configured with a token anyway. 32+ characters, like the other secrets;
   * an empty value is unset, which is what `METRICS_TOKEN=` means.
   */
  METRICS_TOKEN: z.preprocess(
    (value) => (value === '' ? undefined : value),
    z.string().min(MIN_SECRET_LENGTH).optional(),
  ),

  // ── Retention (M28.5) ────────────────────────────────────────────────
  // The env layer under the `retention` slice's `auditLogDays`, which
  // M28.5's partition sweep enforces. 365 is ADR-007 R1's established
  // value, transcribed from the seeded slice rather than chosen — the
  // same relationship the five SECURITY_* defaults have to the security
  // panel.
  RETENTION_AUDIT_LOG_DAYS: positiveInt.default(365),

  // Owner decision (ADR-058): automatic deletion of audit partitions is PAUSED.
  // The daily sweep still creates partitions and reports which are past the window
  // above ("would have been dropped"), but drops one only when this is EXACTLY the
  // string `true` AND the database also holds an approved `audit_logs` delete
  // policy. Fail-safe by construction: unset, empty, `1`, `TRUE`, `yes`, a typo or
  // any unparseable value is DISABLED — it never falls back to deleting.
  AUDIT_PARTITION_DROP_ENABLED: z
    .string()
    .optional()
    .transform((value) => value === 'true'),

  // ── Dead-letter retention (ADR-051, #137) ────────────────────────────
  // How long a dead letter (and its replay history) is kept in
  // `job_dead_letters` before `jobs.dead-letter-retention-sweep` deletes it.
  // Counted from the failure, replayed or not. 30 days; at most 10 years.
  DEAD_LETTER_RETENTION_DAYS: positiveInt.max(3650).default(30),

  /**
   * How long a **spent** account-link code (`patient_account_link_codes`,
   * `used_at IS NOT NULL`) is kept before the hourly purge deletes it (#87).
   *
   * **DELIBERATELY UNSET — an owner/DPO decision.** Unset, spent rows are
   * kept, which is the behaviour before #87. Expired *unused* codes need no
   * decision: they are purged about an hour after expiry regardless. 1 to
   * 3650 days; empty is unset.
   */
  LINK_CODE_SPENT_RETENTION_DAYS: z.preprocess(
    (value) => (value === '' || value === undefined ? undefined : value),
    positiveInt.max(3650).optional(),
  ),
});

export type Env = z.infer<typeof envSchema>;

/**
 * Values that ship in `.env.example` so a developer can boot in one
 * step. Every one of them is a security hole in production, so
 * `productionRules` rejects them there.
 */
const DEVELOPMENT_PLACEHOLDERS = ['replace-me', 'medora-dev-secret', 'changeme'];

/**
 * Checks that apply only when `APP_ENV=production`.
 *
 * Development deliberately ships working defaults — the alternative is a
 * README step everyone skips. The cost of that convenience is that the
 * placeholder values must be impossible to deploy, which is what this
 * does. A production boot with the example secret fails here rather than
 * becoming an incident later.
 */
export function productionRules(env: Env, ctx: z.RefinementCtx): void {
  if (env.APP_ENV !== 'production' && env.APP_ENV !== 'staging') return;
  // ADR-056: staging runs the production rules too, so a configuration production
  // would refuse cannot be rehearsed in staging. Only the environment name in the
  // messages differs; production's text is unchanged.
  const where: string = env.APP_ENV;

  // #138: inline timers fire on every replica; the slot lease (ADR-052) then
  // lets one run each tick. The operator must still declare the topology.
  if (env.JOBS_ENABLED && env.JOBS_DRIVER === 'inline' && !env.JOBS_INLINE_SINGLE_INSTANCE) {
    ctx.addIssue({
      code: 'custom',
      path: ['JOBS_DRIVER'],
      message:
        'is `inline` with JOBS_ENABLED=true in ' + where + ' without a declared scheduler topology. ' +
        'Choose one supported topology: (a) JOBS_DRIVER=bullmq on every replica; ' +
        '(b) exactly one scheduler instance with JOBS_ENABLED=true and every other instance JOBS_ENABLED=false, ' +
        'declared with JOBS_INLINE_SINGLE_INSTANCE=true on that one instance; ' +
        'or (c) JOBS_ENABLED=false everywhere (no scheduled jobs)',
    });
  }

  if (!isDecisionReference(env.CRITICAL_ROUTING_CLINICAL_APPROVAL)) {
    ctx.addIssue({
      code: 'custom',
      path: ['CRITICAL_ROUTING_CLINICAL_APPROVAL'],
      message:
        'must be the reference of the signed clinical decision in ' + where + ', such as a document number — critical laboratory results are routed by interim rules that no Clinical Lead has approved (ADR-065). Nothing, or a word such as none, pending or test, is not a reference',
    });
  }

  const isPlaceholder = (value: string): boolean =>
    DEVELOPMENT_PLACEHOLDERS.some((placeholder) => value.toLowerCase().includes(placeholder));

  // M25's exit gate is "all uploads scanned". Without an engine nothing
  // is unsafe — every file stays `pending` and undownloadable — but a
  // clinic would find that out from its doctors, one attachment at a time.
  if (env.CLAMAV_HOST === undefined) {
    ctx.addIssue({
      code: 'custom',
      path: ['CLAMAV_HOST'],
      message:
        'is required in ' + where + ' — without a scan engine no upload can ever be downloaded (M25.3)',
    });
  }

  // §2.15: RLS is the database's own isolation boundary; without the tenant
  // context every policy fails closed and the service would serve nothing.
  if (!env.DATABASE_TENANT_CONTEXT) {
    ctx.addIssue({
      code: 'custom',
      path: ['DATABASE_TENANT_CONTEXT'],
      message:
        'must be on in ' + where + ' — the runtime role is bound by Row-Level Security, which reads the tenant context',
    });
  }

  // #342: the database connection is encrypted and its certificate and hostname
  // verified. No plaintext, no `rejectUnauthorized: false`, and no TLS setting in
  // the URL, where `pg` would let it override the verified configuration.
  if (env.DATABASE_SSL_MODE !== 'verify-full') {
    ctx.addIssue({
      code: 'custom',
      path: ['DATABASE_SSL_MODE'],
      message: 'must be verify-full in ' + where + ' — the PostgreSQL connection must use TLS with certificate and hostname verification',
    });
  }
  if (env.DATABASE_SSL_CA_FILE === undefined) {
    ctx.addIssue({
      code: 'custom',
      path: ['DATABASE_SSL_CA_FILE'],
      message: 'is required in ' + where + ' — the PEM CA bundle that signs the PostgreSQL server certificate',
    });
  }
  const urlTls = urlTlsParams(env.DATABASE_URL);
  if (urlTls.length > 0) {
    ctx.addIssue({
      code: 'custom',
      path: ['DATABASE_URL'],
      // Parameter NAMES only: the URL carries the password.
      message:
        'must not carry TLS parameters (' + urlTls.join(', ') + ') in ' + where + ' — set DATABASE_SSL_MODE and DATABASE_SSL_CA_FILE instead; URL parameters would override them',
    });
  }

  // #341: Redis and object storage use verified TLS too.
  for (const [variable, problem] of [
    ['REDIS_URL', redisUrlTlsProblem(env.REDIS_URL)],
    ['S3_ENDPOINT', s3EndpointTlsProblem(env.S3_ENDPOINT)],
    ['NODE_TLS_REJECT_UNAUTHORIZED', nodeTlsVerificationProblem(env.NODE_TLS_REJECT_UNAUTHORIZED)],
  ] as const) {
    if (problem !== undefined) {
      ctx.addIssue({ code: 'custom', path: [variable], message: problem + ' (required in ' + where + ')' });
    }
  }

  // D-01: without the key the context is unsigned, and a database with a
  // signing key installed (the production state) refuses all of it.
  if (env.DATABASE_CONTEXT_KEY === undefined) {
    ctx.addIssue({
      code: 'custom',
      path: ['DATABASE_CONTEXT_KEY'],
      message:
        'is required in ' + where + ' — the database verifies the signed tenant context with it (generate one with `openssl rand -base64 32`)',
    });
  } else if (isPlaceholder(Buffer.from(env.DATABASE_CONTEXT_KEY, 'base64').toString('utf8'))) {
    ctx.addIssue({
      code: 'custom',
      path: ['DATABASE_CONTEXT_KEY'],
      message: 'is still the example placeholder — generate one with `openssl rand -base64 32`',
    });
  }

  // #269 (owner decision): a deployment that names an AI provider runs with the
  // whole limiter on. The assistants' own buckets are counted here whatever the
  // flag says (`rate-limit.guard.ts`); this rule keeps the sign-in routes in
  // front of them limited too. The provider's name alone decides: some providers
  // sign in without an API key. With no provider nothing is asked, so a
  // deployment whose proxy is not verified yet still starts.
  if ((env.AI_PROVIDER ?? '').trim().length > 0 && !env.RATE_LIMIT_ENABLED) {
    ctx.addIssue({
      code: 'custom',
      path: ['RATE_LIMIT_ENABLED'],
      message:
        'must be true in ' + where + ' when an AI provider is configured — the rate limiter is required with one. ' +
        'Verify TRUST_PROXY first (docs/RATE_LIMITING.md)',
    });
  }

  if (isPlaceholder(env.JWT_SECRET)) {
    ctx.addIssue({
      code: 'custom',
      path: ['JWT_SECRET'],
      message: 'is still the example placeholder — generate one with `openssl rand -base64 48`',
    });
  }

  if (env.LINK_CODE_HMAC_SECRET !== undefined && isPlaceholder(env.LINK_CODE_HMAC_SECRET)) {
    ctx.addIssue({
      code: 'custom',
      path: ['LINK_CODE_HMAC_SECRET'],
      message: 'is still the example placeholder — generate one with `openssl rand -base64 48`',
    });
  }

  // Decoded, not raw: the example key is base64 (the schema requires it),
  // so the recognisable placeholder text is inside the encoding rather
  // than in the variable's value. `.env.example` ships base64 for the
  // literal string `replace-me-with-openssl-rand-b64`.
  if (isPlaceholder(Buffer.from(env.DATA_ENCRYPTION_KEY, 'base64').toString('utf8'))) {
    ctx.addIssue({
      code: 'custom',
      path: ['DATA_ENCRYPTION_KEY'],
      message: 'is still the example placeholder — generate one with `openssl rand -base64 32`',
    });
  }

  // The links in verification and reset emails are built from this. A
  // localhost value in production sends every user a dead link.
  if (env.APP_PUBLIC_URL.includes('localhost')) {
    ctx.addIssue({
      code: 'custom',
      path: ['APP_PUBLIC_URL'],
      message: 'cannot point at localhost in ' + where + ' — auth emails link to it',
    });
  }

  if (isPlaceholder(env.S3_SECRET_ACCESS_KEY)) {
    ctx.addIssue({
      code: 'custom',
      path: ['S3_SECRET_ACCESS_KEY'],
      message: 'is still the example placeholder',
    });
  }

  // A refresh cookie scoped to `localhost` is never sent to the real
  // origin, so silent refresh fails for every user (ADR-011).
  if (env.COOKIE_DOMAIN === 'localhost') {
    ctx.addIssue({
      code: 'custom',
      path: ['COOKIE_DOMAIN'],
      message: 'cannot be `localhost` in ' + where + '',
    });
  }

  if (env.CORS_ORIGINS.includes('localhost')) {
    ctx.addIssue({
      code: 'custom',
      path: ['CORS_ORIGINS'],
      message: 'contains a localhost origin, which must not be allowed in ' + where + '',
    });
  }

  // Not a hard requirement anywhere, but an unauthenticated relay that
  // works in production is almost always a misconfiguration pointing at
  // the development mailhog.
  if (env.SMTP_USER === undefined || env.SMTP_USER.length === 0) {
    ctx.addIssue({
      code: 'custom',
      path: ['SMTP_USER'],
      message:
        'is required in ' + where + ' — an unauthenticated SMTP relay is a development-only setup',
    });
  } else if ((env.SMTP_PASSWORD ?? '').trim() === '') {
    // #491: without it the mailer sends no credentials at all, and every email
    // fails at the relay long after the boot that could have said so.
    ctx.addIssue({
      code: 'custom',
      path: ['SMTP_PASSWORD'],
      message: 'is required in ' + where + ' when SMTP_USER is set — the mail relay would refuse every email without it',
    });
  }
}

/**
 * Hosts that are this machine, not a deployment: loopback names and
 * addresses, and the unspecified address.
 */
export function isLoopbackHost(host: string): boolean {
  const h = host.trim().toLowerCase().replace(/^\[|\]$/g, '');
  return (
    h === 'localhost' ||
    h.endsWith('.localhost') ||
    h === '::1' ||
    h === '0.0.0.0' ||
    h === '::' ||
    /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(h)
  );
}

/** Development mail sinks: they accept mail and deliver nothing. */
const MAIL_SINK_HOSTS = ['mailhog', 'mailpit', 'mailcatcher', 'maildev', 'mailslurper'];

/** Provider names that stand for a fake, never a real service. */
const MOCK_PROVIDERS = ['mock', 'fake', 'demo', 'dummy', 'test'];

function hostOf(url: string): string | undefined {
  try {
    return new URL(url).hostname;
  } catch {
    return undefined;
  }
}

/**
 * Checks that apply only when `APP_ENV=staging`, on top of `productionRules`
 * (ADR-056). Staging is where the production configuration is rehearsed, so
 * it must not be satisfiable by development settings. Production is **not**
 * subject to these: its behaviour is unchanged by ADR-056 (a follow-up may
 * propose mirroring the ones that make sense there).
 *
 * Messages name the variable and the rule, never the value: a refused
 * secret must not be echoed into a log.
 */
export function stagingRules(env: Env, ctx: z.RefinementCtx): void {
  if (env.APP_ENV !== 'staging') return;
  const issue = (path: string, message: string): void => {
    ctx.addIssue({ code: 'custom', path: [path], message });
  };

  // The refresh cookie is `Secure` (ADR-011): a browser never sends it over
  // plain http, so an http public URL or origin cannot sign anyone in.
  const publicUrl = (() => {
    try {
      return new URL(env.APP_PUBLIC_URL);
    } catch {
      return undefined;
    }
  })();
  if (publicUrl !== undefined) {
    if (publicUrl.protocol !== 'https:') {
      issue('APP_PUBLIC_URL', 'must be https in staging — the refresh cookie is Secure and is never sent over http');
    }
    if (isLoopbackHost(publicUrl.hostname)) {
      issue('APP_PUBLIC_URL', 'cannot point at this machine (loopback or unspecified address) in staging — auth emails link to it');
    }
  }

  const origins = env.CORS_ORIGINS.split(',')
    .map((origin) => origin.trim())
    .filter((origin) => origin.length > 0);
  if (origins.length === 0) issue('CORS_ORIGINS', 'must list at least one origin in staging');
  origins.forEach((origin, index) => {
    const position = `entry ${String(index + 1)}`;
    if (origin.includes('*')) {
      issue('CORS_ORIGINS', `${position} is a wildcard, which credentialed CORS does not allow (ADR-011)`);
      return;
    }
    let parsed: URL;
    try {
      parsed = new URL(origin);
    } catch {
      issue('CORS_ORIGINS', `${position} is not an origin URL (expected https://host)`);
      return;
    }
    if (parsed.protocol !== 'https:') issue('CORS_ORIGINS', `${position} must be https in staging`);
    if (isLoopbackHost(parsed.hostname)) issue('CORS_ORIGINS', `${position} is a loopback origin, which must not be allowed in staging`);
    if (parsed.origin !== origin.replace(/\/$/, '')) {
      issue('CORS_ORIGINS', `${position} must be a bare origin (scheme, host, optional port — no path)`);
    }
  });

  if (isLoopbackHost(env.COOKIE_DOMAIN)) {
    issue('COOKIE_DOMAIN', 'cannot be a loopback or unspecified address in staging');
  }

  // Development services standing in for real ones.
  const smtpHost = env.SMTP_HOST.toLowerCase();
  if (isLoopbackHost(smtpHost) || MAIL_SINK_HOSTS.some((sink) => smtpHost.includes(sink))) {
    issue('SMTP_HOST', 'is a loopback address or a development mail sink — staging must use a real relay');
  }
  const s3Host = hostOf(env.S3_ENDPOINT);
  if (s3Host !== undefined && isLoopbackHost(s3Host)) {
    issue('S3_ENDPOINT', 'cannot be a loopback address in staging');
  }
  const aiProvider = (env.AI_PROVIDER ?? '').trim().toLowerCase();
  if (aiProvider.length > 0 && MOCK_PROVIDERS.includes(aiProvider)) {
    issue('AI_PROVIDER', 'names a mock provider, which is not allowed in staging');
  }
  if (aiProvider.length > 0 && (env.AI_API_KEY ?? '').length === 0) {
    issue('AI_API_KEY', 'is required when AI_PROVIDER is set in staging');
  }
  if (MOCK_PROVIDERS.includes(env.SMS_PROVIDER.trim().toLowerCase())) {
    issue('SMS_PROVIDER', 'names a mock provider, which is not allowed in staging');
  }

  // The example database password is the development database.
  const dbPassword = (() => {
    try {
      return decodeURIComponent(new URL(env.DATABASE_URL).password);
    } catch {
      return '';
    }
  })();
  if (
    dbPassword.length > 0 &&
    DEVELOPMENT_PLACEHOLDERS.some((placeholder) => dbPassword.toLowerCase().includes(placeholder))
  ) {
    issue('DATABASE_URL', 'carries a development placeholder password');
  }
}

/**
 * Checks across variables that hold in every environment.
 *
 * The current envelope key listed again as a previous one decrypts
 * nothing extra, but it makes a half-done rotation look finished: the
 * operator who set the new key in both places would see the re-encryption
 * report "nothing to re-seal" over ciphertext still under the old key.
 */
export function crossRules(env: Env, ctx: z.RefinementCtx): void {
  const instances = env.RATE_LIMIT_MAX_INSTANCES ?? 1;
  for (const variable of [
    'RATE_LIMIT_PATIENT_BOOKING_CREATE_MAX',
    'RATE_LIMIT_PATIENT_BOOKING_CANCEL_MAX',
    'RATE_LIMIT_PATIENT_RESCHEDULE_REQUEST_MAX',
    'RATE_LIMIT_PATIENT_RESCHEDULE_WITHDRAW_MAX',
    'RATE_LIMIT_ACCOUNT_LINK_MAX',
    'RATE_LIMIT_PATIENT_AI_MAX',
    'RATE_LIMIT_PATIENT_AI_THREAD_MAX',
    'RATE_LIMIT_AI_DOCTOR_MAX',
    'RATE_LIMIT_AI_DOCTOR_THREAD_MAX',
    'RATE_LIMIT_PATIENT_DIRECTORY_SEARCH_MAX',
    'RATE_LIMIT_PATIENT_MESSAGE_MAX',
  ] as const) {
    if (instances > env[variable]) {
      ctx.addIssue({
        code: 'custom',
        path: ['RATE_LIMIT_MAX_INSTANCES'],
        message: `${String(instances)} exceeds ${variable} (${String(env[variable])}): the per-instance fallback budget floor(max / instances) would be 0 and the global bound would not hold — lower RATE_LIMIT_MAX_INSTANCES or raise ${variable}`,
      });
    }
  }

  // #57: the static cap of 8 only keeps the shadow below the DEFAULT pool of 10.
  if (env.HOSPITAL_SCOPE_SHADOW_COMPARISON && env.HOSPITAL_SCOPE_SHADOW_MAX_IN_FLIGHT >= env.DATABASE_POOL_MAX) {
    ctx.addIssue({
      code: 'custom',
      path: ['HOSPITAL_SCOPE_SHADOW_MAX_IN_FLIGHT'],
      message: `${String(env.HOSPITAL_SCOPE_SHADOW_MAX_IN_FLIGHT)} is not below DATABASE_POOL_MAX (${String(env.DATABASE_POOL_MAX)}): the shadow comparison could hold every pooled connection`,
    });
  }

  if (env.AI_GATEWAY_FIRST_TOKEN_TIMEOUT_MS > env.AI_GATEWAY_DEADLINE_MS) {
    ctx.addIssue({
      code: 'custom',
      path: ['AI_GATEWAY_FIRST_TOKEN_TIMEOUT_MS'],
      message: `${String(env.AI_GATEWAY_FIRST_TOKEN_TIMEOUT_MS)} exceeds AI_GATEWAY_DEADLINE_MS (${String(env.AI_GATEWAY_DEADLINE_MS)}): the first token can never wait longer than the whole generation`,
    });
  }
  if (env.AI_GATEWAY_RETRY_BASE_DELAY_MS > env.AI_GATEWAY_RETRY_MAX_DELAY_MS) {
    ctx.addIssue({
      code: 'custom',
      path: ['AI_GATEWAY_RETRY_BASE_DELAY_MS'],
      message: `${String(env.AI_GATEWAY_RETRY_BASE_DELAY_MS)} exceeds AI_GATEWAY_RETRY_MAX_DELAY_MS (${String(env.AI_GATEWAY_RETRY_MAX_DELAY_MS)})`,
    });
  }

  const current = Buffer.from(env.DATA_ENCRYPTION_KEY, 'base64');
  env.DATA_ENCRYPTION_KEY_PREVIOUS.forEach((key, index) => {
    if (Buffer.from(key, 'base64').equals(current)) {
      ctx.addIssue({
        code: 'custom',
        path: ['DATA_ENCRYPTION_KEY_PREVIOUS'],
        message: `entry ${String(index + 1)} is the current DATA_ENCRYPTION_KEY — a previous key must be a different, retired key`,
      });
    }
  });
}

export const productionEnvSchema = envSchema.superRefine((env, ctx) => {
  crossRules(env, ctx);
  productionRules(env, ctx);
  stagingRules(env, ctx);
});
