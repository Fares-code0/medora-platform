# Mandatory two-factor for staff (OD-004, #404)

Off until the owner's start date is configured. Rule source: ADR-035 §7.

## The rule

| | |
|---|---|
| Who | Every role except `patient` and `admin`, custom roles included |
| Setting | `SECURITY_STAFF_TWO_FACTOR_START`: a date and time with an offset. Unset or empty means nothing changes. Any other value stops the server from starting |
| Deadline | The later of the start date and the account's activation, plus 14 days. Activation is `users.email_verified_at`, or `users.created_at` while that is null |
| From the deadline | `POST /auth/login` and `POST /auth/refresh` answer **403 `two_factor_required`** until the account enrols. The refused refresh also ends its session |
| From the start date | Staff can no longer turn two-factor off (403), as administrators already cannot |
| Administrators | Unchanged: no grace period, no countdown, refused at sign-in without a factor, enrolment through the invitation |
| Patients | Never affected |

An access token issued just before the deadline works until it expires (15 minutes at most).

**The deadline cannot be moved** by the user or by role, status, password, hospital or employment
changes: the application stamps `users.email_verified_at` once and never clears it, and the start
date is not in any settings panel.

**Activation is our reading, for Fares to confirm.** The owner decided on 2026-11-10 that the 14
days start at account activation. For a self-registered account we read that as the moment its
email address was verified, because nobody can sign in before it.

**A gap that needs a column.** An account that was a patient before it became staff is measured
from its activation as a patient, because the moment it became staff is not stored. Its grace
period can be shorter than 14 days, or already over. It can still enrol, so it is not locked out.
Closing the gap needs `users.staff_since timestamptz NULL` (Shamail).

### Together with "two-factor required for everyone"

That existing setting (`twoFactorRequired`) has no grace period: sign-in refuses every account
without a factor at once. While a start date is configured, unenrolled staff can then use the
enrolment routes below even inside their 14 days, and sign-in tells them to set up two-factor.
Patients and administrators get the same answers as before. With no start date, nothing changes.

## Enrolling

- **During the grace period:** as today, `POST /me/2fa/setup` then `/me/2fa/enable`.
- **When sign-in refuses them**, without a session (both routes public, `auth` rate limit):
  1. `POST /auth/2fa/setup` `{ email, password }` → `{ otpauthUrl, secret, recoveryCodes, enrolmentToken }`.
     The password check is sign-in's own: same lockout, history and refusals.
  2. `POST /auth/2fa/enable` `{ enrolmentToken, code }` → 204. The token lasts 10 minutes and ends
     when setup is run again or the password changes.
  3. Sign in normally, with the password and a code. Each code works once (#413), so this must be
     the next code the app shows, not the one from step 2.

  The account holder gets a mail that two-factor was turned on. It carries no link and no secret,
  and a mail failure does not affect the enrolment.

  | Answer | Meaning |
  |---|---|
  | 401 `invalid_credentials` / 429 `rate_limited` / 403 `email_unverified`, `account_inactive` | As at sign-in |
  | 403 `two_factor_required` | An administrator: use the invitation |
  | 409 `conflict` | Sign-in does not ask this account to enrol, or it is already enrolled: sign in |
  | 503 `service_unavailable` | The "required for everyone" setting cannot be read, as at sign-in |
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
| Refused enrolment after a right password | `login_events`, `two_factor_required` (administrator) or `enrolment_not_applicable` |
| Wrong code at `POST /auth/2fa/enable` | `login_events`, `otp_invalid`, or `rate_limited` once the account is locked |
| Refused refresh | audit `auth.refresh_refused_two_factor`, once per session ended |
| Enrolment | audit `auth.two_factor_setup`, `auth.two_factor_enable` (`atSignIn: true` when done without a session) |
| Policy in force | audit `auth.staff_two_factor_configured`, with the date, each time a process starts with one |

If two tabs refresh at the same moment as the refusal, the slower one can also leave an
`auth.refresh_replay_on_revoked_session` warning. It is not an attack when it sits next to
`auth.refresh_refused_two_factor` for the same session.

## Activation (owner's step)

1. **BLOCKING: an approved recovery route for a lost authenticator.** From the start date, staff
   cannot turn two-factor off, and replacing the authenticator needs a code from the old one. Someone
   who loses it has only the 10 recovery codes, each good for one sign-in, and is then locked out for
   good. The recovery process is not decided (C-1 in ADR-035 §7; the
   [design](../../docs/mfa-recovery/v1.2.1/MFA_RECOVERY_SECURITY_SPEC_v1.2.1.md) is not signed off).
   **Do not set the date until Fares and Security approve a recovery route and it works.**
2. The web enrolment screens and countdown are live. Without them, staff past the deadline cannot
   enrol from the browser.
3. Both clients handle a 403 `two_factor_required` from `POST /auth/refresh`. Today neither does:
   - web: `runRestore` (`frontend/src/api/endpoints/auth.ts`) and `AuthProvider` treat only a 401 as
     the end of a session;
   - patient app: `patient-app/src/features/auth/refresh-outcome.ts` treats a 403 as "no answer", and
     its comment says that the API never sends one. Patients never get this 403; the comment is out
     of date.
4. Staff without a phone have a supported authenticator. This is still an open owner decision.
5. Clinics can enrol at the pace the rate limit allows. The `auth` limit is 20 requests a minute per
   address, shared by everyone behind one clinic address. One enrolment and sign-in takes about 5,
   so about 4 people a minute. Ask staff to enrol during the 14 days, not all on the last morning.
6. The owner announces one date.
7. DevOps sets `SECURITY_STAFF_TWO_FACTOR_START` to it on every instance and restarts them. Set it
   before the date, so the countdown shows in advance.
8. Check that the audit row names the announced date.

To postpone or withdraw it, change or empty the value and restart.

## Questions for Security

- Until an account has enrolled, its password alone is enough to enrol it, with or without a
  session. That is how enrolment already worked. Is the password enough, or should enrolling also
  need proof of the email address?
- Enrolling from the settings page does not end the account's other sessions; enrolling without a
  session does. Should both end them?
