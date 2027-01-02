# Notification outbox: delivery guarantee (#270)

How a committed `domain_events` row becomes notifications, and what is guaranteed.
Code: `src/modules/notifications/repositories/domain-event.repository.ts`,
`src/modules/notifications/services/notification-dispatch.service.ts`,
`src/modules/notifications/services/notification.jobs.ts`.
Tests: `test/notification-outbox-at-least-once.e2e-spec.ts`,
`src/modules/notifications/services/notification-dispatch.spec.ts`,
`src/modules/notifications/services/notification.jobs.spec.ts`,
`test/notification-fanout.e2e-spec.ts`, `test/outbox-last-error-masking.e2e-spec.ts`.

Columns used: `status` (CHECK `pending | delivered | failed`), `attempts`, `delivered_at`,
`last_error`, and since migration `20261231030000` (#335) `next_attempt_at` and
`notifications.source_event_id`.

## Lifecycle

1. **Publish.** `PrismaOutbox.publishWithin(tx, …)` inserts the event inside the
   transaction that commits the fact it announces (M19.1). A rolled-back write leaves
   no event. `dedupe_key` collapses a republished event.
2. **Claim an attempt.** The `notifications.event-drain` job (every minute, 60 s timeout,
   `system` RLS scope) calls `drain()`. `claimNext` takes the next unlocked `pending` row
   (`FOR UPDATE SKIP LOCKED`, the daily summary last, then by `attempts`, a critical lab result first, then `created_at`) whose
   `next_attempt_at` is empty or past. It increments `attempts` and stores the next
   `next_attempt_at` in a statement that commits on its own. The row **stays `pending`**.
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

## Critical laboratory results (ADR-065)

`lab_result.critical` has its own audience, decided when the event is fanned out:

- **Every doctor treating the patient now** at the hospital of the order, not the doctor who ordered the test. The rule is
  the one of the care team (`shared/authz/live-care-assignment.ts`), with `labs.review`.
- **No available doctor:** also the Hospital Admins of that hospital, with a notice that names the order and nothing
  clinical. A doctor on vacation is told but does not count as available.
- **Nobody available, and nobody left to tell:** the fan-out fails. It is retried and ends in the critical dead letter. It is
  never `delivered` to nobody. When only a doctor on vacation could be told, that event is delivered, and the alarm follows with
  the next one.
- **Nobody available and no Hospital Admin:** also one `hospital.staffing_escalated` per hospital and UTC day, for the Platform
  Admins. It is an event of its own, so the alarm above does not depend on it. Its notice has the hospital's name and the problem,
  and no patient, order or link.
- The audit event `lab_result.critical_alert_sent` names the ordering doctor and every recipient, in the same transaction.

`notifications.critical-lab-reraise` (every 5 minutes, at most 100 events) publishes the event again while a critical value is
unreviewed:

- **for a doctor** who treats the patient today and has no notice since that value was entered. One who is available again after
  an administrator was asked is told once more, and so is one whose email or push was held back (`left-hospital`,
  `assignment-ended`, `account-inactive`) with nothing sent;
- **for a Hospital Admin** when no doctor is available and they have no notice yet, or none since the value or since the last
  notice to a doctor;
- **as an alarm** once a day while nobody is available.

Within one run, those who were not told come first, then the alarms. The same job runs right after a Hospital Admin assigns a
treating doctor or ends that (`POST /patients/:patientId/treating-doctors`), so that an open result does not wait for the schedule.

`notifications.critical-lab-summary` (every 15 minutes) publishes one `hospital.lab_review_summary` per hospital and calendar day,
from 08:00 on the hospital's clock. It goes to the Hospital Admins in office when it is sent, with the numbers of that moment, and
takes the place of a daily reminder for each result. The key is the hospital and the day, so a second run or replica publishes
nothing. Only after an event that told nobody does the same day get another (`…:2`, `…:3`), and the notice to the platform
(`hospital.staffing_escalated`, per UTC day) follows the same rule. With nothing open by then, after its day, or when another try of
the day has arrived, it is delivered to nobody. It is filed as `lab_result.critical_summary_sent`, and the notice to the
platform as `hospital.staffing_escalated`.

It writes to those people only. A value entered after a review counts as unreviewed here. The banner and the action
queue show it again as well. The review itself stays as it is: whether the value reopens it is the Clinical Lead's decision (**PENDING CLINICAL APPROVAL**).
An event that failed is published again the next hour.

A notice of a hospital is shown, counted and sent only while its recipient works there. A delivery stopped by that rule is
`skipped` with `left-hospital`. A reported record issue (`medical_record.issue_reported`) carries the hospital of the record for
its Hospital Admins. A notice that carries no hospital stays with its recipient: what a Platform Admin is told, what is about an
account or a doctor's licence, and notices from before the hospital column was filled.

**A critical result is sent to a doctor only while they treat the patient** at the hospital of the order. A delivery that is still
waiting when the assignment ends is `skipped` with `assignment-ended`, and the notice stays in the feed. It does not apply to the
notice that asks a Hospital Admin for a doctor, nor to one to the patient.

**A notice about an appointment goes to the doctor who has it when the notice is made**, and not to the one the event names. A move that was
overtaken by another tells nobody. When that doctor no longer works at the hospital, or their account is suspended or closed, a new booking, a move and a request to
reschedule go to whoever can assign another doctor there (the reception, or else the Hospital Admin); while there is nobody, the event is
tried again and ends as a dead letter with an alarm. An email still waiting for a doctor who has handed the appointment over is `skipped` with
`appointment-reassigned`. What a former doctor was told before stays in their feed, and names the appointment only. Tests: `notification-current-recipient.e2e-spec.ts`.

**When a doctor leaves** (the employment ends, or a transfer), reception gets one `hospital.doctor_departed`, not one notice per
appointment. The event is written in the same transaction as the departure, keyed by the employment. Its notice has the number of
unfinished appointments and lists every one by reference, time and status, including those whose time has passed; it names no
patient. Bookings are refused once the employment has ended, so none is added after the list is made. It goes to the reception that can
reassign, or else to the Hospital Admins, in the feed and by email; while there is nobody it is tried again and ends as a dead letter. Only a push message is
shortened. It is filed as `hospital.doctor_departure_notified`. Suspending an account is not a departure and sends nothing, and
neither do departures from before this release. Tests: `doctor-departure-notice.e2e-spec.ts`.

**A critical email that is given up** is in the log (`notification-email-critical-given-up`) and, since that is not kept, on the audit trail as
`notification.critical_email_given_up`.

This path is interim. Who is on it, how fast, and who covers out of hours need clinical approval (ADR-061 item 26).

Code: `critical-lab-routing.service.ts`, `hospital-escalation.service.ts`, `critical-lab-recipient.repository.ts`. Tests:
`test/critical-lab-alerts.e2e-spec.ts`, `test/treating-doctors.e2e-spec.ts`.

## The guarantee

| Property | Guarantee |
|---|---|
| An event whose fan-out did not complete (crash, deploy, job timeout, DB error) | **At-least-once attempt.** It stays `pending` and is retried by a later run, up to 5 attempts. |
| Notifications per (event, recipient) | **Exactly once when the fan-out commits; none when it doesn't.** The notification rows and the `delivered` flip are one transaction, so a retry never finds a partial fan-out. A unique index on (`source_event_id`, `recipient_id`) holds the same rule on the rows, so an event that is processed twice notifies nobody twice. |
| Concurrent drains (several replicas) | **No duplicate.** Only the holder of the row lock writes. Another drain skips the locked row, or finds it no longer `pending` and writes nothing. |
| Retry spacing | **About 1 minute** (the job interval). A run attempts each event at most once. The drain job has a single-attempt retry policy (`DRAIN_RETRY`), so a run that fails or times out as a whole is not re-run within its slot: the next tick is the retry. The stored wait is 20 s (`OUTBOX_RETRY_DELAY_SECONDS`), below the interval, so it normally does not change the spacing. An event claimed more than about 40 s into a run waits one more tick, so about two minutes. |
| Ordering | Fresh events (`attempts = 0`) go before retried ones, so a failing event cannot starve new alerts. Within one attempt count a critical lab result goes first (`lab_result.critical`, ADR-065), then the oldest. |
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

- **Older rows.** A notification written before migration `20261231030000` has no
  `source_event_id`, so an event delivered before it is not protected by the unique index.
- **Two versions during a deploy.** An application version from before that migration can drain
  beside the new one: both lock the event row and re-check `pending`, so one of them delivers it.
  What the older version writes does not name its event, so the previous point applies to it too.
- **A slow read of the recipients.** They are read before the fan-out transaction. If that takes
  longer than `OUTBOX_RETRY_DELAY_SECONDS` on the last allowed attempt, another drain can
  dead-letter the event in the meantime. It is then `failed`, logged and counted like any dead
  letter, nobody was notified, and the requeue below applies.
- **Commit acknowledgement lost.** If the `COMMIT` reaches the database but the client
  never hears back, the event is already `delivered`, and nothing is duplicated. The
  failure record finds the row no longer `pending` and returns `superseded`. That run's
  outcome does not count it as `failed`, `retried` or `deadLettered`
  (`test/notification-outbox-lost-commit-ack.e2e-spec.ts`).
- **The retry window is short.** Five attempts a minute apart cover a deploy or a failover
  of a few minutes. A longer database outage stops the claim too, so attempts are not
  spent while the database is down. An outage of a dependency the fan-out reads is
  different: there, attempts are spent. Longer waits need only another value for
  `OUTBOX_RETRY_DELAY_SECONDS`; for critical alerts that is a clinical and operational decision (#270).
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
  `eventId` (row uuid), `attempts`, `failureReason` (`attempts-exhausted` |
  `last-attempt-failed`), `critical` and `alert`. It never carries the payload or the
  error text. `alert` is `notification-outbox-critical-dead-letter` for
  `lab_result.critical`, `lab_order.critical_released` (any topic naming `critical`, or a
  critical-priority rule), and `notification-outbox-dead-letter` otherwise. The critical
  message reads "CRITICAL notification event dead-lettered: a critical alert was NOT
  delivered". Route alerts on the `alert` field.
- A retried attempt logs a warning with `topic`, `eventId` and `attempt`.
- An email that used its five attempts is given up, and nothing sends it again. With the waits
  between them that is about 8 to 11 minutes after the first attempt. For a critical notice the
  line is an error with `alert` = `notification-email-critical-given-up`, otherwise a warning with
  `notification-email-given-up`. Both carry the `deliveryId` and no address. The notice in the
  application is not affected.
- The outcome of `notifications.delivery-run` counts the emails that wait for another attempt as
  `retried`. `sent` counts notices in the application as well as emails.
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
UPDATE domain_events SET status = 'pending', attempts = 0, last_error = NULL, next_attempt_at = NULL
WHERE id = '<uuid>' AND status = 'failed';
```

Requeueing a `failed` row is safe. A dead-lettered fan-out committed nothing, so the
retry cannot duplicate a notification.

Requeueing a `delivered` row (set `delivered_at = NULL` too) notifies only recipients who have
no notification from that event yet. **Do not do it for an event delivered before migration
`20261231030000`**: its notifications do not name the event, so everyone would be notified again.
A recipient whose notification was deleted since would also be notified again.

## The database's part (#335)

- `notifications.source_event_id` names the event. Only the `system` scope may set it (a
  restrictive policy), and a trigger keeps it unchanged. Deleting the event sets it to NULL and
  keeps the notification.
- `notifications_source_event_recipient_key` is unique on (`source_event_id`, `recipient_id`).
  The fan-out inserts with `ON CONFLICT DO NOTHING` and writes no delivery rows for a recipient
  who is skipped.
- `domain_events_pending_claim_idx` finds the pending rows, by attempts; the claim sorts those of the lowest count.
- Rollback: deploy a build that does not use the columns, then run
  `prisma/rollbacks/20261231030000_outbox_source_event_next_attempt.down.sql`.
