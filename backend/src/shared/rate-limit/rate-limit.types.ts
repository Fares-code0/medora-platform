/**
 * The per-client rate limit (M37.2, unified counters per RM M31.1).
 *
 * A port, like the permission cache: the counter lives in Redis so N
 * instances share one count per client, and a spec substitutes a fake.
 */

export const RATE_LIMITER = Symbol('RATE_LIMITER');

/**
 * A named group of routes that share one counter per client.
 *
 * `patient_ai` (ADR-050, #269): the patient assistant's send route, per account
 * (RATE_LIMIT_PATIENT_AI_*), counted apart from the credential routes so a
 * chat cannot spend a login allowance. Protected.
 *
 * `patient_ai_thread` (#269): the patient assistant's thread create and delete
 * (`POST /me/ai/conversations`, `DELETE /me/ai/conversations/:id`), per
 * account (RATE_LIMIT_PATIENT_AI_THREAD_*), so creating threads cannot spend
 * the send allowance. Protected, like the four patient booking buckets.
 *
 * `ai_doctor` (M-8, #269): the clinician assistant's send route, per account
 * (RATE_LIMIT_AI_DOCTOR_*). Every send can reach a paid provider. Protected.
 *
 * `ai_doctor_thread` (#269): the clinician assistant's thread create and
 * delete, per account (RATE_LIMIT_AI_DOCTOR_THREAD_*). Protected.
 *
 * `patient_directory_search`: a search term sent to the masked patient
 * directory or its export, per account
 * (RATE_LIMIT_PATIENT_DIRECTORY_SEARCH_*). Protected. A doctor's own list and
 * a request without a term are not counted (`isCounted` in the guard).
 *
 * `patient_message` (#203): a patient's messages to their care team, starting a
 * conversation included, per account (RATE_LIMIT_PATIENT_MESSAGE_*). Protected.
 *
 * `two_factor_reenroll`: `POST /me/2fa/reenroll`, per account
 * (`TWO_FACTOR_REENROLL_LIMIT`). Protected. A bound on the route itself,
 * independent of the account's guess budget.
 */
export type RateLimitBucket =
  | 'auth'
  | 'patient_ai'
  | 'patient_booking_create'
  | 'patient_booking_cancel'
  | 'patient_reschedule_request'
  | 'patient_reschedule_withdraw'
  | 'account_link'
  | 'ai_doctor'
  | 'ai_doctor_thread'
  | 'patient_ai_thread'
  | 'patient_directory_search'
  | 'patient_message'
  | 'two_factor_reenroll';

/**
 * Five requests in fifteen minutes: the sign-in lockout's own defaults
 * (`SECURITY_LOGIN_ATTEMPT_LIMIT`, `SECURITY_LOCKOUT_MINUTES`). Fixed rather
 * than configured; the values are pending Security confirmation.
 */
export const TWO_FACTOR_REENROLL_LIMIT = { max: 5, windowSeconds: 15 * 60 } as const;

/** The four per-account patient booking buckets, one per route (#78). */
export const PATIENT_BOOKING_BUCKETS = [
  'patient_booking_create',
  'patient_booking_cancel',
  'patient_reschedule_request',
  'patient_reschedule_withdraw',
] as const satisfies readonly RateLimitBucket[];

/**
 * The assistants' buckets (#269): both sends, and creating and deleting a
 * thread. All per account and protected, and the only buckets counted in
 * staging as well as in production when `RATE_LIMIT_ENABLED` is off: an AI
 * route is never served without a limit there, whichever provider is
 * configured and however it signs in.
 */
export const AI_BUCKETS = [
  'patient_ai',
  'patient_ai_thread',
  'ai_doctor',
  'ai_doctor_thread',
] as const satisfies readonly RateLimitBucket[];

/**
 * Buckets counted per **authenticated user**, not per client address (#78).
 * `patient_booking_create`, `patient_booking_cancel`,
 * `patient_reschedule_request`, `patient_reschedule_withdraw`: a patient's own
 * book / cancel / reschedule-request / withdraw, one counter per route per
 * account (owner decision on #78), so one account cannot flood the booking
 * tables from many addresses and a shared NAT does not throttle unrelated
 * patients. `account_link`: the desk's
 * link route, per staff account (a hospital's desks share one egress
 * address). Counted by `PrincipalRateLimitGuard`, which runs after the
 * access-token guard; `RateLimitGuard` (before it) skips them.
 *
 * `AI_BUCKETS`: per account, because a hospital's doctors share one egress
 * address, and so do many patients of one mobile network: a per-address
 * count would throttle them together, and one account could pass it from
 * many addresses.
 */
export const PRINCIPAL_KEYED_BUCKETS: readonly RateLimitBucket[] = [
  ...PATIENT_BOOKING_BUCKETS,
  'account_link',
  ...AI_BUCKETS,
  'patient_directory_search',
  'patient_message',
  'two_factor_reenroll',
];

/**
 * Buckets that are never allowed to run unlimited (owner decision D2). A
 * protected bucket guards a per-user write path (booking tables, the desk's
 * account-link route), a route that can reach a paid model, or a route where
 * codes can be guessed (`two_factor_reenroll`): when no counter at all can be consulted — Redis down
 * *and* the in-memory fallback unable to enforce — the request is refused
 * 503 `rate_limit_unavailable`, not let through. Every other bucket (the
 * address-keyed `auth` routes) fails open on a *total* outage
 * only, so sign-in stays available (see `rate-limit.guard.ts`).
 */
export const PROTECTED_BUCKETS: readonly RateLimitBucket[] = [
  ...PATIENT_BOOKING_BUCKETS,
  'account_link',
  ...AI_BUCKETS,
  'patient_directory_search',
  'patient_message',
  'two_factor_reenroll',
];

export interface RateLimitHit {
  /** Requests counted in the current window, this one included. */
  readonly count: number;
  /** Seconds until the window resets. */
  readonly resetSeconds: number;
}

/**
 * A primary counter store (Redis). Resolves `null` when it is unavailable,
 * so the caller decides what an outage means rather than receiving an
 * exception. Not what the guards use — see {@link RateLimiter}.
 */
export interface CounterStore {
  hit(key: string, windowSeconds: number): Promise<RateLimitHit | null>;
}

/**
 * What a count resolves to. `source` says which store answered: `redis`
 * (shared by every instance) or `memory` (this instance only); `unavailable`
 * means neither could count, and the guard applies the bucket's policy.
 */
export type RateLimitResult =
  | { readonly source: 'redis' | 'memory'; readonly hit: RateLimitHit }
  | { readonly source: 'unavailable' };

/** The port the guards use: Redis first, per-instance memory behind it. */
export interface RateLimiter {
  /** Counts one request of `subject` against `bucket` in a fixed window. */
  hit(bucket: RateLimitBucket, subject: string, windowSeconds: number): Promise<RateLimitResult>;
}
