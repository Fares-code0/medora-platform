# Standard departments at hospital onboarding (#265, question 1)

> **Proposed.** The owner has stated a preference. This document authorizes no code or schema change.

> **Approved by the owner on 2026-12-30: P1 to P4 as recommended** ([record](../DECISIONS.md#owner-decision-record--approval-of-2026-12-30)). The basic version may be built
> without a migration. P5 (Database Lead) is still open.
>
> **P1 to P4 are built (2026-12-30).** Sections 3 and 5 describe the code before that.

| | |
|---|---|
| Date | 2026-12-23 |
| Evidence | `main` `2d33aef`. Code paths are under `backend/` |
| Decides | Product Owner (section 7); Database Lead for P5 only |
| Rule it must respect | D-02, [ADR-061](../adr/ADR-061-owner-product-and-operational-decisions.md) §10 item 40 |

## 1. The options in #265, quoted

| Option | Consequence |
|---|---|
| **A. Hospital Admin only** (current) | Simplest and strictly D-02. Onboarding depends on the Hospital Admin being assigned first. The Platform Admin workspace (#121, #264) can't pre-stage a hospital |
| **B. Setup window** | A Platform Admin may write a hospital's operational records only while it is in a setup state (for example before activation, or before any Hospital Admin is assigned). Every such write is audited. Needs a defined setup state (a status value or a check on "no admin assigned yet") and an exception to D-02 |
| **C. Explicit, audited platform capability** | A separate, grantable permission (for example `hospitals.provision`), not implied by the Platform Admin role, that allows these writes with mandatory audit and a reason. This fits D-02's "explicitly authorized" wording, but adds a new capability to the permission matrix |

The issue recommended A for now, and C over B if pre-staging is needed.

## 2. The owner's preference is a fourth option

On 2026-12-23 the owner preferred this: the standard department catalogue is provisioned when a hospital
is first onboarded, and the Hospital Admin then activates and manages the departments.

**This is none of A, B or C.** We call it **D**.

| Compared with | Same | Different |
|---|---|---|
| A | Only the Hospital Admin changes a hospital's departments | A new hospital does not start empty |
| B | Something exists before a Hospital Admin is assigned | No person gets a write window, and no setup state is needed |
| C | The write is explicit and audited | No new permission. Nobody chooses what is written |

In D the **server** copies a fixed list once, as part of creating the hospital. The Platform Admin
triggers it by creating the hospital, but cannot choose, edit or repeat it. After that, option A applies.

D covers departments only. Clinics, locations and rooms have no standard catalogue, so they stay under A.

## 3. How it fits the current code

| Topic | Today | Effect of D |
|---|---|---|
| Create a hospital | Platform Admin only; one insert, no transaction around it (`src/modules/hospitals/services/hospital-admin.service.ts:191-209`; `src/modules/hospitals/repositories/hospital-admin.repository.ts:161-163`) | The hospital and its departments are written in one transaction |
| Write a department | Own Hospital Admin only; Platform Admin gets 403 (`src/modules/hospitals/services/hospital-admin.service.ts:371-406`, `:441-444`) | No change |
| Activate a department | Hospital Admin updates `status` on the existing route | No change |
| Catalogue | `departments`: global, unique names, 12 seeded (`prisma/seed/vocabularies.ts:11-24`) | Read only. Active, not deleted entries are copied |
| Hospital's department | `hospital_departments`: `status` ACTIVE or INACTIVE, optional link to the catalogue (`prisma/schema/14-multihospital.prisma:4-30`) | Rows are created **INACTIVE** with the link set |
| Patient discovery | Shows active departments only (`src/modules/hospitals/repositories/patient-hospital.repository.ts:26`) | Provisioned rows stay hidden until activated |
| Row-level security | Platform scope may already insert `hospital_departments` | No policy change |

**No migration is needed for the basic version.**

One gap to close: when a doctor or staff member is given a department, the code checks that it belongs
to the hospital but not that it is active
(`src/modules/hospitals/repositories/hospital-staffing.repository.ts:272-278`). With D, inactive rows
become normal, so this must be decided (P4).

## 4. D-02 compatibility

D-02 says the Platform Admin role alone gives no right to create a hospital's operational resources, and
that central definitions stay at platform level. D keeps both: the source is the central catalogue, and
no route lets a Platform Admin write a department. Because creating a hospital now also creates rows it
owns, the owner should confirm that this is system provisioning and not an exception to D-02 (P1).

## 5. Idempotency and duplicates

| Case | Rule |
|---|---|
| The copy fails | The whole creation rolls back. No hospital without its departments |
| The copy runs twice for one hospital | The unique key on hospital and name stops duplicates. Existing rows are left as they are |
| The create request is sent twice | **Not protected today.** The route takes no `Idempotency-Key`, and only the email is unique. A retry without an email creates a second hospital, and D would give it departments too. Use the existing idempotency support on this route (P3) |
| The Hospital Admin renames a provisioned row, then adds the old name | Allowed: names differ. Two rows could then link to one catalogue entry. A unique index would prevent it (P5) |
| The catalogue changes later | Existing hospitals do not change. It is a copy, not a live link |
| Hospitals that already exist | Not touched. A backfill would need its own approval |

## 6. Recommendation

**Adopt D, departments only, created INACTIVE.** It gives what pre-staging needs, keeps D-02's ownership
rule, and needs no new permission, setup state or migration. Until it is built, A stays in force.

Acceptance criteria:

1. Creating a hospital creates one INACTIVE department per active catalogue entry, each linked to it, in the same transaction.
2. If any insert fails, no hospital and no department remains.
3. Inactive and deleted catalogue entries are not copied. An empty catalogue still lets the hospital be created.
4. A Platform Admin still gets 403 on every department write, before and after a Hospital Admin is assigned.
5. The hospital's own Hospital Admin can activate, rename and deactivate them. Another hospital's admin gets 403.
6. Patients do not see an inactive department.
7. Repeating a request with the same `Idempotency-Key` returns the first result and creates nothing.
8. One audit event records the provisioning, with the hospital, the number of departments, the source `system_provisioning` and the user who created the hospital. It is written in the same transaction.
9. Existing hospitals are unchanged.
10. The tests also pass as the restricted runtime role.

## 7. Decisions

| # | Item | Recommendation | Decides | Approve / Reject |
|---|---|---|---|---|
| P1 | Option D, recorded as system provisioning, not an exception to D-02 | Approve | Product Owner | Approved 2026-12-30 |
| P2 | Departments start INACTIVE and the Hospital Admin activates each one | Approve | Product Owner | Approved 2026-12-30 |
| P3 | `Idempotency-Key` on hospital creation | Approve, in the same change | Product Owner | Approved 2026-12-30 |
| P4 | May staff be assigned to an inactive department? | No. Refuse with 422 | Product Owner | Approved 2026-12-30 |
| P5 | Unique index on hospital and catalogue entry | Optional, later. Check existing rows first | Database Lead | |
