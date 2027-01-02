# ADR-061 — Owner product and operational decisions

**Status:** Owner-selected policy direction recorded; not a blanket implementation approval.  
**Date:** 2026-12-10  
**Owner source:** Product Owner's explicit answer set in [Issue #243](https://github.com/Fares-code0/medora-platform/issues/243).  
**Decision register:** [docs/DECISIONS.md](../DECISIONS.md#owner-decision-record--product-platform-privacy-and-clinical-policy-2026-12-10).  
**Scope:** Product behavior, platform boundaries, privacy/security governance, AI integration contracts, operations, clinical policy direction, and patient-facing field visibility.

## 1. Context and decision semantics

The Product Owner supplied explicit selections for 35 numbered decision areas on 2026-12-10. This ADR records those selections without converting recommendations into approvals by clinical, legal, privacy, or security authorities.

The option letters refer to the option sets presented in the decision-gathering conversation. The full normalized selections and field-by-field meanings are in docs/DECISIONS.md.

Three approval classes are distinguished:

1. **Owner decision:** product direction selected by the Product Owner.
2. **Specialist approval:** clinical, privacy/legal, security, or operational authority must approve the relevant contract before it is treated as final.
3. **Implementation authorization:** separately granted; this ADR does not grant it.

## 2. Owner-selected product and platform policy

1. **Multi-hospital patient account — B.** A patient may interact with multiple hospitals. Hospital context, records, sessions and authorization must remain explicitly scoped; no cross-hospital data blending is implied.
2. **Administration boundary — B (2026-12-10 refinement of the initial high-level C direction).** Platform Admin manages platform settings, accounts and global permissions, and may read cross-hospital operational data and platform-wide audit logs for administration, monitoring and incident investigation. These operational reads must be auditable. Read does not imply write; operational writes require separate least-privilege permissions. Platform Admin receives no automatic access to patient medical records, diagnoses or other clinical content. Hospital Admin remains scoped to exactly one assigned hospital. Exceptional clinical access remains a separate controlled and audited path.
3. **Appointment-slot publication — B / D / C.** A doctor or reception acting under doctor-authorized delegation may publish slots. The doctor chooses slot duration by visit type. The maximum publishing horizon is 90 days. Delegation, audit and validation details remain to be specified.
4. **Reschedule expiry/supersession — A.** Notify the patient both in-app and by push when the request expires or is superseded. **Refined 2026-12-23 (owner decision, #265 Q3-B and Q4-B):** not when it is superseded because the appointment was cancelled, by the patient or by the clinic. The patient who cancelled needs no notice of it, and a clinic cancellation sends its own.
5. **AI provider and data policy — B / D / A.** Use a primary provider and fallback. Define patient-thread retention per data category under an approved retention schedule. Patient data must not be used by the provider for model training. Provider selection, DPA, processing region, security review, output validation and budget remain separate gates.
6. **Push notifications — C / B.** Use a provider-neutral multi-provider abstraction. Ask for OS permission contextually when the user elects to enable notifications, not at first launch.
7. **Patient data export — C / C.** Supported formats are PDF, CSV and JSON. Export scope is all data the patient is entitled to access under the approved access/release policy. This does not override ADR-031; clinical result data remains excluded until approved and released. Export remains disabled until retention, delivery, security and legal controls are approved.
8. **Custom roles — B.** Permit roles composed from predefined permissions. No arbitrary permission creation, privilege escalation, or inferred clinical authority.
9. **AI appointment intent — B.** AI may create a pending booking request/intent; the patient confirms it. The model may not independently confirm or write a booking.
10. **Appointment cancellation events — B.** Preserve the patient-side event constraint while allowing staff-side additional events only under explicit actor and metadata rules.


### 2.1 Legacy administrator account mapping — A: Fail-Closed Mapping

- A legacy `admin` account with exactly one active hospital-admin assignment maps to Hospital Admin for that hospital only.
- No clear active hospital assignment leaves the account `unresolved` and fail-closed.
- Multiple active hospital assignments do not produce an automatic choice or multi-hospital scope; explicit reconciliation is required.
- Platform Admin is never inferred from the legacy `admin` role. It requires an explicit grant by an authorized Platform Owner.
- Neither mapping implies clinical permissions or access to patient medical records, diagnoses or other clinical content.

### 2.2 Admin workspace and permission UI decisions (#33 and #38)

**#33 — Role-based UI**
- Use separate Platform Admin and Hospital Admin workspaces/route trees.
- Consume server-issued scope (including backend-defined `adminScope`) and effective backend permissions; never infer scope from the legacy `admin` role or invent frontend-only roles.
- Render navigation/actions from effective permissions. Hospital Admin must not access platform routes/data, including by direct URL.
- Platform Admin UI reflects the approved operational/audit read scope only; no automatic clinical access or implied write access.
- Frontend checks are UX only; backend authorization remains authoritative. Refresh effective authorization state and invalidate permission-dependent client caches after role/permission changes.

**#38 — Hospital Admin workspace**
- Scope the workspace to the single assigned hospital. Core hospital identity and platform-controlled lifecycle fields are view-only.
- Clinics, locations and departments may be managed only where authorized APIs support the operation.
- Staff/doctor affiliations may be managed only where backend contracts and effective permissions allow.
- Appointment/operational status and audit/report views remain hospital-scoped and are available only where explicitly exposed by backend permissions.
- No platform settings, cross-hospital administration or automatic clinical/medical-record access. Unsupported or unmerged API operations must not be shown as functional.

These are product/UI decisions, not implementation authorization. The current backend contract remains in force until separately reviewed and implemented. Tracking: [#16](https://github.com/Fares-code0/medora-platform/issues/16), [#33](https://github.com/Fares-code0/medora-platform/issues/33), [#38](https://github.com/Fares-code0/medora-platform/issues/38), [#120](https://github.com/Fares-code0/medora-platform/issues/120), [#121](https://github.com/Fares-code0/medora-platform/issues/121), [#243](https://github.com/Fares-code0/medora-platform/issues/243).

## 3. Owner-selected privacy, security, architecture and operations policy

11. **Patient identifiers in logs — B.** Mask identifiers in logs (example: PT-****45); the exact redaction policy and tests require security review.
12. **Spent account-link digests — D.** Retention is determined by an approved privacy/legal schedule; no duration is selected here.
13. **Audit-ledger retention — D.** Retention, archive and deletion requirements require compliance/DPO approval; no duration is selected here.
14. **Database timeouts and pool budget — C.** Tune by environment with secure role-specific limits and an approved connection budget.
15. **Database artifact authority — B.** Prisma is canonical. database/ exports/manifests may remain documentation artifacts, not competing schema authorities.
16. **Data Dictionary ownership — D.** Domain owners define business meaning and sensitivity with cross-functional review. Unknown meanings must remain flagged rather than inferred.
17. **Clinical knowledge corpus — D.** A clinical committee owns source approval, licensing, review and maintenance before medical content is indexed.
18. **AI tool identity — B.** Use a least-privilege AI service identity. User, patient and hospital authority must be derived and checked server-side, never supplied by the model.
19. **AI evaluation and SLOs — D.** Define measurable quality, safety, hallucination, latency, cost and workload gates, with independent clinical review where applicable.
20. **Badge count performance — A.** Retain the 50 ms p95 acceptance budget. Do not weaken CI thresholds without measured evidence and explicit review.
21. **Production jobs/workers — C.** Target distributed workers with scheduler, queue, leases, retries and defined outage/missed-slot behavior. Operational topology and parameters need design review.
22. **Independent security assessment — C.** Require independent assessment before release and periodically thereafter; approve scope and environment before testing.
23. **Privacy governance — C.** Name a qualified privacy/legal owner and DPO where applicable for data inventory, DPIA, retention, DPAs and international transfers.

## 4. Clinical policy direction — specialist approval required

24. **ADR-031 posture — C.** Progressively approve policy components only after the relevant clinical/product approval. ADR-031 remains PROPOSED until required clinical sign-off is complete. This selection is not itself clinical approval.
25. **Responsible physician — C.**
   - **Walk-in:** reception performs intake and identity matching first. Responsibility attaches when the patient is transferred/assigned to and seen by the physician under the care workflow.
   - **In-app booking:** the physician becomes responsible after accepting the booking.
   - The qualifying relationship lifecycle, reassignment, historical access, coverage and release authority must be defined and clinically approved. A booking request that has not been accepted does not establish the relationship.
26. **Critical results — C.** Use multi-level escalation: responsible physician, designated covering/on-call clinician, then the defined clinical escalation team. Recipients, timing, out-of-hours coverage, documentation and patient communication require clinical approval. Critical status alone does not authorize patient release.
27. **Corrected published result — A.** Hide while the correction is reviewed; require explicit approval before republishing; preserve immutable history and audit.
28. **Patient clinical categories — A.** Allergies, medications, immunisations and visit notes remain unavailable to patient scope until each category has its own approved field-level policy.
29. **Lab/pharmacy access — B / B.** Laboratory staff access assigned orders with minimum processing fields only. Pharmacy staff access assigned prescriptions with minimum dispensing fields and dispensing status only. Neither role receives general chart access.
30. **Patient instructions — A.** Use a separate doctor-published resource with publication provenance and withdrawal. Do not repurpose appointment notes or prescription instructions.
31. **Nurse assignment — A.** Nurses access assigned patients/tasks only. Assignment source of truth, lifecycle and minimum field set remain open contracts.
32. **Emergency/red-flag wording — C.** Qualified clinical governance approves categories and English/Arabic escalation wording before release.

## 5. Patient-facing field matrix — #79

33. appointments.reason — **A:** expose patient-entered reason only; do not expose staff-authored free text.
34. cancelledReason — **A:** expose only the closed patient cancellation code; hide staff free text.
35. pendingRescheduleRequest.decisionReason — **A:** expose only an approved closed reason/category; do not expose staff free text.

These are field-visibility decisions, not permission to change the API or app. Backend projections, client schemas/screens and tests must be handled later under a separately authorized implementation issue. #79 remains open until its acceptance criteria are implemented and verified; #236 remains blocked until the complete matrix/provenance contract is ready.

## 6. Required specialist approvals

| Domain | Decisions requiring review | Required authority |
|---|---|---|
| Clinical safety | 24–32; ADR-031 release authority, physician relationship, critical-result escalation, corrections, clinical categories, lab/pharmacy/nurse fields, instructions, emergency wording | Qualified Clinical Owner / clinical committee |
| Privacy and legal | 5, 7, 12, 13, 23; provider DPA/region, retention, export scope/delivery, audit and international transfers | Qualified privacy/legal owner; DPO where applicable |
| Security | 11, 18, 19, 22; log redaction, AI tool identity, safety gates and independent assessment | Security Lead and independent assessor |
| Architecture/operations | 14, 15, 20, 21; timeouts, canonical artifacts, performance budget and production job topology | Backend, Database and Infrastructure leads |

No specialist approval is implied by the Product Owner's selection.

## 7. Consequences and non-goals

- These decisions establish a policy baseline for future design and issue refinement.
- Existing restrictive patient-scope behavior remains in force. No clinical result rows, allergies, medications, immunisations or visit notes become patient-readable through this ADR.
- ADR-031 remains PROPOSED pending clinical/product approval.
- Existing single-admin Exceptional Access and separate Emergency Override behavior remain unchanged; the 2026-12-09 two-admin direction for Exceptional Access is not changed or activated here.
- No code, schema, migration, RLS, API, route, UI, export activation, backfill, merge or deployment is authorized.
- Implementation issues must be separately scoped with acceptance criteria, dependencies, owners and specialist approvals before work starts.

## 8. Related tracking

- [#243 — Owner Decision Register](https://github.com/Fares-code0/medora-platform/issues/243)
- [#79 — Patient-facing field matrix](https://github.com/Fares-code0/medora-platform/issues/79)
- [#88 — ADR-031 clinical results release](https://github.com/Fares-code0/medora-platform/issues/88)
- [#235 — Database deployment verification](https://github.com/Fares-code0/medora-platform/issues/235)
- [#236 — Patient column-level read allowlist](https://github.com/Fares-code0/medora-platform/issues/236)

## 9. Additional owner decisions — 2026-12-10

The Product Owner explicitly approved the following additional decisions on 2026-12-10 after checking the existing decisions and implementation issues. These decisions supplement (and do not reopen) the selections in §§2–5.

36. **Admin Patients — D8.**
    - **Platform Admin:** may view aggregate patient-operational counts only at platform scope. This does not authorize a cross-hospital patient-level directory, clinical content, diagnoses, results, or identity reveal.
    - **Hospital Admin:** may view a limited, masked patient directory for the assigned hospital only. The directory must exclude clinical/medical content and must not imply permission to reveal identity. Any exceptional identity reveal remains governed by its separate explicit authorization and audit policy.
    - Access remains read-only unless a separate permission explicitly authorizes a particular action. Backend scope and permissions are authoritative.

37. **Admin Reports — D9.** Approve the following non-clinical operational MVP metrics:
    - total patients and new patient registrations;
    - total appointments, completed appointments, cancelled appointments, and no-show rate;
    - appointment trends over time;
    - doctor workload;
    - department performance;
    - hospital activity trends.
    Platform Admin receives platform-wide aggregate reporting only. Hospital Admin receives reports scoped to the assigned hospital only. This decision does not authorize patient-level report rows, clinical metrics, diagnoses, results, or cross-hospital drill-down. Metric definitions, source contracts, aggregation correctness, and privacy safeguards must be specified in implementation work.

38. **Reception check-in — Issue #201.** Checking in an appointment creates a queue entry linked to that appointment. Queue/arrival state is separate from AppointmentStatus; check-in must not add or mutate an appointment status solely to represent physical arrival. Hospital scope, duplicate handling, valid appointment eligibility, and queue/waiting-room transitions remain enforced and specified by #201.

39. **Patient and care-team messaging initiation — Issue #203.** A patient may initiate a conversation with their care team, and an authorized care-team member may initiate a conversation with that patient, subject to the applicable care relationship, participant membership, hospital context, and effective permissions. This does not grant messaging access to unrelated staff or Platform Admins by default. #203 remains responsible for defining the REST contract, participant rules, pagination, read state, idempotency, and other technical details; real-time delivery remains #133.

These are Product Owner decisions only. They do not authorize code, schema, migration, RLS, API, route, UI, merge, or deployment. Existing least-privilege and clinical/privacy restrictions remain in force.

## 10. Hospital operational data scope — D-02 / Issue #56 (2026-12-10)

The Product Owner explicitly approved the following refinement to the hospital/platform administration boundary on 2026-12-10.

40. **Hospital operational data ownership — D-02 / Issue #56.**
    - **Hospital-scoped operational data:** operational records and hospital-managed resources belong to exactly one hospital. This includes departments, clinics, rooms, shifts/schedules, and other hospital-specific operational resources. Hospital-specific instances must not become platform-wide merely because the managing role is named `admin`.
    - **Staff identity vs. employment:** a staff member's identity/account is platform-level. Employment and hospital affiliation, department membership, role assignments, and effective permissions are scoped independently to each hospital. A person may have affiliations at more than one hospital, but permissions do not transfer or inherit across those hospitals.
    - **Hospital Admin:** is restricted to exactly one assigned hospital and may manage that hospital's operational resources only through explicitly authorized backend capabilities and effective permissions. No cross-hospital access is implied.
    - **Platform Admin:** retains platform-level administrative scope and may read permitted cross-hospital operational information, aggregate operational metrics, and platform-wide audit information for administration, monitoring, and investigation where access is explicitly authorized and audited. Read does not imply write. Platform Admin receives no right to create, update, or delete a hospital's operational resources merely by holding the Platform Admin role, and receives no automatic clinical/medical-record access.
    - **Boundary between global and hospital-owned data:** platform settings and centrally managed platform definitions remain platform-level; this decision scopes hospital-specific operational records and resources to their owning hospital and does not silently convert global definitions into hospital-owned records.
    - **Enforcement principle:** hospital scope must be derived from trusted server-side authorization context. Client-supplied hospital identifiers must not grant or widen access. Preserve the existing endpoint-specific authorization and foreign-resource response contracts; do not apply blanket query rewriting.
    
This resolves the Product Owner policy question in #56 about whether staff, departments, rooms, shifts, and related hospital operational resources are hospital-scoped. It does not complete the technical isolation work in #56 or its related implementation issues.

**Implementation boundary:** this is an owner decision, not implementation authorization. It does not authorize code, schema, migration, RLS, grants, backfill, APIs, routes, UI, merge, or deployment. Technical work must be separately scoped, tested, and reviewed under the existing ownership boundaries.

## Note, 2026-12-30: item 15

The owner approved removing the `database/` folder (#108). Item 15 said such exports may remain; they no longer do. Prisma stays
the only source. Record: [DECISIONS.md](../DECISIONS.md#owner-decision-record--approval-of-2026-12-30).
