# JRN-100: Guest / Unauthenticated Visitor

## 1. Purpose and scope

Guest describes the public, unauthenticated entry state in the web SPA and patient app. It is not an authentication role and receives no role grant. This journey ends when a supported account becomes authenticated, an entry attempt is refused, or the visitor leaves the public flow.

**Status:** Public authentication and recovery paths are implemented. Emergency guidance is available in the patient app, but it does not dispatch help. Public hospital/doctor discovery was not found; discovery screens are inside the authenticated patient app.

## 2. Identity and access boundaries

| Category | Meaning |
|---|---|
| Guest | No authenticated principal, session, role, or capabilities. |
| Registration choices | Public registration accepts `patient` or `doctor`; it does not create Reception, Laboratory, Pharmacy, Nurse, Admin, or custom-role accounts. |
| Invitation | An invited user can accept/activate supported invitation roles; this does not make invitation acceptance a public role-selection mechanism. |
| Emergency | Patient-app guidance is intentionally reachable while signed out. It is local guidance/call affordance, not a Medora alert. |

Evidence: `backend/src/modules/auth/dto/register.schema.ts:127-179`; `backend/src/modules/auth/dto/admin-invitation.schema.ts:29-53`; `patient-app/src/navigation/RootNavigator.tsx:48-62,78-94`.

## 3. Preconditions and entry points

- **Web:** `/` sends a signed-out visitor to `/login`; public routes include `/login`, `/signup`, `/forgot-password`, `/reset-password`, `/verify-email`, `/verify-otp`, and `/accept-invitation`. The lock screen handles an interrupted/expired session rather than being a guest dashboard.
- **Patient app:** first launch enters `Onboarding`, later launches `Welcome`; signed-out routes include Register, Login, OTP, email verification, password recovery, consent, and Emergency.
- No authenticated dashboard or public care-discovery journey exists for a guest.

Evidence: `frontend/src/app/router/RootRedirect.tsx:8-19`; `frontend/src/features/auth/routes.tsx:36-98`; `patient-app/src/navigation/RootNavigator.tsx:48-94`; `patient-app/src/navigation/AuthStack.tsx:84-120`.

## 4. Stage 1 — Public entry and emergency access

```mermaid
flowchart TD
  Start[Open web or patient app] --> Entry{Public entry}
  Entry -->|Web root| Login[Redirect to login]
  Entry -->|Mobile first launch| Onboarding[Show onboarding]
  Entry -->|Mobile returning| Welcome[Show welcome]
  Onboarding --> Emergency{Open emergency guidance?}
  Welcome --> Emergency
  Emergency -->|Yes| Guidance[Render local guidance]
  Emergency -->|No| AuthOptions[Show authentication options]
  Guidance --> End[Remain unauthenticated]
  Login --> End
  AuthOptions --> End
```

| Step | Actor | Preconditions | User Action | System Response | State Before | State After | Permission | UI Screen | API/Backend | Failure Case | Implementation Status |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | Guest | App is available | Open web root or mobile app | Web redirects to login; mobile resolves onboarding/welcome/session state | No principal | Public route | None | `/login`; `Onboarding` / `Welcome` | Web `RootRedirect`; mobile `RootNavigator` / `SessionProvider` | Network failure can leave a stored mobile session unconfirmed | IMPLEMENTED |
| 2 | Guest | Patient app open | Open Emergency | Shows bundled guidance; optional call action is configuration-dependent | No principal | Still unauthenticated | None | `Emergency` | No emergency API/dispatch route | No configured number means no call target; no responder is notified | PARTIALLY_IMPLEMENTED |

## 5. Stage 2 — Public registration, verification, and invitation entry

```mermaid
flowchart TD
  Start[Choose signup or invitation] --> Kind{Entry type}
  Kind -->|Patient or Doctor signup| Validate[Validate registration fields]
  Validate --> Valid{Accepted role and input?}
  Valid -->|No| Error[Show validation or conflict]
  Valid -->|Yes| Create[Create account and verification state]
  Create --> Verify[Verify email]
  Verify --> Verified{Token valid and account eligible?}
  Verified -->|No| Error
  Verified -->|Yes| Login[Continue to login]
  Kind -->|Supported invitation| Accept[Accept invitation]
  Accept --> InviteValid{Invite valid and unused?}
  InviteValid -->|No| Error
  InviteValid -->|Yes| Activate[Complete activation steps]
  Activate --> Login
  Error --> End[Remain unauthenticated]
  Login --> End
```

| Step | Actor | Preconditions | User Action | System Response | State Before | State After | Permission | UI Screen | API/Backend | Failure Case | Implementation Status |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | Guest | No account, chooses public signup | Submit Patient or Doctor registration | Validates and creates user/role and email-verification state; does not automatically link a Patient record | No account | Unverified account | Public registration; role union is `patient` or `doctor` | Web `/signup`; mobile `Register` | `POST /auth/register`; `RegistrationService`; user/role and verification records | Invalid fields, duplicate identity, password-policy failure | IMPLEMENTED |
| 2 | Unverified user | Registration succeeded | Follow verification flow | Backend verifies the token/account; successful verification permits login | Unverified | Verified account | Verification token, not staff capability | `VerifyEmail` | `POST /auth/verify-email`; `EmailVerificationService` | Invalid, expired, used token; resend limits | IMPLEMENTED |
| 3 | Invitee | Valid invitation was issued by an authorized admin | Accept invitation; then complete required activation | Invite is consumed and supported account activated; Admin invitation includes MFA enrollment | Invited / no active session | Eligible account awaiting/sign-in | Invitation token; creation is platform-admin protected | `/accept-invitation` | `POST /auth/admin-invitations/accept`, `/activate` | Expired/consumed invite, unsupported invite role, activation/MFA failure | IMPLEMENTED for supported invitation roles |

Doctors are not created by the admin-invitation allowlist; public Doctor registration and subsequent verification are separate. Nurse/custom roles are not public-registration or invitation choices. See [Administrator journey](03-admin-journey.md), [Doctor journey](02-doctor-journey.md), and [role taxonomy](../01-roles-and-permissions.md).

## 6. Stage 3 — Login, MFA, and session entry

```mermaid
flowchart TD
  Start[Submit login credentials] --> Valid{Credentials and account status valid?}
  Valid -->|No| Refuse[Return generic auth refusal]
  Valid -->|Yes| Mfa{Second factor required?}
  Mfa -->|Yes| Otp[Submit OTP or recovery code]
  Otp --> OtpValid{Challenge valid?}
  OtpValid -->|No| Refuse
  OtpValid -->|Yes| Session[Create authenticated session]
  Mfa -->|No| Session
  Session --> Resolve[Resolve role, grants and scope]
  Resolve --> Client{Does this client support the role?}
  Client -->|Yes| Workspace[Enter supported workspace]
  Client -->|No| Denied[Refuse workspace and end/deny client session]
  Workspace --> End[Authenticated journey begins]
  Refuse --> End
  Denied --> End
```

| Step | Actor | Preconditions | User Action | System Response | State Before | State After | Permission | UI Screen | API/Backend | Failure Case | Implementation Status |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | Existing user | Account exists and is eligible | Submit credentials | Checks password, account status and login policy; may issue OTP challenge instead of a session | Unauthenticated | Auth challenge or refusal | Public login endpoint | Web/mobile Login | `POST /auth/login`; `LoginService` | Invalid password, locked/inactive/suspended account, rate limit | IMPLEMENTED |
| 2 | User with OTP challenge | Challenge is current | Submit OTP or recovery code | On success creates session and returns credentials/session data | OTP challenge | Authenticated session | Valid challenge | `VerifyOtp` | `POST /auth/otp/verify` or recovery endpoint; `StepUpService` | Invalid/expired challenge or exhausted attempts | IMPLEMENTED |
| 3 | Authenticated user | Session/token available | Client loads session/workspace | Resolves role and effective permissions; client applies its supported-role gate | Authenticated principal | Correct workspace, or unsupported-role denial | Route-level auth; backend checks remain authoritative | Web role shell or patient-app tabs/AccessDenied | `GET /auth/session`; `SessionUserService`; web guards and mobile eligibility | 401/403; Nurse/custom roles have no web shell; mobile accepts Patient only | IMPLEMENTED with unsupported-role limits |

Evidence: `backend/src/modules/auth/controllers/auth.controller.ts:82-182,231-334`; `backend/src/modules/auth/services/login.service.ts`; `backend/src/modules/auth/services/step-up.service.ts`; `frontend/src/api/endpoints/auth.ts:132-145`; `patient-app/src/features/auth/eligibility.ts:61-67`.

## 7. Stage 4 — Protected-route boundary

```mermaid
flowchart LR
  Start[Guest opens protected route] --> Guard{Client has confirmed session?}
  Guard -->|No| Login[Redirect to public login]
  Guard -->|Yes| Server[Request protected API]
  Server --> Auth{Backend authenticates request?}
  Auth -->|No| Unauthorized[401 or session recovery]
  Auth -->|Yes| Scope{Role, capability and resource scope pass?}
  Scope -->|No| Forbidden[403 or concealed 404]
  Scope -->|Yes| Data[Return authorized result]
  Login --> End[No protected data]
  Unauthorized --> End
  Forbidden --> End
  Data --> End
```

The web route guard is a navigation aid, not the security boundary. API requests are independently checked by backend authentication/authorization. A missing or expired session may redirect/return 401; an authenticated but unauthorized request receives 403 or a deliberately concealed 404. See [Error Handling](../07-error-handling-and-edge-cases.md).

## 8. Supported public screens and outcomes

| Surface | Available actions | Not established by this surface |
|---|---|---|
| Web public auth | Login, Patient/Doctor signup, email verification, OTP, password recovery, invited-account acceptance | Public hospital or Doctor search; staff self-registration |
| Mobile signed-out flow | Onboarding/welcome, Patient registration/login/recovery/OTP, consent and Emergency | Staff workspace, public discovery before authentication |
| Emergency | Local guidance and configured device-call affordance | Human monitoring, dispatch, ambulance request, clinician alert, confirmed response |

## 9. Database and backend traceability

- Registration/login/session data use the identity/authentication modules; exact records include users, credentials, verification/OTP challenges, sessions and login events (`backend/prisma/schema/03-identity.prisma`; `backend/src/modules/auth/services/registration.service.ts`, `login.service.ts`, `session.service.ts`).
- Registration alone does not establish a `PatientAccountLink`; that is a distinct patient/staff workflow (`backend/src/modules/patients/services/patient-account-link.service.ts:131-172`; [Patient journey](01-patient-journey.md)).
- Emergency guidance is local to the patient app; its service documents the absence of an HTTP emergency-contacts route (`patient-app/src/features/emergency/service.ts:14-38`).

## 10. Limits, failures, and status

| Condition | Actual result |
|---|---|
| Wrong credentials or restricted account state | Login refuses; lockout/rate policy applies. Recovery is separate. |
| Email not verified | Login is not treated as a completed, usable registration; verify or resend through the auth flow. |
| MFA challenge invalid/expired | No authenticated session; user must retry/recover within backend challenge limits. |
| Guest requests a protected resource | Client may redirect to login; backend independently refuses missing/invalid auth. |
| Authenticated unsupported role | Web has no workspace for Nurse/custom roles; patient app rejects any non-Patient role. |
| Emergency number/provider unavailable | Guidance remains local; call may be unavailable. No backend responder is contacted. |
| Public discovery | **NOT_FOUND** in the guest flow; Hospital/Doctor discovery is part of the authenticated Patient app. |

## 11. Sources and related journeys

- `frontend/src/app/router/RootRedirect.tsx:8-19`
- `frontend/src/features/auth/routes.tsx:36-98`
- `backend/src/modules/auth/controllers/auth.controller.ts:82-334`
- `backend/src/modules/auth/dto/register.schema.ts:127-179`
- `backend/src/modules/auth/dto/admin-invitation.schema.ts:29-53`
- `patient-app/src/navigation/RootNavigator.tsx:48-120`
- `patient-app/src/navigation/AuthStack.tsx:84-120`
- `patient-app/src/features/emergency/service.ts:14-38`
- [Shared workflows](../04-shared-workflows.md#wf-01-authentication-and-authorization), [error handling](../07-error-handling-and-edge-cases.md), [product-owner decisions](../09-product-owner-decisions.md#dec-013-emergency-callcontact-configuration)
