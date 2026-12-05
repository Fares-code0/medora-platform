# JRN-100: Guest / Unauthenticated Visitor

## A. Role overview
- **Identity status:** Unauthenticated visitor category, not an authentication role.
- **Purpose:** Discover public information, authenticate, register, recover an account or access emergency guidance.
- **Responsibilities:** Supply credentials or registration data only.
- **Applications:** Web SPA and patient app.
- **Access:** No authentication is required for public routes.

## B. Account lifecycle
- Web: login, signup, forgot/reset password, email verification and OTP routes.
- Patient app: onboarding, welcome, register, login, verify email, forgot/reset password, consent and emergency.
- Administrator invitation: public accept/activate routes, subject to token validity.
- No MFA enrollment is offered before authentication; existing MFA requires OTP/recovery-code handling.

## C. Initial entry

**Web:** `/` resolves to login or authenticated role destination. Public auth routes are under `frontend/src/features/auth/routes.tsx`.

**Mobile:** cold start checks onboarding flag and session. A first launch starts Onboarding; later launch starts Welcome. Emergency remains accessible from both stacks. Staff accounts resolve to AccessDenied and are logged out.

Evidence: `patient-app/src/navigation/RootNavigator.tsx`, `AuthStack.tsx`, `SessionProvider.tsx`.

## D. Dashboard
Guests have no dashboard. They are offered public entry, authentication and recovery destinations.

## E. Feature journeys

| Journey | Status | Evidence |
|---|---|---|
| Patient registration | IMPLEMENTED | `POST /auth/register`, `registration.service.ts`, patient app RegisterScreen |
| Staff login | IMPLEMENTED | Login endpoint + web auth service |
| Password recovery | IMPLEMENTED | `/auth/forgot-password`, `/auth/reset-password` |
| Email verification | IMPLEMENTED | `/auth/verify-email`, `/auth/verification/resend` |
| MFA OTP login | IMPLEMENTED | `/auth/otp/verify`, `/auth/otp/recovery` |
| Admin invitation | IMPLEMENTED | `/auth/admin-invitations/*` |
| Emergency guidance | PARTIALLY_IMPLEMENTED | Local app guidance, call action and emergency configuration; no backend alert/dispatch found |

### Registration
1. User selects signup/register.
2. Zod schema validates input.
3. `POST /auth/register` creates account and verification state.
4. Patient registration can create an account with no linked patient record.
5. App routes to email verification; login is blocked until verification.

Evidence: `backend/src/modules/auth/services/registration.service.ts`, `backend/src/modules/auth/dto/index.ts`, `patient-app/src/features/auth/screens/RegisterScreen.tsx`.

## F. Decision points
- Valid vs invalid credentials.
- Account active vs inactive/locked/suspended.
- MFA required vs not required.
- Verification complete vs pending.
- Patient role vs ineligible staff role.
- Session refresh succeeds vs unconfirmed/offline.

## G. Error handling
Invalid input is returned by Zod; invalid credentials are generic enough to avoid account disclosure. Lockout/rate limits and resend limits are backend controlled. Mobile offline boot may remain unconfirmed rather than signed out.

## H. End-to-end flowchart

```mermaid
flowchart TD
  Start[Open web or mobile app] --> Emergency{Emergency needed?}
  Emergency -->|Yes| Guidance[Emergency guidance/local call action]
  Emergency -->|No| Entry{Existing account?}
  Entry -->|No| Register[Register]
  Register --> Verify[Verify email]
  Verify --> Login
  Entry -->|Yes| Login[Login]
  Login --> Valid{Credentials valid and account active?}
  Valid -->|No| AuthError[Validation/lock/rate limit]
  AuthError --> Entry
  Valid -->|Yes| MFA{MFA required?}
  MFA -->|Yes| OTP[Verify OTP/recovery]
  OTP --> OtpValid{OTP valid?}
  OtpValid -->|No| AuthError
  OtpValid -->|Yes| Session
  MFA -->|No| Session[Create/restore session]
  Session --> Client{Client application}
  Client -->|Patient app| PatientCheck{Role is patient?}
  PatientCheck -->|Yes| PatientTabs
  PatientCheck -->|No| AccessDenied
  Client -->|Web SPA| WebRole{Supported web role?}
  WebRole -->|doctor, admin, reception, laboratory, pharmacy| StaffShell
  WebRole -->|nurse or unsupported role| UnsupportedRole
  Guidance --> End
  PatientTabs --> End
  AccessDenied --> End
  StaffShell --> End
  UnsupportedRole --> End
```

## I. Detailed workflow table

| Step | User Role | User Action | Screen | API / Backend | Database Effect | Result | Failure Scenario | Status | Evidence |
|---|---|---|---|---|---|---|---|---|---|
| 1 | Guest | Open app | Onboarding/Welcome/Login | Session bootstrap | No write | Public entry | Offline | IMPLEMENTED | `AuthStack.tsx` |
| 2 | Guest | Register | Register | POST /auth/register | Account/token | Verification next step | Duplicate/weak password | IMPLEMENTED | `auth.controller.ts` |
| 3 | Guest | Login | Login | POST /auth/login | Login audit/session | Access or OTP challenge | Invalid/locked | IMPLEMENTED | `login.service.ts` |
| 4 | Guest | Verify OTP | OTP | POST /auth/otp/verify | Session/device | Authenticated | Invalid/expired | IMPLEMENTED | `two-factor.service.ts` |
| 5 | Guest | Open emergency | Emergency | Local guidance | None | Guidance/call UI | Call unsupported | PARTIALLY_IMPLEMENTED | `EmergencyScreen.tsx`, `emergency/service.ts` |

## J. Screens inventory
- Web login, signup, forgot/reset, verify email/OTP, lock screen and invitation.
- Mobile onboarding, welcome, login, OTP, register, verify email, forgot/reset, consent and emergency.

## K. Unimplemented steps
- No verified emergency dispatch, operator, triage or escalation pipeline.
- Patient app registration/status integration should be verified against each deployed backend; fixtures may be used in development.
