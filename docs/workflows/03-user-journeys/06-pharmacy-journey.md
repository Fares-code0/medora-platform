# JRN-106: Pharmacy Journey

## A. Role overview
- **Purpose:** Pharmacy staff shell and masked patient-directory access; no complete prescription/dispensing workflow is implemented for this role.
- **Application:** Web `/pharmacy`.
- **Access:** `pharmacy` role, affiliation and granted capabilities.

## B. Account lifecycle
Staff-affiliation account. No public pharmacy registration found.

## C. Entry
Session resolves role and opens `/pharmacy`.

## D. Dashboard
Pharmacy home, masked patient directory and settings. Backend prescription and medication APIs exist.

## E. Feature status
- Pharmacy user shell: **PARTIALLY_IMPLEMENTED**.
- Prescription backend: **IMPLEMENTED for authorized roles; no pharmacy-role access**.
- Medication catalogue/monographs: backend exists.
- Dispensing action: the prescription state machine includes a dispensed state, but prescription endpoints require `prescriptions.create`, which the pharmacy role ceiling excludes. No pharmacy-authorized dispense workflow was found.
- Prescription safety checks: backend safety algorithm exists.

Evidence: `backend/src/modules/pharmacy/controllers/prescription.controller.ts:55-65`, `backend/src/shared/authz/authz-policy.ts:135-137`, `frontend/src/features/doctor/pharmacy/**`, `frontend/src/app/router/index.tsx`.

## F. Flowchart

```mermaid
flowchart TD
  Login --> PharmacyHome
  PharmacyHome --> Task
  Task -->|Directory| PatientList
  Task -->|Prescription / dispense| NoPharmacyScreen[No dedicated pharmacy screen]
  NoPharmacyScreen --> ApiCheck{Call prescription API?}
  ApiCheck -->|Yes| Forbidden[403: pharmacy ceiling excludes prescriptions.create]
  ApiCheck -->|No| NoWorkflow[No pharmacy prescription workflow]
  PatientList --> End
  Forbidden --> End
  NoWorkflow --> End
```

## G. Workflow table

| Step | User Role | User Action | Screen | API / Backend | Database Effect | Result | Failure Scenario | Status | Evidence |
|---|---|---|---|---|---|---|---|---|---|
| 1 | Pharmacy | Login | Login/home | auth/session | Session/affiliation | Pharmacy shell | no affiliation | IMPLEMENTED | staff routes |
| 2 | Pharmacy | Browse patient | Directory | `/patients` | Read | Masked list | patient permission absent | PARTIALLY_IMPLEMENTED | staff directory |
| 3 | Pharmacy | Attempt prescription access | No pharmacy prescription screen | Prescription routes require `prescriptions.create` | None on denial | 403; no pharmacy-facing prescription detail | missing capability or scope | NOT_IMPLEMENTED for pharmacy role | `backend/src/shared/authz/authz-policy.ts:135-137`; `backend/src/modules/pharmacy/controllers/prescription.controller.ts:55-65`; no pharmacy prescription route |
| 4 | Pharmacy | Dispense/transition | No pharmacy dispense screen | No verified pharmacy-authorized dispense path | None through pharmacy role | No pharmacy workflow completion | authorization denial | NOT_IMPLEMENTED for pharmacy role | pharmacy journey route inventory; prescription machine does not establish pharmacy access |

## H. Screens and gaps
No dedicated pharmacy prescription detail route was found outside the doctor feature. The role routes have a patient directory and settings only in the explicit staff router.
