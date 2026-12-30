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

## Rationale

- **`updated_at` as the version** keeps the change schema-free and migration-free; every Prisma write already stamps it, and the compare-and-set is a predicate on a column the write changes anyway.
- **Compare and write in one atomic step** is the only form that survives two simultaneous requests: an early compare on a row read earlier is advisory (fast failure, current tag in the response), the authoritative compare is part of the write (`UPDATE … WHERE updated_at = $v`) or is made under the row/doctor lock that the write already holds.
- **412 rather than 409** for a stale `If-Match`: the client stated a precondition and it failed (RFC 9110 §13.1.1). 409 `stale_write` / `conflict` is kept for requests that carry no `If-Match`, so no existing client sees a changed status.
- **Optional-but-enforced-when-present** because no current client sends the header (see Rollout).

## Scope

In: the 16 write routes of the six resources in "Rollout" (record PATCH + status, appointment status moves and reschedule, reschedule-request approve/reject, patient PATCH, prescription sign/cancel/discontinue, lab-order transition) and the `ETag` header on their single-resource reads and write responses. Out: everything under "Outside the initial rollout", the patient-app endpoints, and any change to a request or response body other than `updatedAt` on `StaffRescheduleRequestView`.

## Implementation status (2026-12-06)

Implemented and covered by `backend/test/if-match-concurrency.e2e-spec.ts` and `backend/src/common/http/optimistic-concurrency.spec.ts`.

Atomicity audit (every If-Match route; the compare is never a separate read-then-write):

| Route family | Authoritative compare |
|---|---|
| Appointment approve / reject / cancel / complete / no-show / propose-slots | `updateMany WHERE id AND status AND updated_at` in `transitionIn`; terminal moves also hold the doctor schedule lock |
| Appointment reschedule | compared under the doctor schedule lock and again in the move's `WHERE` |
| Reschedule request approve | `updated_at` compared under `FOR UPDATE` on the request row (after the doctor lock) |
| Reschedule request reject | `updateMany WHERE id AND status='pending' AND updated_at …` |
| Medical record PATCH | compared under `FOR NO KEY UPDATE` row lock in the write transaction |
| Medical record status | `updateMany WHERE id AND status AND updated_at` |
| Patient PATCH | `updateMany WHERE id AND updated_at` (only when the header is present) |
| Prescription sign / cancel / discontinue | `updateMany WHERE id AND status AND updated_at` |
| Lab-order transition | `updateMany WHERE id AND status AND deleted_at IS NULL AND updated_at` |

No route needed an atomicity fix. Two ordering fixes were made so that a *concurrent decision* surfaces as 412, not 409, when the request carried `If-Match`: reschedule-request approve now compares the version under the lock before the `pending` check, and reject re-reads the request after a lost compare-and-set and answers 412 (with the current tag) whenever its version differs, not only while it is still pending. Requests without `If-Match` keep their 409 `not_pending` answers unchanged.

Concurrency tests (no gates or mocks; `Promise.all` against the live app): for each family, simultaneous requests with one ETag give exactly one 2xx and the rest 412 `precondition_failed`; the persisted row is the winner's; side-effect rows (record version, timeline/event rows, outbox events) number exactly one; and the row's tag after the race equals the winner's response tag (one write). The no-`If-Match` counterparts show the pre-existing behaviour (409, or a second valid edit when serialised; never 412).

Known limit: a 412 raised by the early check carries the current `ETag`; a 412 raised by the write itself (the loser read before the winner committed) carries none, since that path has not re-read the row. The client reloads either way. Attaching the tag to the late 412 would need a re-read in each service and is listed below.

Malformed `If-Match` (unquoted, empty, unterminated quote, garbage in a list, `*` inside a list) is 400 `invalid_if_match` and writes nothing. `W/` is accepted and ignored in comparison; `*` matches any existing resource and a missing resource is still 404.

## Security implications

- Closes lost updates on clinical data (charts, prescriptions, lab orders, appointments): a stale editor can no longer overwrite a colleague's change.
- The tag is a millisecond timestamp. It discloses the time of the last write to a row the caller can already read; it is not a secret and grants nothing (the header is only a precondition; authorisation and scope checks run before it and are unchanged).
- The 412 response and its `ETag` are produced only after the caller has been authorised for the resource and reached it in scope, so the header cannot be used to probe resources the caller cannot read (out-of-scope resources remain 404).
- Because `If-Match` is not yet required, a client or script that omits it is not protected; the protection is opt-in until the clients ship (below).

## Outstanding owner decisions

1. Make `If-Match` **mandatory** (428 `precondition_required`) per operation, after the web client and patient app send it. Infrastructure present (`IF_MATCH_REQUIRED`, currently empty). Not enabled: it would break every current client.
2. Whether the late 412 (lost at the write) must also carry the current `ETag` (extra read per route).
3. Whether to extend coverage to the routes listed under "Outside the initial rollout".
4. Strong vs weak tag: the documented deviation (weak tag, `W/` ignored) is kept unless the owner prefers strict RFC 9110 strong comparison.

## Production rollout pending

Nothing here is deployed. Rollout order: (1) deploy the server change (safe: optional header, no schema change, no migration); (2) ship the `frontend/` and `patient-app/` changes described in "Follow-up"; (3) only then populate `IF_MATCH_REQUIRED` operation by operation and re-run the concurrency suite. Monitor 412 and 400 `invalid_if_match` rates after step 2.

## Owner decision, 2026-12-30: outstanding decision 3

Approved for three resources: hospital policies, announcements and document templates (#534). The header stays optional, with the
rules of this ADR: an old version answers 412 with the current `ETag`, and a request without the header behaves as before.
These resources have no single-item GET, so the client builds its first tag from `updatedAt` in the list; announcement and
template lists must therefore return `updatedAt`. No schema change is needed.

**Implemented** in the same change (`administration-if-match.e2e-spec.ts`), on `PATCH /administration/{policies,announcements,document-templates}/:id`.
Two edits through these routes never share a tag; a write made directly in the database still can.

Still open: decisions 1, 2 and 4, and every other route under "Outside the initial rollout". The web forms are protected only
once they send the header and handle 412 (Frontend). Record: [DECISIONS.md](../DECISIONS.md#owner-decision-record--approval-of-2026-12-30).
