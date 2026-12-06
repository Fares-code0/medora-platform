# SCR-000: Screen Inventory and Navigation

## Web authentication

| ID | Screen | Route | Roles | Status | Source |
|---|---|---|---|---|---|
| SCR-W001 | Login | `/login` | Guest | IMPLEMENTED/live or mock adapter | `frontend/src/features/auth/pages/LoginPage.tsx` |
| SCR-W002 | Signup | `/signup` | Guest | IMPLEMENTED/backend seam | `SignupPage.tsx` |
| SCR-W003 | Forgot password | `/forgot-password` | Guest | IMPLEMENTED | `ForgotPasswordPage.tsx` |
| SCR-W004 | Reset password | `/reset-password` | Guest | IMPLEMENTED | `ResetPasswordPage.tsx` |
| SCR-W005 | Verify email | `/verify-email` | Guest | IMPLEMENTED | `VerifyEmailPage.tsx` |
| SCR-W006 | Verify OTP | `/verify-otp` | Guest | IMPLEMENTED | `VerifyOtpPage.tsx` |
| SCR-W007 | Accept invitation | `/accept-invitation` | Invited guest | IMPLEMENTED | `AcceptInvitationPage.tsx` |
| SCR-W008 | Lock | `/lock-screen` | Expired session | IMPLEMENTED | `LockScreenPage.tsx` |
| SCR-W009 | Forbidden | `/403` | Authenticated | IMPLEMENTED | error-boundary |
| SCR-W010 | Not found | `/404` | Any | IMPLEMENTED | error-boundary |

## Web doctor routes

| ID | Screen | Route | Status | Source |
|---|---|---|---|---|
| SCR-W101 | Overview | `/doctor/overview` | LIVE/MIXED | dashboard page |
| SCR-W102 | Patients | `/doctor/patients` | LIVE/MIXED | `PatientsPage.tsx` |
| SCR-W103 | Patient profile | `/doctor/patients/:id` | LIVE/MIXED | `PatientProfilePage.tsx` |
| SCR-W104 | New patient | `/doctor/patients/new` | LIVE/MIXED | `NewPatientPage.tsx` |
| SCR-W105 | Appointments | `/doctor/appointments` | LIVE/MIXED | `AppointmentsPage.tsx` |
| SCR-W106 | Appointment detail | `/doctor/appointments/:id` | LIVE/MIXED | appointments feature |
| SCR-W107 | New appointment | `/doctor/appointments/new` | LIVE/MIXED | `NewAppointmentPage.tsx` |
| SCR-W108 | Time off | `/doctor/appointments/time-off` | LIVE/MIXED | `UpcomingTimeOffPage.tsx` |
| SCR-W109 | Block time off | `/doctor/appointments/time-off/new` | LIVE/MIXED | `BlockTimeOffPage.tsx` |
| SCR-W110 | Reschedule requests | `/doctor/appointments/reschedule-requests` | LIVE/MIXED | `RescheduleRequestsPage.tsx` |
| SCR-W111 | Published slots | `/doctor/appointments/published-slots` | LIVE/MIXED | `PublishedSlotsPage.tsx` |
| SCR-W112 | Medical records | `/doctor/medical-records` | LIVE/MIXED | `MedicalRecordsPage.tsx` |
| SCR-W113 | Record detail | `/doctor/medical-records/:id` | LIVE/MIXED | `MedicalRecordDetailPage.tsx` |
| SCR-W114 | New record | `/doctor/medical-records/new` | PARTIALLY_IMPLEMENTED | `NewMedicalRecordPage.tsx` |
| SCR-W115 | Labs | `/doctor/labs` | LIVE/MIXED | `LabsPage.tsx` |
| SCR-W116 | Lab detail | `/doctor/labs/:id` | LIVE/MIXED | `LabDetailPage.tsx` |
| SCR-W117 | New lab order | `/doctor/labs/new` | PARTIALLY_IMPLEMENTED | `NewLabOrderPage.tsx` |
| SCR-W118 | Pharmacy | `/doctor/pharmacy` | LIVE/MIXED | `PharmacyPage.tsx` |
| SCR-W119 | Prescription detail | `/doctor/pharmacy/:id` | LIVE/MIXED | `PrescriptionDetailPage.tsx` |
| SCR-W120 | New prescription | `/doctor/pharmacy/new` | PARTIALLY_IMPLEMENTED | `NewPrescriptionPage.tsx` |
| SCR-W121 | AI assistant | `/doctor/ai` | PROVIDER_DEPENDENT | `AiAssistantPage.tsx` |
| SCR-W122 | Clinic | `/doctor/my-clinic` | LIVE/MIXED | `MyClinicPage.tsx` |
| SCR-W123 | Messaging | `/doctor/messages` | LIVE/MIXED | `MessagesPage.tsx` |
| SCR-W124 | New message | `/doctor/messages/new` | LIVE/MIXED | `NewMessagePage.tsx` |
| SCR-W125 | Notifications | `/doctor/notifications` | LIVE/MIXED | notifications page |
| SCR-W126 | Reports | `/doctor/reports` | LIVE/MIXED | `ReportsPage.tsx` |
| SCR-W127 | Settings | `/doctor/settings/:section` | LIVE/MIXED | `SettingsPage.tsx` |

## Web admin and staff routes

| ID | Screen | Route | Roles | Status | Source |
|---|---|---|---|---|---|
| SCR-W201 | Admin overview | `/admin` | admin | LIVE/MIXED | admin routes |
| SCR-W202 | Clinic admin | `/admin/clinic` | admin | LIVE/MIXED | admin clinic routes |
| SCR-W203 | Doctors | `/admin/doctors` | admin | LIVE/MIXED | admin routes |
| SCR-W204 | Doctor detail | `/admin/doctors/:id` | admin | LIVE/MIXED | admin routes |
| SCR-W205 | Patients | `/admin/patients` | admin | LIVE/MIXED | admin routes |
| SCR-W206 | Patient detail | `/admin/patients/:id` | admin | LIVE/MIXED | admin routes |
| SCR-W207 | Appointments | `/admin/appointments` | admin/reception by capability | LIVE/MIXED | admin appointment section |
| SCR-W208 | Communications | `/admin/communications` | admin | PARTIALLY_IMPLEMENTED | admin communication routes |
| SCR-W209 | Logs | `/admin/logs` | admin/capability | LIVE/MIXED | audit section |
| SCR-W210 | Reports | `/admin/reports` | admin | LIVE/MIXED | admin reports |
| SCR-W211 | Reception appointments | `/reception/appointments` | reception | LIVE/MIXED | staff route composition |
| SCR-W212 | Queue | `/reception/queue` | reception | LIVE/MIXED | clinic operations |
| SCR-W213 | Waiting room | `/reception/waiting-room` | reception | LIVE/MIXED | clinic operations |
| SCR-W214 | Reception reschedule | `/reception/reschedule-requests` | reception | IMPLEMENTED/BACKEND_MIXED | RescheduleRequestsPage |
| SCR-W215 | Reception patients | `/reception/patients` | reception | PARTIALLY_IMPLEMENTED | masked directory |
| SCR-W216 | Laboratory catalogue | `/laboratory/catalogue` | laboratory | PARTIALLY_IMPLEMENTED | LabCataloguePage |
| SCR-W217 | Laboratory patients | `/laboratory/patients` | laboratory | PARTIALLY_IMPLEMENTED | masked directory |
| SCR-W218 | Pharmacy patients | `/pharmacy/patients` | pharmacy | PARTIALLY_IMPLEMENTED | masked directory |

There is no Nurse web route, dashboard, or nurse-specific screen. The seeded `nurse` authentication role is unsupported by the web role union and has no default capabilities; see [JRN-107](03-user-journeys/07-nurse-journey.md). Platform Admin and Hospital Admin share the `admin` screens listed above, but backend scope determines which actions succeed; see [JRN-103](03-user-journeys/03-admin-journey.md) and the [administrative authority matrix](01-administrative-hierarchy.md#administrative-authority-matrix).

## Patient app routes

| ID | Screen | Navigation name | Application role | Status |
|---|---|---|---|---|
| SCR-P001 | Onboarding | `Onboarding` | Guest | IMPLEMENTED |
| SCR-P002 | Welcome | `Welcome` | Guest | IMPLEMENTED |
| SCR-P003 | Login | `Login` | Guest | IMPLEMENTED |
| SCR-P004 | OTP | `Otp` | Guest | IMPLEMENTED |
| SCR-P005 | Register | `Register` | Guest | IMPLEMENTED |
| SCR-P006 | Verify email | `VerifyEmail` | Guest | IMPLEMENTED |
| SCR-P007 | Forgot password | `ForgotPassword` | Guest | IMPLEMENTED |
| SCR-P008 | Reset password | `ResetPassword` | Guest | IMPLEMENTED |
| SCR-P009 | Consent | `Consent` | Guest/patient | IMPLEMENTED |
| SCR-P010 | Emergency | `Emergency` | Any | PARTIALLY_IMPLEMENTED |
| SCR-P011 | Session unconfirmed | `SessionCheck` | Stored session | IMPLEMENTED |
| SCR-P012 | Access denied | `AccessDenied` | Non-patient | IMPLEMENTED |
| SCR-P013 | Home | `HomeRoot` | Patient | LIVE/MIXED |
| SCR-P014 | AI Home | `AiHome` | Patient | PROVIDER_DEPENDENT |
| SCR-P015 | AI conversations/chat | `AiConversations/AiChat` | Patient | PROVIDER_DEPENDENT |
| SCR-P016 | Discover | `DiscoverRoot` | Patient | LIVE/MIXED |
| SCR-P017 | Hospitals | `Hospitals` | Patient | IMPLEMENTED/LIVE |
| SCR-P018 | Hospital detail | `Hospital` | Patient | IMPLEMENTED/LIVE |
| SCR-P019 | Doctor profile | `DoctorProfile` | Patient | IMPLEMENTED/LIVE |
| SCR-P020 | Department/clinic | `Department/Clinic` | Patient | IMPLEMENTED/LIVE |
| SCR-P021 | Appointments | `AppointmentsRoot` | Patient | IMPLEMENTED/LIVE |
| SCR-P022 | Appointment detail | `AppointmentDetail` | Patient | IMPLEMENTED/LIVE |
| SCR-P023 | Reschedule request | `RescheduleRequest` | Patient | IMPLEMENTED/LIVE |
| SCR-P024 | Booking modal | `Booking` | Patient | IMPLEMENTED/LIVE |
| SCR-P025 | Messages/thread | `MessagesRoot/Thread` | Patient | PARTIALLY_IMPLEMENTED |
| SCR-P026 | Profile/edit | `ProfileRoot/EditProfile` | Patient | LIVE/MIXED |
| SCR-P027 | Health records | `HealthRecords` | Patient | STATUS_ONLY/PARTIAL |
| SCR-P028 | Tests | `Tests` | Patient | STATUS_ONLY/PARTIAL |
| SCR-P029 | Insurance | `Insurance` | Patient | IMPLEMENTED/LIVE |
| SCR-P030 | Notification/list/preferences | `Notifications/NotificationPrefs` | Patient | PARTIALLY_IMPLEMENTED |
| SCR-P031 | Preferences/security/privacy | Profile stack | Patient | LIVE/MIXED |
| SCR-P032 | Support | `Support` | Patient | PARTIALLY_IMPLEMENTED |
| SCR-P033 | Link record | `LinkRecord` | Patient | IMPLEMENTED/LIVE |

## Navigation flow

```mermaid
flowchart TD
  Root -->|Guest| AuthStack
  AuthStack -->|Login success patient| Tabs
  AuthStack -->|Staff login| AccessDenied
  Tabs --> Home
  Tabs --> Discover
  Tabs --> Appointments
  Tabs --> Messages
  Tabs --> Profile
  Discover --> DoctorProfile
  Discover --> Hospitals
  DoctorProfile --> Booking
  Appointments --> Detail
  Detail --> Reschedule
  Profile --> HealthRecords
  Profile --> Tests
  Profile --> Security
  Profile --> LinkRecord
```
