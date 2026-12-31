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
`auth.mail-run` sends it, within about a minute. No response body or status changes. The
`admin:bootstrap` command still sends its own mail.

## Rules

- **Stored:** the kind of mail and the id of the account or invitation. No link, code, address or
  text. The worker creates the one-time token when it sends, and only its hash is stored.
- **Any address, the same work:** resend and forgot-password look the address up and store one row,
  with an empty id when there is no account. The worker deletes that row.
- **Saved together:** a registration or invitation and its request are one transaction.
- **One attempt:** the row is marked `failed` before the send and `delivered` after it. If the process
  stops in between, the row says so and the mail is not sent again. The user asks for a new one.
- **Cooldown:** one link per account and kind in 30 seconds, checked when sending.
- **Lifetime:** unchanged (verification 24 hours, reset 1 hour, invitation 7 days). The first two are
  counted from the send; the invitation's end date is set when it is created. A request that waited
  longer than its link would have lasted is not sent.
- **An older link** keeps working until it is used or expires, as before.
- The notification drain never takes these rows.

## For Security to approve

1. One attempt and no automatic second one.
2. The lifetimes above, counted from the send.
3. An older link stays valid when a new one is sent.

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
