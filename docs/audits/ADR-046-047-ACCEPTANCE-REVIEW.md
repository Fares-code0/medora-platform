# ADR-046 and ADR-047: acceptance review

| | |
|---|---|
| Date | 2026-12-23 |
| Reviewed | [ADR-046 and ADR-047](../DECISIONS.md), both **Proposed**, against `main` `fce4e1f` |
| Method | Read the ADRs, code, migrations and tests. Applied all 125 migrations to an empty PostgreSQL 19 database and read its catalog. No application test was run for this review; test names below are evidence by reading |
| Changes made | Dated corrections in both ADRs. No code, schema or decision changed |

Paths are under `backend/`, except `docs/` and `.github/`, which are at the repository root.

> **Owner decisions, 2026-12-23, after this review.** ADR-046 is accepted only after an independent,
> qualified human review ([evidence sheet](ADR-046-EVIDENCE-SHEET.md)). ADR-047 rule 4 is to be replaced
> by treatment-relationship access, and keeping it meanwhile needs Security Lead and Clinical Lead approval
> ([proposal](../multi-hospital/TREATMENT_RELATIONSHIP_ACCESS.md)). Section 1 below is the reviewer's
> earlier opinion.

## 1. Recommendation

| ADR | Recommendation |
|---|---|
| ADR-046 | **Accept**, with the 2026-12-23 timing correction. No code change is needed first |
| ADR-047 | **Accept once the owner confirms two points** (section 3, items 1 and 2). The factual errors are already corrected in the ADR |

Acceptance says the design is right. It does not say the system is ready for production: the production
steps in ADR-047 have not been run.

## 2. ADR-046

### 2.1 What was wrong

The ADR's header still said it "interprets" the API rule that permission changes apply at the next token
issue. Rule 5 and the code apply them on the next request. The header was written for the first version
and was not updated when rule 5 was replaced on 2026-11-23.

| # | Statement | Finding | Evidence |
|---|---|---|---|
| 1 | Changes "apply at next issue" (header) | Wrong for enforcement; true only for the token's display claim | `src/modules/auth/guards/access-token.guard.ts:104-109`; `src/shared/authz/permission-resolver.service.ts:103`; `test/roles-permissions.e2e-spec.ts:740` |
| 2 | The guard resolves "from the database" (rule 5) | It reads the version-keyed Redis entry first, kept for 5 minutes | `src/shared/authz/permission-resolver.service.ts:103-118`; `in-memory-permission-cache.ts` `PERMISSION_CACHE_TTL_MS` |
| 3 | "Every change" bumps the version (rule 5) | Hospital status does not; it is read live. A release that changes ceilings in code does not either | `src/shared/authz/prisma-role.repository.ts` `standingOf`; `test/hospital-staffing.e2e-spec.ts:643` |
| 4 | After a role change, the client's next move is one refresh (rule 1) | The refresh is refused too, because the family is revoked | `test/account-security.e2e-spec.ts:1008` |
| 5 | A role change is "the one" change that ends every session (alternatives) | At least five other changes do | `src/modules/hospitals/repositories/hospital-staffing.repository.ts:376-603` |

The ADR now has a table of what is immediate, what waits for the next request and what is bounded by
time, with the failure modes.

### 2.2 Open points, none blocking

| Point | Class |
|---|---|
| A release that narrows a ceiling or lock can be outlived by cached entries for up to 5 minutes. Clear the permission cache on release, or add a catalogue version to the key | Can follow |
| No test covers a change that commits while an assistant stream is open. The stream is bounded by its deadline | Can follow |
| Stale text elsewhere: `backend/docs/BACKEND_API_CONTRACT.md:116`, `backend/docs/CACHING.md:14`, comments in `permission-resolver.service.ts`, `permission.service.ts` and `in-memory-permission-cache.ts`, and row G4 in `docs/multi-hospital/BACKEND_ENFORCEMENT_INVENTORY.md:64` | Can follow |

## 3. ADR-047: findings, in order of importance

| # | Finding | Evidence | Class |
|---|---|---|---|
| 1 | **Doctor reach conflicts with a later owner decision.** Rule 4 admits any doctor in standing at the patient's hospital. Decision O5 (2026-12-09) says employment alone is not enough | `src/shared/authz/prisma-patient-assignment.repository.ts` `clinicalReach`; `docs/adr/ADR-054-clinical-exposure-boundaries.md:163,189` | **Must fix before acceptance:** the owner confirms rule 4 as the interim rule, with O5 to follow, or holds acceptance until O5 is built |
| 2 | **The database does not separate staff categories within a hospital.** ADR-047 did not say so. The API refuses laboratory, pharmacy and nurse accounts; the database rule is missing | `docs/adr/ADR-053-global-hospital-policy.md:145`; migration `20261206100000` `non_clinical_actor_ctx` | **Must fix before acceptance:** the ADR now states the limit; the owner accepts it as tracked. The rule itself follows in ADR-063, before any of these roles gets clinical routes |
| 3 | **Three factual errors.** 74 RLS tables (now 134); three tables said to have no RLS (they have it); primary doctor per hospital said to be undecided (decided and enforced) | Catalog; migrations `20261205122000`, `20261205123000`, `20261205124000`, `20261205140000` | **Must fix before acceptance:** done in the ADR on 2026-12-23 |
| 4 | **Platform Admin operational reads.** Rule 3 refuses a Platform Admin on hospital functions. The owner later approved audited cross-hospital operational reads | `docs/adr/ADR-061-owner-product-and-operational-decisions.md` §2 item 2; `docs/multi-hospital/IMPLEMENTATION_CONTRACTS.md` §2 | Can follow. Today's behaviour is stricter, and the later decision needs its own design |
| 5 | **Exceptional Access needs one approver today.** The owner chose two for the future | `docs/adr/ADR-059-break-glass-infrastructure.md:269`; ADR-061 §7 | Can follow. The owner has said current behaviour stands until a new design is approved |
| 6 | **Custom roles get no hospital context.** Rule 1 says a custom role confers capability at its hospital, but the resolver matches system role codes only, so hospital rows stay hidden | `src/shared/authz/tenant-context.resolver.ts:25,49-80` | Can follow (#134). It fails closed |
| 7 | **One affiliation at a time.** ADR-061 §10 allows staff several hospitals; a unique index allows one | Index `hospital_staff_affiliations_one_active_per_staff_key`; ADR-062 D-261-05 | Can follow. The owner made this conditional on the existing model |
| 8 | **`system` scope is the widest trust.** 86 lines in `src` call `runAsSystem`. A mistake at one of them is not caught by RLS | `src/shared/database/tenant-scope-callsites.spec.ts`; `docs/multi-hospital/RLS_BACKEND_CONTRACT.md` "Residual risk" | Can follow. New call sites fail a test until reviewed; keep that gate |
| 9 | **Owner credential bypasses RLS.** No table uses FORCE, by choice | Catalog: 0 forced; `src/shared/database/runtime-role.check.ts` | Can follow. The service refuses to start on such a role in production and staging. Revisit if anything else uses the credential |
| 10 | **Leftover shadow comparison and stale comments.** `PatientScopeService` still describes reach by assignment and calls its rule "legacy" | `src/shared/authz/patient-scope.service.ts:12-23,90`; `HOSPITAL_SCOPE_SHADOW_COMPARISON` defaults to off | Can follow. Misleading to a reader, no effect on access |
| 11 | **RLS counts disagree across documents:** 74, 86 and 118, against 134 in the catalog | `docs/multi-hospital/RLS_DESIGN.md:3`, `docs/multi-hospital/RLS_BACKEND_CONTRACT.md:107`, `docs/privacy/DATA_INVENTORY.md:22` | Can follow. Point to the catalog test instead of a number |

## 4. ADR-047: what was checked and holds

| Area | Result | Evidence |
|---|---|---|
| Authorization derived on the server | Holds. Ceilings are applied last; the token's list is never used | `src/shared/authz/permission-resolver.service.ts`, `authz-policy.ts`; `authz-policy.ceiling-parity.spec.ts` |
| Standing read on every request | Holds | `src/shared/authz/authorization.guard.ts:120-129` |
| One active employment per doctor | Enforced by a unique index | `doctor_employments_one_active_per_doctor_key` |
| Tenant context never taken from the client | Holds. The context is also signed | `tenant-context.resolver.ts`; `test/db-privilege-signed-context.e2e-spec.ts` |
| Coverage of the signature policy | On all 134 RLS tables | Catalog |
| Every read route classified for audit | Holds. An unclassified read route fails a test | `test/phi-read-audit.e2e-spec.ts:228` |
| Transfer across hospitals refused | Holds | `src/modules/appointments/services/appointment-oversight.service.ts:336,417` |
| Restricted-role tests in CI | A dedicated job runs them | `.github/workflows/ci.yml` "E2E as restricted runtime role" |

## 5. Dependencies and operations

These do not block acceptance. They block production use.

- Provision the runtime role and the audit maintenance role in each environment.
- Install the context-signing key. The service refuses to start in staging and production without it.
- Delete the development and test administrator accounts.
- Run and review the ownership backfill. Legacy rows stay hidden until then.

## 6. Not verified

- No application or end-to-end test was run for this review.
- No deployed environment was inspected.
- The wording the owner had in mind for ADR-046 was not quoted in the request. All five timing errors
  found were corrected.
