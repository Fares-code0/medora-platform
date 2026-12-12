# Soft-delete write audit (issue #280)

The soft-delete client extension (`src/shared/database/soft-delete.ts`) adds
`deletedAt: null` to **reads only** (`findMany`, `findFirst`,
`findFirstOrThrow`, `count`, `aggregate`). `update`, `updateMany`, `delete`,
`deleteMany` and `upsert` are not filtered, so a write that matches by id acts
on a removed row unless its own `where` names `deletedAt`. PR #279 found the
first instance (a removed allergy could be edited and removed again).

This document is the result of auditing every such write on a soft-deleted
model, and of the guard added so it stays fixed. Audited at `origin/main`
`9db7b75`.

## Method

1. **Models.** The 48 models whose Prisma block declares a `deletedAt` field,
   read from `prisma/schema/*.prisma` (`eslint-rules/soft-delete-model-names.mjs`;
   `test/soft-delete-write-lint.e2e-spec.ts` proves the list equals the
   generated client's own column metadata).
2. **Sites.** Every call of `update`, `updateMany`, `delete`, `deleteMany` or
   `upsert` on one of those delegates under `src/`, found with the ESLint rule
   itself (it reports a call whose `where` does not mention `deletedAt`). Specs
   and e2e fixtures are out of scope. 90 sites were reported.
3. **Classification.**
   - **fixed**: a user-reachable path (or a race on one) could modify a removed
     row; `deletedAt: null` was added to the `where`. The existing not-found
     handling (count 0 -> 404) is unchanged, so a removed row answers exactly as
     an unknown id (the #279 pattern).
   - **safe**: the row was just read live (and locked, or inside the same
     transaction), or the path intentionally targets removed rows (revive,
     purge, sweep), or the write is an `authzVersion` bump that must reach the
     account whatever its state. Annotated in code with
     `// eslint-disable-next-line local/soft-delete-write-where -- <reason>`.
   - **follow-up**: not fixed here (file owned by another workstream); listed
     below.

## Result

| | Sites |
|---|---|
| fixed | 42 |
| safe, annotated in code | 36 |
| ai: safe, resolved by the rule's `...LIVE` spread | 4 |
| ai: lock/touch `update` by id, follow-up | 4 |
| appointments: follow-up | 4 |
| **reported by the rule on first run** | **90** |

No restore, purge, retention or cleanup behaviour was changed.

## Fixed (user-reachable)

Each has a regression e2e (`test/soft-delete-writes-*.e2e-spec.ts`): a removed
row answers 404 and is left byte-identical; a live row behaves as before. Every
test was also run against the unfixed repositories and failed there.

| Model | Route / path | File | Fix |
|---|---|---|---|
| PatientClinicalAlert | `PATCH /patients/:id/alerts/:alertId` | `patients/repositories/patient.repository.ts` `updateAlert` | `deletedAt: null` |
| Patient | `PATCH /patients/:id` with `If-Match` (compare-and-set) | `patient.repository.ts` `update` | `deletedAt: null` (a miss re-reads, which 404s) |
| PatientMedicalHistory | `DELETE …/history/:eventId` | `patients/repositories/patient-tabs.repository.ts` | `deletedAt: null` |
| PatientEmergencyContact | `PATCH/DELETE …/emergency-contacts/:contactId`, and the "demote the other primary" writes | `patient-tabs.repository.ts` | `deletedAt: null`; see the side effect below |
| PatientNote | `PATCH …/notes/:noteId`, `POST …/notes/:noteId/sign` | `patient-tabs.repository.ts` | `deletedAt: null` |
| StaffMember, Department, Room, Resource | `PATCH/DELETE /administration/{staff,departments,rooms,resources}/:id` | `administration/repositories/directory.repository.ts` | `deletedAt: null` |
| Holiday, StaffShiftAssignment | `DELETE /administration/{holidays,shifts}/:id` | `administration/repositories/operations.repository.ts` | `deletedAt: null` |
| QueueEntry, WaitingRoomEntry | `POST /administration/queue/:id/{remove,assign-room}`, `waiting-room/:id/{call,seat}` | `operations.repository.ts` | `deletedAt: null` |
| Announcement, Policy, DocumentTemplate | `PATCH/DELETE /administration/{announcements,policies,document-templates}/:id` | `operations.repository.ts` | `deletedAt: null` |
| Message | `PATCH /conversations/:id/messages/:messageId`, retry-failed, delivery and read receipts | `messaging/repositories/message.repository.ts` | `deletedAt: null` |
| Prescription | signature (`signWithin`), discontinue, expiry sweep, refill-due pass; child `PatientMedication` / `RecordMedication` status moves | `pharmacy/repositories/prescription.repository.ts` | `deletedAt: null` |
| MedicalRecord | status compare-and-set (`transitionStatus`) | `medical-records/repositories/record.repository.ts` | `deletedAt: null` |
| RecordNote | `POST …/notes/:noteId/sign` | `record.repository.ts` | `deletedAt: null` |

### Defects the audit found beyond the 404

- **A discarded prescription draft could be signed.** A discarded draft keeps
  `status = DRAFT` and gains `deleted_at`, so the signature's
  `UPDATE … WHERE status = 'DRAFT'` matched it and wrote a `PRESCRIBED`
  timeline event and a current-medication row. The service reads the draft
  first, so only a race reaches it; `soft-delete-writes-clinical` drives the
  repository directly and failed before the fix.
- **A failed emergency-contact edit demoted the patient's primary contact.**
  `updateContact` demoted the current primary *before* writing the target and
  returned `null` (404) without rolling back, so `PATCH` of an unknown or
  removed contact with `isPrimary: true` committed the demotion and left the
  patient with no primary contact. The transaction now rolls back when the
  target matches nothing (`ContactNotFound`). This also affected unknown ids on
  `main`, not only removed rows.

## Safe, annotated in code

All carry an `eslint-disable-next-line local/soft-delete-write-where -- reason`
comment; the reason is the one stated here.

| Site | Reason |
|---|---|
| `patients/…/patient-account-link.repository.ts` link (`patient.update`), unlink (`patient.update`) | patient row locked `FOR UPDATE … deleted_at IS NULL` earlier in the transaction |
| same file, `user.update` (authzVersion), `aiConversation.deleteMany` | the bump must take effect whatever the row state; unlinking purges personal AI threads, removed ones included, by design (R-04) |
| `patients/…/patient.repository.ts` `update`, `deactivate` | resolved through the filtered `requireReachable` first (a removed chart already 404s); the optimistic-lock variant was fixed instead |
| `patients/…/patient-tabs.repository.ts` `file.update` | file read live earlier in the same transaction; adopts it into the chart's hospital |
| `medical-records/…/record.repository.ts` `medicalRecord.update` | `lockForWrite` took the row `FOR NO KEY UPDATE … deleted_at IS NULL` in the transaction |
| same file, `file.update` | file read live earlier in the transaction |
| same file, `recordAllergy.upsert` | re-adding an allergen revives its removed row on purpose (`deletedAt: null` in the update data) |
| same file, `recordTreatmentPlanItem.deleteMany` | an edit replaces the whole plan, hard-deleting every item as it always has; the application never soft-deletes plan items |
| `labs/…/lab-result.repository.ts` `labResult.upsert` | re-entering an analyte revives a removed result on purpose |
| `files/…/file.repository.ts` `markScanned`, `markObjectRemoved` | system jobs: the virus scan records its verdict for a stored object, and the orphan sweep marks the object of an already-removed file as collected (targets removed rows by design, M25.5) |
| `messaging/…/message.repository.ts` `conversation.update` | bumps the clock of a thread the sender was admitted to by a filtered read; nothing writes `conversations.deleted_at` |
| `doctors/…/admin-doctor.repository.ts` `doctor.update` x2 | doctor read live (`deletedAt: null`) a few lines above in the same transaction |
| same file, `user.update` x2, `hospitals/…/hospital-staffing.repository.ts` `bump`, `users/…/roles.repository.ts` x2 | `authzVersion` bumps; they must invalidate cached permissions for the account whatever its row state |
| `users/…/self-profile.repository.ts` `doctor.update` x3 | the caller's own doctor profile, resolved by a filtered read in the request |
| `users/…/account.repository.ts`, `platform-user.repository.ts`, `auth/…/two-factor.service.ts` x2, `identity.repository.ts`, `admin-invitation.service.ts` | `users.deleted_at` is never written by the application (accounts are deactivated by status); the caller or target was resolved by a filtered read |
| `auth/services/admin-bootstrap.service.ts` `user.deleteMany` | purge of abandoned, never-authenticated admin shells (inactive, role-scoped), by design |
| `hospitals/…/hospital-admin.repository.ts` x4 | hospitals, clinics, locations and departments are deactivated by status; nothing writes their `deleted_at`, and the service reads the row through a filtered read first |

These "safe because nothing writes `deleted_at`" entries are the weakest class
(`User`, `Conversation`, `Hospital`, `Clinic`, `HospitalLocation`,
`HospitalDepartment`, `Appointment`, `Message`, `RecordNote`): they are correct
today and stop being correct the day a removal path is added. The rule keeps
them visible, and the comment is the place to revisit.

## Follow-up (files owned by other workstreams, not edited)

`eslint.config.mjs` turns the rule **off** for `src/modules/ai/**` and
`src/modules/appointments/**` until their owners fix or annotate these; remove
that override block afterwards.

| Site | Assessment | Suggested change |
|---|---|---|
| `ai/repositories/ai-conversation.repository.ts` `rename`/`softDelete` (`…LIVE` spread) | safe (already live-filtered; the rule resolves the spread) | none |
| `ai/repositories/patient-ai-conversation.repository.ts` `rename`/`softDelete` (`…PATIENT_LIVE` spread) | safe | none |
| `ai/…/ai-conversation.repository.ts:275`, `patient-ai-conversation.repository.ts:162,226,331` `aiConversation.update({ where: { id } })` | touches `updatedAt` to bump or lock the thread in a transaction that read it live; no defect reachable by a client | annotate with a reason, or `where: { id, deletedAt: null }` and map P2025 to 404 |
| `appointments/repositories/appointment.repository.ts:690` (status transition CAS), `:1237` (reassign) | no application path writes `appointments.deleted_at`; hardening | add `deletedAt: null` to both `where`s |
| `appointments/repositories/patient-booking.repository.ts:804` (cancel), `:1310` (reschedule) | same | same |

## Not covered by the rule (reviewed by hand)

- Raw SQL: no `UPDATE` / `DELETE` of a soft-deleted table outside migrations
  and the retention functions (`patient_account_link_codes` is not soft-deleted).
  Retention, purge and restore paths live in SQL and the jobs module and were
  not changed.
- A delegate bound to a variable or destructured (`const { patient } = tx`) is
  invisible to a name-based rule. The code base reaches Prisma through
  `<x>.<model>.<method>` everywhere today.
- Nested writes (`update: { children: { updateMany: … } }`) are not inspected.
  None targeting a soft-deleted child was found by search.
- `findUnique` / `findUniqueOrThrow` are not filtered by the extension either
  (see its header); that is a read-side decision, unchanged here.

## The guard

`eslint-rules/soft-delete-write-where.mjs`, enabled as
`local/soft-delete-write-where` (error) for `src/**/*.ts` except specs.

- Reports `update`, `updateMany`, `delete`, `deleteMany`, `upsert` on a
  soft-deleted model delegate whose `where` does not mention `deletedAt` (or
  `ONLY_DELETED`, or a same-file object spread that does, e.g. `...LIVE`).
  `deletedAt` only in `data` does not count.
- The model list is derived from the schema at lint time, so a model added
  later is covered with no edit.
- A legitimate site states its reason on the line above; a bare disable is
  visible in review.
- Tests: `test/soft-delete-write-lint.e2e-spec.ts` (RuleTester cases plus the
  model-list-equals-client check).

False-positive and false-negative profile: it is name based and per call, so
an imported `LIVE` constant is reported (annotate or inline it), and an aliased
delegate is missed. Both are listed above rather than hidden.

## Is a follow-up refactor warranted?

Yes, but later and small, not now:

1. **A shared `liveWhere` helper** (or having the extension export the
   `{ deletedAt: null }` fragment) is a cosmetic gain: the rule already makes
   the intent mechanical.
2. **Option 1 (filter writes in the extension)** only after the rule has been on
   for a release: the annotated "safe" table is the exact list of paths that
   would need an opt-out (revives, purges, sweeps, bumps). It is feasible for
   `updateMany` / `deleteMany`; `update` / `delete` need the extended-where
   form and a P2025 to 404 mapping everywhere, which is the larger change.
3. Retire the `ai` / `appointments` override block once those modules are
   annotated.
