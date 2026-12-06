# ADR-055 — HTTP optimistic concurrency: `ETag` on reads, `If-Match` on writes

- **Status:** Accepted (owner decision 8, round 2). Number allocated by the lead; registered in `docs/DECISIONS.md` by the lead.
- **Date:** 2026-12-06
- **Scope:** `backend/src/common/http/optimistic-concurrency.ts`, the controllers/services listed in "Rollout", `docs/openapi.json`.
- **Builds on:** PR #181 (D-04 / WS4-L4 server-side OCC: medical-record update and doctor reschedule compare `updated_at` and answer 409 `stale_write`).

## Context

Two staff members (or a staff member and a background job) can hold the same appointment, chart or patient open. PR #181 closed the *request-internal* window (read → write within one request). It cannot see the *editor's* window: the time the user has the screen open. `If-Match` carries the version the user saw into the write.

## Decision

### The version and the tag

No `version` column. `updated_at` (`timestamptz(3)`, Prisma `@updatedAt`) is stamped by every Prisma write to the row; the application issues no raw `UPDATE` on these tables (checked), so it is a sound version.

The tag is **`W/"<epoch milliseconds of updated_at>"`**.

**Weak, not strong.** A strong tag promises byte-identical representations (RFC 9110 §8.8.3). The same row is rendered differently per caller (role masking), per `Content-Encoding`, and intermediaries (including the `compression` middleware) rewrite strong tags to weak. The tag names a *version of the resource*, not a representation. Consequence, stated plainly: RFC 9110 §13.1.1 prescribes *strong* comparison for `If-Match`; this API compares the **opaque tag, ignoring the `W/` prefix**, so a client that echoes the `ETag` exactly as received always matches. This is a documented deviation.

### Where the check happens (atomic)

1. **Early** (service, on the row it read): not current -> 412 with the current `ETag` header. Fails fast, no work done.
2. **Authoritative, in the write itself**, with the version the client named:
   - `UPDATE … WHERE id AND status AND updated_at = $v` (`updateMany`, count 0 = lost): appointment status moves, record status, prescription sign/cancel/discontinue, lab-order transition, reject of a reschedule request, patient `PATCH`;
   - compare under the existing row/doctor lock: record `PATCH` (`FOR NO KEY UPDATE`), doctor reschedule (doctor schedule lock), reschedule-request approval (`FOR UPDATE` on the request row).

   A request that passes the early check and loses the race is therefore a 412 too, never a lost update.

### Status codes (one rule)

| Situation | Status / code |
|---|---|
| `If-Match` present, not current (early or at the write) | **412** `precondition_failed`, `ETag` = current version when known |
| `If-Match` malformed (not `*` / a tag list) | **400** `invalid_if_match` |
| `If-Match` required for the operation and absent | **428** `precondition_required` (infrastructure present, **no operation required yet**) |
| No `If-Match`; server's own read-to-write interleaving detected | **409** `stale_write` (PR #181), unchanged |
| No `If-Match`, state machine refuses | 409 `invalid_status_transition` / `conflict`, unchanged |

`If-Match: *` matches any existing resource. A list matches if any member is current. A well-formed tag that is not ours never matches.

### Emission

`ETag` is set on the single-resource GET and on every successful write response of the covered routes (so a client can chain edits without re-reading). List responses carry no per-item header; the staff reschedule-request list items carry `updatedAt` instead (the tag is `W/"<ms of updatedAt>"`), because that queue has no single-resource GET. The header is added to the CORS exposed list. No existing body field was changed; the only new field is `updatedAt` on `StaffRescheduleRequestView` (same audience as before).

## Rollout (compatibility)

Verified by search: **neither `frontend/` nor `patient-app/` sends `If-Match` or reads `ETag`** today. Requiring it anywhere would break every current client call, so **`If-Match` is optional-but-enforced-when-present on all covered routes** (`IF_MATCH_REQUIRED` is an empty set). Clients ignoring the new header and the new 412 code are unaffected.

Covered (16 write routes, 6 resources):

| Resource | Routes | ETag on GET |
|---|---|---|
| Medical record | `PATCH /medical-records/:id`, `POST …/status` | `GET /medical-records/:id` |
| Appointment (doctor book) | `POST /appointments/:id/{approve,reject,cancel,reschedule,complete,no-show,propose-slots}` | `GET /appointments/:id` |
| Reschedule request (staff queue) | `POST /appointments/reschedule-requests/:id/{approve,reject}` | list items: `updatedAt` |
| Patient demographics | `PATCH /patients/:id` | `GET /patients/:id` (doctor view; masked view has none) |
| Prescription | `POST /prescriptions/:id/{sign,cancel,discontinue}` | `GET /prescriptions/:id` |
| Lab order | `POST /lab-orders/:id/transition` | `GET /lab-orders/:id` |

### Outside the initial rollout (documented, not done)

Record notes/attachments/sign-note, lab results/review/attach, prescription renew/notes/draft edits, patient allergies/alerts/emergency contacts/notes, admin/administration/hospital/insurance/platform-settings/settings PATCH and PUT routes, availability PUT, messaging, AI, role matrix PUT. Each either appends rows (no lost-update hazard) or needs its own `updated_at` plumbing and a client change. Patient-app endpoints (patient booking/cancel/withdraw) are likewise not covered.

## Follow-up: making `If-Match` required (needs a coordinated client change; not done here)

Client (web `frontend/`, and `patient-app/` for any patient-side write when added):
1. Keep the `ETag` response header of every GET/write of a covered resource next to the cached resource (CORS now exposes it).
2. Send `If-Match: <that ETag>` on every covered write; after a success, replace the stored tag with the `ETag` of the write response.
3. Handle **412 `precondition_failed`**: the error body has the standard envelope and the response `ETag` is the current version; reload the resource and let the user re-apply, as the existing `stale_write` (409) handling does (`AppointmentsPage`, `RescheduleRequestsPage`, `useRecordMutations` map `stale_write` to "reload"; map `precondition_failed` the same way).
4. For the reschedule-request queue, derive the tag from the item: `W/"${Date.parse(item.updatedAt)}"`.

Server, after the clients ship: add the operation keys (`record.update`, `record.status`, `appointment.<action>`, `reschedule_request.approve|reject`, `patient.update`, `prescription.sign|cancel|discontinue`, `lab_order.transition`) to `IF_MATCH_REQUIRED`.

## Consequences

- Positive: lost updates across a user's editing session are refused atomically; no schema change, no migration; no current client is affected.
- Cost: a successful unrelated write to the row (any `updated_at` bump) invalidates an in-flight editor's tag, including a status change by a colleague; that is the intended semantics.
- Limit: the tag covers the row's own `updated_at`. A child collection written without touching the parent row does not change it (documented per resource above; record children are written through the record `PATCH`, which bumps it).
- 409 `stale_write` is **kept** for the no-`If-Match` case: it is part of the published contract (`docs/multi-hospital/API_CONTRACT_CHANGES.md`) and the web client branches on it.
