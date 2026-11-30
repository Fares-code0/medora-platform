# Identity table protection (D-02)

Migration: `backend/prisma/migrations/20261128120000_identity_table_protection`.
Tests: `backend/test/db-identity-protection.e2e-spec.ts` (restricted runtime role).

Before this migration none of the identity, login or account tables had Row-Level
Security. The runtime role, with any tenant context or none, could read every
password hash, plant or revoke any session and promote any account to `admin`
(database security audit 2026-11-28, F-02).

RLS here protects against application bugs and injected SQL under a context the
attacker did not choose. While the tenant context is unsigned (F-01), an attacker
with arbitrary SQL can still claim `system`; the signed context (WS-A) closes that.

## How the application reaches these tables

| Path | Context it runs under |
| --- | --- |
| Login, refresh rotation, 2FA challenge and recovery code, password reset, email verification and resend, registration, admin invitation accept and activate, admin bootstrap | `system`: `runAsSystem` inside the auth services (`*AsSystem` methods). These flows run before any caller is known, and they decide who the caller is. |
| Access-token guard (session liveness and ownership), logout, session start, revoke-all for one account | `self` as the verified token subject or the account itself. Own rows only. |
| Retention sweep of lapsed refresh successors (job and fallback timer), lookup by refresh token, single-session revoke | `system`. |
| `/me/*`, 2FA setup, step-up, own sessions, devices, settings, preferences | The request context, which always carries `app.user_id`. Own rows only. |
| Platform user administration, permission matrix, per-user overrides, invitations, API keys | `platform`. |
| Hospital staffing: end an employment, revoke a staff member's sessions, bump their authz version | `hospital`, for that hospital's own staff only. |
| Permission resolution, tenant resolution, jobs | `system` (unchanged). |

## Classification and protection, table by table

| Table | Class | Read | Write | Why |
| --- | --- | --- | --- | --- |
| `users` | Global identity | system and platform: everyone. Otherwise yourself, Platform Admins, the people you share a conversation with. A hospital sees its staff (any time), its patients (a Hospital Medical Record there), and the people on a controlled-access request toward it or on its own requests. A patient sees the staff of its hospitals. No context: nobody. | INSERT and DELETE: system only. UPDATE: system, platform, yourself, or a hospital for its own staff. A trigger (`users_privileged_columns_guard`) allows `role_id`, `status`, `deleted_at`, `email`, `email_verified_at`, `public_id` and consent timestamps to change only under system or platform. A hospital touching a staff member's row may only bump `authz_version`. | Directory projections need names. Authorization columns need explicit administration. |
| `user_credentials` | Security-sensitive per account | system or the account itself | UPDATE: system or yourself. INSERT and DELETE: system only. | Platform and hospitals never read a password hash or a TOTP secret. |
| `sessions` | Security-sensitive per account | system, platform, yourself, or a hospital for its own staff | INSERT: system or yourself. UPDATE (revoke): as for read. DELETE: system only. | Administration revokes sessions on role or status changes and ended employments. |
| `verification_tokens`, `otp_codes`, `trusted_devices` | Security-sensitive per account | system or the account itself | Same | Token hashes, one-time codes and push tokens are the account's own. |
| `patient_account_link_codes` | Security-sensitive per account | system or the account itself. **Interim:** a hospital scope also reads unexpired codes. | system or the account. **Interim:** a hospital may mark a live code used, and nothing else (trigger). | ADR-048 redemption reads the code by hash in the reception's own transaction. This should move behind a definer function, after which the interim policies are dropped. |
| `user_settings`, `user_interface_preferences`, `notification_preferences`, `ai_user_settings`, `user_integrations` | User-owned | system or the account itself | Same | The notification dispatcher (system) reads recipients' preferences. |
| `login_events` | Account history | system, platform, the account | INSERT: system or the account. UPDATE and DELETE: system only. | Failed sign-ins with no user run under system. |
| `user_activity_log` | Account history | system, platform, the account | INSERT: any signed-in context (an emergency override notifies the target hospital's administrators). UPDATE and DELETE: system only. | No context means no write. |
| `roles` | Authorization reference | Any established context. Never with no context. | system and platform. A hospital may write its own custom roles (`is_system = false`, its `hospital_id`). | `users.role` is a required relation, so every context must resolve it. |
| `role_permissions` | Authorization reference | Any established context | system and platform. A hospital may write its own custom roles' rows. | Same reason as `roles`. |
| `permissions` | System-maintained catalogue | Any established context | system only | Seeded. |
| `permission_matrix_state` | System-maintained | Any established context | system and platform | The matrix editor is platform-only. |
| `user_permissions` | Authorization, per account | system, platform, the account | system and platform | Overrides are a platform operation (`@PlatformScope`). |
| `admin_invitations`, `api_keys` | Security-sensitive internal | system and platform | system and platform | They hold token and key hashes and the role an account will receive. |

Helpers (SECURITY DEFINER, `search_path = pg_catalog`, revoked from PUBLIC,
granted to the roles that hold `app_rls.scope()`): `app_rls.identity_staff_of_hospital`,
`app_rls.identity_user_visible`, `app_rls.identity_user_manageable` and
`app_rls.identity_custom_role_of_current_hospital`. Policies read context through
scalar sub-selects, so each helper is evaluated once per statement.

Six trigger functions that maintain identity rows on another table's behalf are now
SECURITY DEFINER with a pinned search path: the three authz-version bumps, the
role-change session revocation, and the two platform-admin-grant invariants. As
invokers under RLS they would silently act only on the rows the caller can see.

## Not covered here (follow-ups)

- `staff_members`, `doctors`, `admin_profiles` and `doctor_verification_documents` are
  people data in `04-people` / `05-patients` and are not owned by this change.
  They still have no RLS.
- `platform_settings` and `platform_integrations` still have no RLS. Integration config
  is envelope-encrypted.
- `app_rls.notification_exists` and `app_rls.conversation_has_no_participants` remain
  EXECUTE-able existence oracles. Ids are UUIDv4, so guessing is impractical.
- Operator CLIs (envelope re-encryption, bootstrap) are expected to run as the owner
  or under system. `AdminBootstrapService.issue` now wraps itself in system.
