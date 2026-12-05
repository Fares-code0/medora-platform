# JRN-105: Laboratory Journey

## A. Role overview
- **Purpose:** Lab catalogue, patient context and result/review operations.
- **Application:** Web `/laboratory`.
- **Access:** `laboratory` role, hospital affiliation and `labs.review` capability.

## B. Account lifecycle
Staff-affiliation account. No public laboratory registration path found.

## C. Entry
Login/session resolves laboratory role and `/laboratory/catalogue` as the guarded area.

## D. Dashboard
Laboratory home and test catalogue/patient directory/settings. Backend lab order/list/result/review APIs exist.

## E. Feature journeys

| Feature | Status | Evidence |
|---|---|---|
| Test catalogue | BACKEND_ONLY/PARTIALLY_IMPLEMENTED | `/lab-tests/catalogue`, LabCataloguePage |
| Lab order list/detail | BACKEND_ONLY/PARTIALLY_IMPLEMENTED | `/lab-orders/*` |
| Add processing/result | BACKEND_ONLY/PARTIALLY_IMPLEMENTED | lab result/review services |
| Patient lab status | PATIENT-FACING IMPLEMENTED; staff UI partial | patient lab controllers |
| Review/critical alert | BACKEND_ONLY/PARTIALLY_IMPLEMENTED | `lab-review.ts`, lab result routes |

## F. Flowchart

```mermaid
flowchart TD
  Login --> LabHome
  LabHome --> Catalogue
  LabHome --> ScreenCheck{Order/result UI in lab workspace?}
  ScreenCheck -->|No| UIUnavailable[No lab-owned order/review screens]
  LabHome -. backend-only path, not wired to screens .-> ApiRequest[Backend lab-order API request]
  ApiRequest --> GrantCheck{labs.review, staff standing and hospital/resource checks pass?}
  GrantCheck -->|No| Denied[403 or scope denial]
  GrantCheck -->|Yes| OrderStatus{Backend order state}
  OrderStatus -->|ordered| Collect[Collect specimen]
  Collect --> Collected
  Collected --> Processing
  Processing --> EnterResults
  EnterResults --> Review
  Review --> Completed
  UIUnavailable --> End
  Denied --> End
  Completed --> End
```

## G. Workflow table

| Step | User Role | User Action | Screen | API / Backend | Database Effect | Result | Failure Scenario | Status | Evidence |
|---|---|---|---|---|---|---|---|---|---|
| 1 | Laboratory | Login | Login/catalogue | auth/session | Session/affiliation | Workspace | No affiliation | IMPLEMENTED | staff route |
| 2 | Laboratory | Browse catalogue | Catalogue | `/lab-tests/catalogue` | Read | Test list | no permission | PARTIALLY_IMPLEMENTED | lab test controller |
| 3 | Laboratory | Advance order through API | No lab-owned order screen | `/lab-orders/:id/transition` | Status transition | Next state | invalid transition or scope | BACKEND_ONLY | lab machine; no laboratory order UI |
| 4 | Laboratory | Enter result through API | No lab-owned result screen | POST `/lab-orders/:id/results` | Result/status | Processing or completed | wrong status/specimen or scope | BACKEND_ONLY | lab result service; no laboratory result UI |
| 5 | Laboratory | Review through API | No lab-owned review screen | POST `/lab-orders/:id/review` | Review state/alert | Completed | missing review permission or scope | BACKEND_ONLY | lab-review service; no laboratory review UI |

## H. Screens and gaps
Catalogue and staff settings are explicit; patient directory is shared. Backend lab order/list/result/review operations exist, but no laboratory-owned order/result/review screen was verified. The backend capability path should not be read as an end-user UI journey.

Gap: complete laboratory-owned operational journey and route integration were not fully found.
