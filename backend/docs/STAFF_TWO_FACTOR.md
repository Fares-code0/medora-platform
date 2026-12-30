# Mandatory two-factor for staff (OD-004, #404)

Off until the owner's start date is configured. Rule source: ADR-035 §7.

## The rule

| | |
|---|---|
| Who | Every role except `patient`, custom roles included |
| Setting | `SECURITY_STAFF_TWO_FACTOR_START`: a date and time with an offset. Unset or empty means nothing changes. Any other value stops the server from starting |
| Deadline | The later of the start date and `users.created_at`, plus 14 days |
| From the deadline | `POST /auth/login` and `POST /auth/refresh` answer **403 `two_factor_required`** until the account enrols. The refused refresh also ends its session |
| From the start date | Staff can no longer turn two-factor off (403), as administrators already cannot |
| Administrators | Unchanged: no grace period, no session without a factor, enrolment through the invitation |
| Patients | Never affected |

An access token issued just before the deadline works until it expires (15 minutes at most).

**The deadline cannot be moved** by the user or by role, status, password, hospital or employment
changes: nothing in the application updates `users.created_at`, and the start date is not in any
settings panel. An account that was a patient before it became staff is measured from its
creation, because the moment it became staff is not stored in a column. Its grace period can be
shorter than 14 days, or already over. It can still enrol, so it is not locked out.

## Enrolling

- **During the grace period:** as today, `POST /me/2fa/setup` then `/me/2fa/enable`.
- **After it**, without a session (both routes public, `auth` rate limit):
  1. `POST /auth/2fa/setup` `{ email, password }` → `{ otpauthUrl, secret, recoveryCodes, enrolmentToken }`.
     The password check is sign-in's own: same lockout, history and refusals.
  2. `POST /auth/2fa/enable` `{ enrolmentToken, code }` → 204. The token lasts 10 minutes and ends
     when setup is run again or the password changes.
  3. Sign in normally, with the password and a code.

  | Answer | Meaning |
  |---|---|
  | 401 `invalid_credentials` / 429 `rate_limited` / 403 `email_unverified`, `account_inactive` | As at sign-in |
  | 403 `two_factor_required` | An administrator: use the invitation |
  | 409 `conflict` | The account is not past a deadline, or is already enrolled: sign in |
  | 401 `token_invalid` / `otp_invalid` | Start again / wrong code |
  | 404 | No start date is configured |

Only the authenticator app and recovery codes exist. SMS delivery is a stub and is not offered.

## The countdown

`GET /me/2fa` gains an optional `enrolment: { deadline, daysRemaining }`. It is present only for an
unenrolled staff account while a start date is configured, including before that date.
`daysRemaining` is rounded up: 1 on the last day.

## What is recorded

| Event | Where |
|---|---|
| Refused sign-in | `login_events`, `two_factor_required` |
| Refused refresh | audit `auth.refresh_refused_two_factor` |
| Enrolment | audit `auth.two_factor_setup`, `auth.two_factor_enable` (`atSignIn: true` when done without a session) |
| Policy in force | audit `auth.staff_two_factor_configured`, with the date, each time a process starts with one |

## Activation (owner's step)

1. The web enrolment screens and countdown are live. Without them, staff past the deadline cannot
   enrol from the browser.
2. Staff without a phone have a supported authenticator. This is still an open owner decision.
3. The owner announces one date.
4. DevOps sets `SECURITY_STAFF_TWO_FACTOR_START` to it on every instance and restarts them. Set it
   before the date, so the countdown shows in advance.
5. Check that the audit row names the announced date.

To postpone or withdraw it, change or empty the value and restart.
