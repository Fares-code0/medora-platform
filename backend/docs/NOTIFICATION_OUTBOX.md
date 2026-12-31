# Notification outbox: delivery guarantee (#270)

How a committed `domain_events` row becomes notifications, and what is guaranteed.
Code: `src/modules/notifications/repositories/domain-event.repository.ts`,
`src/modules/notifications/services/notification-dispatch.service.ts`,
`src/modules/notifications/services/notification.jobs.ts`.
Tests: `test/notification-outbox-at-least-once.e2e-spec.ts`,
`src/modules/notifications/services/notification-dispatch.spec.ts`,
`src/modules/notifications/services/notification.jobs.spec.ts`,
`test/notification-fanout.e2e-spec.ts`, `test/outbox-last-error-masking.e2e-spec.ts`.

No schema change was made. The design uses only the existing columns:
`status` (CHECK `pending | delivered | failed`), `attempts`, `delivered_at`, `last_error`.

## Lifecycle

1. **Publish.** `PrismaOutbox.publishWithin(tx, …)` inserts the event inside the
   transaction that commits the fact it announces (M19.1). A rolled-back write leaves
   no event. `dedupe_key` collapses a republished event.
2. **Claim an attempt.** The `notifications.event-drain` job (every minute, 60 s timeout,
   `system` RLS scope) calls `drain()`. `claimNext` takes the next unlocked `pending` row
   (`FOR UPDATE SKIP LOCKED`, ordered by `attempts` then `created_at`) and increments
   `attempts` in a statement that commits on its own. The row **stays `pending`**.
   If the row has already used `OUTBOX_MAX_ATTEMPTS` (5) attempts, the claim moves it to
   `failed` with a fixed `last_error` instead (see "Crash loops" below).
3. **Resolve.** The audience, recipients and channel preferences are read outside any
   transaction. These are reads only.
4. **Fan out + mark delivered, in one transaction.** The dispatcher locks the row again
   (`FOR UPDATE SKIP LOCKED`), re-checks `status = 'pending'`, inserts every
   notification and its delivery rows, and sets `delivered`. All of this commits together
   or not at all. The transaction timeout is 20 s.
5. **After commit.** The recipients' badge cache is invalidated. `CacheService.invalidate`
   never throws, so a cache fault can leave a badge stale for its TTL but cannot undeliver
   an event.
6. **On failure.** The transaction rolls back, so no notification survives.
   `recordAttemptFailure` then stores the masked error (#55: `maskLoggedText(
   sanitizeDeadLetterError(…))`). The row stays `pending` while attempts remain, or moves to
   `failed` on the last allowed attempt. The update is guarded on `status = 'pending'`, so
   it never overwrites a row that another drain delivered in the meantime.
7. **Per-channel sending** is a separate job (`notifications.delivery-run`,
   `notification-delivery.service.ts`). It has its own lease, retry and maximum: see
   "Per-channel sending" below.

An event with no rule (`UNSOURCED_TOPICS`) is marked `delivered` and gets no fan-out.
That behaviour is unchanged.

## The guarantee

| Property | Guarantee |
|---|---|
| An event whose fan-out did not complete (crash, deploy, job timeout, DB error) | **At-least-once attempt.** It stays `pending` and is retried by a later run, up to 5 attempts. |
| Notifications per (event, recipient) | **Exactly once when the fan-out commits; none when it doesn't.** The notification rows and the `delivered` flip are one transaction, so a retry never finds a partial fan-out. |
| Concurrent drains (several replicas) | **No duplicate.** Only the holder of the row lock writes. Another drain skips the locked row, or finds it no longer `pending` and writes nothing. |
| Retry spacing | **About 1 minute** (the job interval). A run attempts each event at most once. The drain job has a single-attempt retry policy (`DRAIN_RETRY`), so a run that fails or times out as a whole is not re-run within its slot: the next tick is the retry. No backoff is stored, because there is no `next_attempt_at` column. |
| Ordering | Fresh events (`attempts = 0`) go before retried ones, so a failing event cannot starve new alerts. Within one attempt count, the oldest goes first. |
| Dead letter | `status = 'failed'`, masked `last_error`, an error log line (below), and the counts `deadLettered` / `criticalDeadLettered` in the job outcome. |
| Per-channel external send (email, push) | At-least-once, by `notification-delivery.service.ts`: see "Per-channel sending". |

### Crash loops

The attempt is counted **before** the fan-out, in its own commit. So an event that kills
the process, or overruns the job timeout, uses up its attempts even though no `catch`
ever runs. After 5 such attempts, the next claim dead-letters it with this `last_error`:
`Fan-out did not complete within the maximum attempts (process exit or job timeout on every attempt)`.
A timed-out run's statements are refused once its abort signal fires (F-14). Its
transaction therefore rolls back, and `drain()` stops claiming. This holds only with
`DATABASE_TENANT_CONTEXT=true`, which is required in staging and production
(`src/config/env.schema.ts`): the refusal lives in the tenant-context adapter
(`src/shared/database/tenant-context.adapter.ts`), which `prisma.service.ts` installs
only under that flag. The flag defaults to `false` (development and most e2e runs). There,
an abandoned run is not stopped: it finishes the event in hand, which commits or rolls
back as one transaction (still atomic and duplicate-free), and `drain()` stops claiming
at its next abort check.

### Residual risks

- **No durable dedupe key on `notifications`.** "Exactly once per recipient" rests on the
  row lock plus the atomic commit. It does not rest on a unique key. If a future change
  wrote notifications outside the event's transaction, duplicates would become possible
  again. The Database request below would make this structural.
- **Commit acknowledgement lost.** If the `COMMIT` reaches the database but the client
  never hears back, the event is already `delivered`, and nothing is duplicated. The
  failure record finds the row no longer `pending` and returns `superseded`. That run's
  outcome does not count it as `failed`, `retried` or `deadLettered`
  (`test/notification-outbox-lost-commit-ack.e2e-spec.ts`).
- **A small window between claim and lock.** Two drains can both spend an attempt on the
  same row: drain B's claim can land after drain A's claim commits but before A's
  transaction locks the row. Only one of them writes, so no duplicate results. However,
  `attempts` can over-count by one. In the worst case, an event that was already on its
  last attempt is dead-lettered by the other drain's claim and never gets that attempt.
  It is then visible as `failed`, and an operator can requeue it.
- **The retry window is short.** Five attempts a minute apart cover a deploy or a failover
  of a few minutes. A longer database outage stops the claim too, so attempts are not
  spent while the database is down. An outage of a dependency the fan-out reads is
  different: there, attempts are spent. A longer backoff needs a column (below).
- **Rows already `failed` before this change** were dead-lettered after a single attempt,
  under the old at-most-once code. They are not requeued automatically.

## Per-channel sending

`notifications.delivery-run` (every minute, 120 s timeout) works on
`notification_deliveries`, one row at a time: claim, send, record, then the next.

- **Order.** Critical notices first, then the oldest. The order is decided again for every
  row, so a critical notice raised during a run is the next one sent.
- **An attempt is spent only on an email that is tried** (one exception: the job's time limit is reached while a claim is waiting on the database). The claim counts the attempt, and
  only the row about to be sent is claimed. A row the run does not reach keeps its count.
- **When a run stops.** After 50 rows, when nothing is due, when the job's stop signal fires,
  or 85 s after the start (`DELIVERY_CLAIM_WINDOW_MS`). The last 35 s of the job are for the
  send in hand: 30 s, the limit for a relay that has not taken the message, plus 5 s to record.
- **Once per run.** A row is tried at most once per run, so the oldest failing email cannot
  come round again before the emails behind it were tried.
- **Retry.** Five attempts (`DELIVERY_MAX_ATTEMPTS`), 30 s after the first and doubling after
  that, up to 30 min. Then the row is `failed`.
- **Several workers.** `FOR UPDATE SKIP LOCKED` gives each row to one of them.
- **Crash.** A worker that dies after a claim leaves that one row `sending`. It is claimed
  again after 10 minutes (`DELIVERY_LEASE_SECONDS`), and its attempt stays spent.
- **Quiet hours.** A held email is released, or skipped with a reason (`account-inactive` for a
  closed or suspended account), before the first claim, and costs no attempt.
- **Closed accounts.** The account is read with each claim: an email or push for a deleted, deactivated
  or suspended account is `skipped` with `account-inactive`, first try or retry. A locked account still gets it.
- **A row deleted during its own send** has no outcome to record: it is logged, and the run goes on.

**An email can still arrive twice.** Once the relay has the whole message, its answer may take
up to 120 s, as long as the job itself. If the job ends first, or the worker dies in that
moment, nobody knows whether the message was accepted, so it is sent again after the lease.
This concerns the one email in hand, never the emails still waiting. For the same reason a
relay that takes every message and never answers lets each run handle only one or a few emails.

## Observability

- Dead letter log line (`NotificationDispatch`, level error). It carries `topic`,
  `eventId` (row uuid), `attempts`, `reason` (`attempts-exhausted` |
  `last-attempt-failed`), `critical` and `alert`. It never carries the payload or the
  error text. `alert` is `notification-outbox-critical-dead-letter` for
  `lab_result.critical`, `lab_order.critical_released` (any topic naming `critical`, or a
  critical-priority rule), and `notification-outbox-dead-letter` otherwise. The critical
  message reads "CRITICAL notification event dead-lettered: a critical alert was NOT
  delivered". Route alerts on the `alert` field.
- A retried attempt logs a warning with `topic`, `eventId` and `attempt`.
- The job outcome (admin jobs screen, `lastOutcome`) reports `claimed`,
  `notificationsCreated`, `skippedNoRule`, `failed`, `retried`, `deadLettered` and
  `criticalDeadLettered`. `failed` is `retried` plus the fan-outs dead-lettered on their
  last attempt. These counters are process-local, like every job metric.
- No Prometheus counter was added. `shared/metrics` has no outbox family, and adding one
  is outside this module.

## Operator runbook: inspect and requeue

There is **no admin API or screen** for `domain_events`. RLS lets only the `system` scope
read and update the table (`domain_events_relay*` policies), so these statements need a
maintenance session. Use a role that bypasses RLS, or set the signed system context.

```sql
-- Dead letters, newest first (no payload: it carries patient handles).
SELECT id, topic, attempts, last_error, created_at
FROM domain_events WHERE status = 'failed' ORDER BY created_at DESC LIMIT 50;

-- Requeue one event after the cause is fixed: the next drain attempts it again.
UPDATE domain_events SET status = 'pending', attempts = 0, last_error = NULL
WHERE id = '<uuid>' AND status = 'failed';
```

Requeueing a `failed` row is safe. A dead-lettered fan-out committed nothing, so the
retry cannot duplicate a notification. **Never requeue a `delivered` row**: that would
notify everyone again.

## Database request (optional hardening, not required for the guarantee above)

1. `notifications.source_event_id uuid NULL REFERENCES domain_events(id)` with a unique
   index on `(source_event_id, recipient_id)` (partial: `WHERE source_event_id IS NOT
   NULL`). This makes the dedupe per (event, recipient) structural. The fan-out could then
   use `ON CONFLICT DO NOTHING`, and a future non-transactional fan-out would stay
   idempotent.
2. `domain_events.next_attempt_at timestamptz NULL`, with the claim filtering on
   `next_attempt_at IS NULL OR next_attempt_at <= now()`. This gives a real exponential
   backoff and a longer retry window, for example 5 attempts over about 30 minutes.
3. Optionally, `domain_events.claimed_at timestamptz NULL`. It is for diagnostics only.
   The row lock already serves as the lease.

No change to the `status` CHECK is needed.
