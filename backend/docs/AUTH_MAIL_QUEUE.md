# Account mails outside the request (#537)

Code: `src/modules/auth/services/auth-mail-queue.service.ts`. Tests: `test/auth-mail-queue.e2e-spec.ts`.

**Status: built, off.** `AUTH_MAIL_QUEUE_ENABLED=false` is the default, and requests then send these
mails themselves, as before. It stays off until Security approves the rules below.

## What changes when it is on

| Mail | Requested by |
|---|---|
| Verification link | `POST /auth/register`, `POST /auth/verification/resend` |
| Password-reset link | `POST /auth/forgot-password` |
| Administrator invitation | `POST /auth/admin-invitations` |
| Notice that a recovery code was used | `POST /auth/otp/recovery` |

The request stores one `domain_events` row (topic `auth.mail_requested`) and answers. The job
`auth.mail-run` sends it, within about a minute. Response bodies do not change, and the only new
status is the 503 below. The `admin:bootstrap` command still sends its own mail.

One worker sends one mail at a time for up to 85 seconds of a run, so a relay that needs 3 seconds
for a mail gets through about 28 in a run (calculated, not measured); the rest waits for the next run.

## Rules

- **Stored:** the kind of mail and the id of the account or invitation. No link, code, address or
  text. The worker creates the one-time token when it sends, and only its hash is stored.
- **Any address, the same work:** resend and forgot-password look the address up and store one row,
  with an empty id when there is no account. The worker deletes that row.
- **A row that cannot be stored:** both routes answer 503 `service_unavailable` with
  `Retry-After: 2`, and the error is logged without the address. Every address goes through the same insert, so the answer says nothing
  about an account; a 202 would promise a mail that nobody will send. A sign-in with a recovery code
  still succeeds: only its notice is lost, with the same log line.
- **Saved together:** a registration or invitation and its request are one transaction.
- **One send, never two:** the transaction that creates the link also marks the row `failed`; then the
  relay is contacted, and `delivered` is written after it. A relay that refuses, or cannot be reached,
  has been contacted. If the process stops after that transaction, the row says so and the mail is not
  sent again. The user asks for a new one.
- **An error before that loses nothing:** the link and the mark are undone together and the row stays
  `pending`. The same holds for a worker that stops there. A later run tries again, at the earliest 50
  seconds after the attempt began, so one or two minutes later. After 5 attempts in all the row is
  `failed`. A worker that wakes up after another one took its request sends nothing.
- **Cooldown:** one link per account and kind in 30 seconds, checked when sending, one worker at a time
  for each account. It counts from the last link that was created, also when the mail server refused
  that mail. A second request handled in the same run is then skipped, so the user has to ask again.
- **Lifetime:** unchanged (verification 24 hours, reset 1 hour, invitation 7 days). The first two are
  counted from the send; the invitation's end date is set when it is created. A request that waited
  longer than its link would have lasted is not sent.
- **An older link** keeps working until it is used or expires, as before.
- The notification drain never takes these rows.

## For Security to approve

1. One send and no automatic second one.
2. The lifetimes above, counted from the send.
3. An older link stays valid when a new one is sent.
4. **Pending approval:** up to 5 attempts, at least 50 seconds apart, while nothing has reached the
   relay. These are technical values (`AUTH_MAIL_MAX_ATTEMPTS`, `RETRY_DELAY_SECONDS`), not a decision
   of Security.

## Turning it on

1. Every instance runs a version that has this feature. An older notification drain would mark the rows
   as delivered without sending them.
2. At least one instance runs with `JOBS_ENABLED=true`.
3. Set `AUTH_MAIL_QUEUE_ENABLED=true` on every instance and restart.

Turning it off again loses nothing: the job still sends what is waiting. Mails that were not sent:

```sql
SELECT id, created_at, last_error FROM domain_events
WHERE topic = 'auth.mail_requested' AND status = 'failed' ORDER BY created_at DESC;
```
