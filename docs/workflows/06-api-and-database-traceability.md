# API-000: API and Database Traceability

The OpenAPI document has 304 path entries. The table below traces the principal workflows; `MOCK_ONLY` frontend seams must not be treated as API evidence.

| Workflow | Role | Screen | Frontend Component/Service | API Endpoint | Backend Service | Database Model | Test | Status |
|---|---|---|---|---|---|---|---|---|
| Login | all | Login | `auth/http-auth-service.ts` or mock auth | POST `/auth/login` | LoginService | user, session, login event | `login-event.service.spec.ts` | IMPLEMENTED |
| Refresh | all | Boot/Lock | auth client | POST `/auth/refresh` | RefreshService/SessionService | refresh session/device | session/refresh specs | IMPLEMENTED |
| MFA | all | OTP | OtpScreen | POST `/auth/otp/verify` | StepUpService | OTP challenge/recovery codes | totp/recovery specs | IMPLEMENTED |
| Registration | patient/doctor | Register/Signup | auth service | POST `/auth/register` | RegistrationService | user, role, verification | registration tests | IMPLEMENTED |
| Session resolution | all | initial shell | AuthProvider/SessionProvider | GET `/auth/session` | SessionUserService | user, role, permissions, hospital | session-user.spec.ts | IMPLEMENTED |
| Patient hospitals | patient | Hospitals | patient hospital service | GET `/patient/hospitals` | PatientHospitalService | hospital/location | mobile/service tests | IMPLEMENTED |
| Doctor discovery | patient | Discover | HTTP doctor service | GET `/patient/doctors`, `/patient/discovery/search` | PatientDoctorService | doctor/clinic/employment | doctor service spec | IMPLEMENTED |
| Published slots | patient | Doctor profile/Booking | booking service | GET `/patient/doctors/:id/slots` | PatientBookingService | published slots/clinic | slot conflict specs | IMPLEMENTED |
| Book appointment | patient | Booking | HTTP appointment service | POST `/me/appointments` | PatientBookingService | appointment, slot, outbox, idempotency | patient-appointment.spec.ts | IMPLEMENTED |
| Cancel appointment | patient | Appointment detail | HTTP appointment service | POST `/me/appointments/:id/cancel` | PatientBookingService | appointment/action event/outbox | patient policy specs | IMPLEMENTED |
| Reschedule request | patient | Reschedule | HTTP appointment service | POST/GET `/me/.../reschedule-requests` | RescheduleRequestService | reschedule request/appointment | reschedule specs | IMPLEMENTED |
| Doctor appointment action | doctor | Detail | live/fixture appointment service | POST `/appointments/:id/{action}` | AppointmentService | appointment/event/outbox | appointment-status spec | IMPLEMENTED |
| Admin appointment action | admin | Appointments | admin live/fixture | `/admin/appointments/*` | AppointmentOversightService | appointment/event | administration specs | PARTIALLY_IMPLEMENTED |
| Doctor dashboard | doctor | Overview | live/fixture dashboard | `/dashboard/doctor/*` | DashboardService | multiple clinical/scheduling models | dashboard specs | IMPLEMENTED backend; UI mixed |
| Patient list | doctor; Hospital Admin/reception/laboratory/pharmacy within route and hospital scope; nurse only with explicit grant | Patients | live/fixture patient service | `/patients` | PatientService | patient, assignment, audit | patient tests | PARTIALLY_IMPLEMENTED; masks/scope vary by role |
| Identity reveal | authorized | Patient profile | PHI gate | POST `/patients/:id/reveal` | Controlled access/File? | audit, patient | controlled-access specs | IMPLEMENTED with elevation |
| Medical record | doctor | Record/new | record live/fixture | `/medical-records/*` | RecordService | record/record version/attachment | record machine spec | PARTIALLY_IMPLEMENTED |
| Lab catalogue/order/result | lab/doctor | Lab detail/new | lab live/fixture | `/lab-tests`, `/lab-orders/*` | Lab service/review/result | lab order/test/result/attachment | lab specs | PARTIALLY_IMPLEMENTED |
| Prescription | doctor; pharmacy role denied by its server ceiling | Doctor Pharmacy/new/detail | doctor pharmacy live/fixture | `/prescriptions/*` | PrescriptionService/Safety | prescription/medication/safety | prescription/safety specs | PARTIALLY_IMPLEMENTED; no pharmacy-facing workflow |
| Conversation | staff/patient | Messages/thread | live/fixture messaging | `/conversations/*` | Conversation/MessageService | conversation/member/message/read | messaging tests | PARTIALLY_IMPLEMENTED |
| Notification | all | Notifications | live/fixture | `/notifications/*` | NotificationService/Dispatch | notification/outbox/delivery | channel/dispatch tests | PARTIALLY_IMPLEMENTED |
| Clinician AI | doctor | AI | live/fixture | `/ai/conversations/*` | AiConversation/Message | AI conversation/message/settings | AI prompt/gateway specs | PROVIDER_DEPENDENT |
| Patient AI | patient | AI | live/fixture | `/me/ai/conversations/*` | PatientAiService | patient AI thread/message/audit | patient AI tests | PROVIDER_DEPENDENT |
| Patient lab status | patient | Tests | HTTP health/lab service | `/me/lab-orders` | PatientLabStatusService | lab order | patient lab status spec | IMPLEMENTED status-only |
| Patient profile/link | patient | Profile/link record | HTTP profile/link | `/me/profile`, `/me/patient-link/*` | SelfProfile/PatientLink | user/patient link | profile/link tests | IMPLEMENTED backend/UI |
| Role matrix | admin | Roles settings | admin live/fixture | `/roles/matrix` | RolesService | role, permission matrix/override | permission-matrix spec | IMPLEMENTED |
| Hospital hierarchy | admin | Admin/hospital | admin live/fixture | `/hospitals/*` | HospitalAdminService | hospital/clinic/location/departments | hospital specs | IMPLEMENTED |
| File upload/download | authorized | records/attachments/profile | file service/live | `/files/*`, `/medical-records/.../attachments` | Files/FileAccess | file, malware/retention | file tests | IMPLEMENTED with storage config |

## Missing, unused or mixed surfaces

- Frontend admin mock and live loaders coexist. Comments mark some paths demo-only.
- Frontend doctor settings have live and mock services.
- Patient app has fixture and HTTP services; adapter selection must be checked per build.
- OpenAPI exposes 304 path entries, while route/UI count is smaller and not every endpoint has a linked screen.
- Backend AI provider remains unconfigured unless a provider adapter/key is supplied.
- Notification push and SMS provider stubs remain incomplete.
- Lab ordering and record authoring have explicit repository gaps.
