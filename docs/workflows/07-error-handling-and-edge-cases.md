# Error Handling and Edge Cases

## API conventions
- 400/422: validation.
- 401: missing/invalid/expired authentication.
- 403: forbidden role/capability/hospital scope.
- 404: missing or deliberately concealed protected resource.
- 409: conflict or invalid state transition.
- 503: service unavailable (especially AI/provider or external dependencies).

## Common scenarios

| Scenario | Trigger | Expected/actual behavior | User response | Recovery | Status | Evidence |
|---|---|---|---|---|---|---|
| Invalid login | Bad credentials | 401-like auth error, credential lock budget | Generic login error | Retry/reset password | IMPLEMENTED | login/lockout services |
| Account inactive/locked/suspended | Status check | Login refused | Account unavailable message | Admin/owner recovery | IMPLEMENTED/PARTIALLY_CONFIGURED | login.service, account security |
| MFA required | Login success | otp challenge/no refresh cookie | OTP screen | Enter/recovery/resend | IMPLEMENTED | step-up/two-factor |
| Session expired | Access token/refresh invalid | 401/lock/unconfirmed | Login/lock/unconfirmed | Refresh/re-login | IMPLEMENTED | refresh/token/mobile root |
| Role changed | Permission/matrix update | New effective permissions next resolution | Hidden route/403 | Re-login if needed | IMPLEMENTED | permission resolver |
| Permission denied | Missing capability | 403 | Forbidden page | Role/admin grant | IMPLEMENTED | authz guards |
| Missing hospital context | Hospital-scoped route | 403 `hospital_scope_required` or 404 | Scope unavailable | Affiliation/hospital assignment | IMPLEMENTED | hospital context/reschedule |
| Patient not linked | Booking/personal AI | 422/not linked | Link-record prompt | Generate code/claim | IMPLEMENTED | patient booking/context/link |
| Slot no longer offered | Booking stale preview | slot_not_found/slot_taken 409 | Choose another slot | Re-read day | IMPLEMENTED | booking repository |
| Concurrent slot booking | Idempotency/race/unique trigger | Conflict 409 | Try another slot | Re-query | IMPLEMENTED | slot conflict/unique migrations |
| Open appointment limit | >5 open future | 409 `appointment_limit_reached` | Cancel/complete one | Retry after state change | IMPLEMENTED | patient policy |
| Insurance not covered | No valid provider coverage | 422 `insurance_not_covered` | Booking refused | Verify/provider coverage | IMPLEMENTED | patient booking |
| Patient cancels at start/past | Cancel after start | Conflict | Cancel unavailable | No retry | IMPLEMENTED | patient policy |
| Appointment invalid transition | State/role/action mismatch | 409 `invalid_status_transition` | Refresh detail | Reload | IMPLEMENTED | status machine |
| Reschedule already pending | Duplicate request | 409/refusal | Existing request | Withdraw or wait | IMPLEMENTED | reschedule policy |
| Reschedule request expired | 48-hour cutoff | superseded | Request no longer pending | Create new request | IMPLEMENTED | reschedule sweep/service |
| Doctor unavailable/stranded | Employment/time off changes | Refusal or stranded appointment handling | Changed availability | Reassign/admin action | IMPLEMENTED/PARTIAL_UI | stranded appointments |
| AI provider unavailable | No key/adapter | 503 `service_unavailable` | Unavailable state | Configure provider/retry | IMPLEMENTED | AI module |
| AI timeout/circuit open | Deadline/repeated failures | Stream done/error or circuit open | Retry unavailable | Wait/cooldown | IMPLEMENTED resilience | resilient gateway |
| AI red flag | Emergency-like input | Local escalation answer, no model call | Escalation guidance | Contact emergency services | IMPLEMENTED local policy | patient red flags |
| Record save fails | Scope/validation/state/file issue | 4xx/5xx | Inline/save error | Fix fields/retry | PARTIALLY_IMPLEMENTED UI | record service |
| File upload fails | size/type/storage/malware | 4xx/503 | Upload error | Re-upload/check file | IMPLEMENTED backend | files service |
| Notification delivery fails | Mail/provider/dead letter | Job dead-letter/replay | In-app state may remain | Replay/operator action | PARTIALLY_IMPLEMENTED | notification jobs |
| SMS/push unavailable | no provider/Push credentials | Stub/no delivery | No promise | Configure provider | NOT_IMPLEMENTED | `.env.example`, patient comments |
| Network offline | Mobile/SPA request fails | Offline banner/cache behavior | Offline/read-only state | Retry/sync | PARTIALLY_IMPLEMENTED | patient offline components |
| Concurrent edit | stale record/status | 409/conflict | Refresh | Reload/resubmit | PARTIALLY_IMPLEMENTED | status services/repositories |
| Database migration constraint | invalid data/transition | Constraint/trigger refusal | 409 or 500 depending path | Admin repair/migration | IMPLEMENTED at DB | migrations/triggers |
