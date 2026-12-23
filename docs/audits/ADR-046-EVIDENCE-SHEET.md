# ADR-046: evidence sheet for the independent reviewer

| | |
|---|---|
| Date | 2026-12-23 |
| Reviewed | [ADR-046](../DECISIONS.md) as corrected on 2026-12-23, against `main` `2d33aef` |
| Status of the ADR | **Proposed.** Nothing here changes that |
| Owner decision, 2026-12-23 | ADR-046 can be accepted only after an independent, qualified human reviewer confirms the correction. This replaces the "Accept" recommendation in the [acceptance review](ADR-046-047-ACCEPTANCE-REVIEW.md) |
| Purpose | One row per claim, with the code and the test, so the reviewer can confirm or reject each one |

Paths are under `backend/`. Line numbers are at `2d33aef`.

**Result: no claim was found to be wrong. Seven points have no test, or only a partial one (section 3).**

## 1. Claims, code and tests

Mark each row Confirmed or Rejected.

| # | Claim | Code | Test | Reviewer |
|---|---|---|---|---|
| **Sessions** | | | | |
| 1 | Every request reads the session, account status, role and permission version from PostgreSQL. The token alone is never enough | `src/modules/auth/guards/access-token.guard.ts:103-109`; `src/modules/auth/services/session.service.ts:642-669` | `src/modules/auth/guards/access-token.guard.spec.ts:134`, `:145` | |
| 2 | After logout, revocation or suspension, the next request is 401 | `src/modules/auth/services/session.service.ts:642-669` | `test/session-validation.e2e-spec.ts:138`, `:176`, `:207`, `:232` | |
| 3 | Logout works even when the session is already over | `src/modules/auth/guards/access-token.guard.ts:96-101` | `src/modules/auth/guards/access-token.guard.spec.ts:157`, `:168` | |
| 4 | A role change ends every session in the same transaction, whoever writes it | `prisma/migrations/20261125103000_authz_version_database_enforcement/migration.sql:143-162` | `test/account-security.e2e-spec.ts:1008`; `test/users-account.e2e-spec.ts:598` | |
| 5 | Ending or transferring an employment, ending an affiliation, and changing an administrator scope end every session in the same transaction | `src/modules/hospitals/repositories/hospital-staffing.repository.ts:375-605` | `test/hospital-staffing.e2e-spec.ts:208`, `:239`, `:291`, `:443`. Ending a staff affiliation: see U3 | |
| **Permission timing** | | | | |
| 6 | The guard ignores the token's `permissions` claim and asks the resolver | `src/shared/authz/authorization.guard.ts:139`; `src/shared/authz/permission-resolver.service.ts:103-119` | `test/roles-permissions.e2e-spec.ts:740` | |
| 7 | A matrix, custom-role or per-user change applies on the next request, with the same token | `prisma/migrations/20261125103000_authz_version_database_enforcement/migration.sql:47-140` | `test/permission-version.e2e-spec.ts:122`, `:161`, `:200`, `:208` (the version rises); `test/roles-permissions.e2e-spec.ts:740` (the next request) | |
| 8 | Nothing can lower the permission version | `prisma/migrations/20261125103000_authz_version_database_enforcement/migration.sql:28-45` | `test/permission-version.e2e-spec.ts:304` | |
| 9 | Doctor standing, employment and hospital status are read on every request, not cached across requests | `src/shared/authz/authorization.guard.ts:125-129`; `src/shared/authz/prisma-role.repository.ts:176-249` | `test/hospital-staffing.e2e-spec.ts:166`, `:643` | |
| 10 | The tenant context is resolved again on every request | `src/shared/authz/authorization.guard.ts:165`; `src/shared/authz/tenant-context.resolver.ts:36-86` | `test/dr05-resource-scope.e2e-spec.ts:233` | |
| 11 | `GET /auth/session` shows the token's permissions, so they can lag by up to `JWT_ACCESS_TTL` (900 s by default). Display only | `src/modules/auth/services/session-user.service.ts:76-91`; `src/config/env.schema.ts:164` | None for the delay itself (U7) | |
| **Cache** | | | | |
| 12 | The key is user, role and version, so a changed version cannot match an old entry | `src/shared/authz/permission-resolver.service.ts:235-238` | `src/shared/authz/permission-resolver.service.spec.ts:293`, `:304` | |
| 13 | Entries live for 5 minutes | `src/shared/authz/in-memory-permission-cache.ts:29` | `src/shared/authz/redis-permission-cache.spec.ts:61` | |
| 14 | Redis failure or a 250 ms timeout counts as a miss, and PostgreSQL answers | `src/shared/authz/permission-resolver.service.ts:193-208`; `src/shared/authz/redis-permission-cache.ts:58` | `src/shared/authz/permission-resolver.service.spec.ts:344`; `src/shared/authz/redis-permission-cache.spec.ts:128` | |
| 15 | A failed eviction does not undo the change or keep the old answer reachable | `src/shared/authz/permission-resolver.service.ts:216-222` | `src/shared/authz/permission-resolver.service.spec.ts:350` | |
| 16 | If overrides cannot be read, the request fails. The role's default set is not used instead | `src/shared/authz/permission-resolver.service.ts:180-191` | `src/shared/authz/permission-resolver.service.spec.ts:360` | |
| **Work already started** | | | | |
| 17 | A running request finishes under its original decision. An assistant stream is limited by `AI_GATEWAY_DEADLINE_MS` (120 s default, 600 s maximum) | `src/config/env.schema.ts:322` | None (section 3) | |
| 18 | An issued file link works for at most 60 s | `src/shared/files/file-storage.types.ts:125` | `src/modules/users/services/self-profile.service.spec.ts:114` (profile photo only) | |

## 2. Test runs behind this sheet

Run on `main` `2d33aef`, PostgreSQL 19, on 2026-12-23. The working tree was clean afterwards.

| Run | Scope | Result |
|---|---|---|
| 1. Owner connection | 11 end-to-end files, plus the unit tests of `src/shared/authz`, the token guard and the session payload | 529 passed, 0 failed |
| 2. Restricted runtime role | 14 end-to-end files on sessions, permissions, staffing, isolation and row-level security | 307 passed, **7 failed**. Each failure was the 5 s test time limit, on a heavily loaded machine |
| 3. Restricted runtime role | The 3 files with failures, plus `test/reassignment-candidates.e2e-spec.ts`; 60 s limit, one worker | 76 passed, 0 failed |

`test/permission-version.e2e-spec.ts` always uses the owner connection, by design. The full suite was not
run.

A passing test shows the behaviour it asserts. It does not replace the reviewer's own reading.

## 3. Not tested, or only partly tested

| # | Point | What is missing | Suggested test |
|---|---|---|---|
| U1 | A release that changes ceilings or locks in code | Entries cached by the old release stay valid for up to 5 minutes. No test shows this | Seed an old entry, change the ceiling, assert the answer. Or clear the cache on release |
| U2 | A change that commits while an assistant stream is open | Nothing shows when the stream stops | Open a stream, revoke, assert that it ends by the deadline and that the next request is 401 |
| U3 | Ending a staff affiliation (not a doctor's employment) through the API, same token | `test/reassignment-candidates.e2e-spec.ts:430` ends it in the database and raises the version itself, so it does not show that the sessions end | Repeat `test/hospital-staffing.e2e-spec.ts:208` for a receptionist |
| U4 | Custom-role grants through the API | Only the database trigger is tested, because no route edits an existing custom role's grants | Add with that route |
| U5 | A doctor's verification or practice status through the API | `test/dr05-resource-scope.e2e-spec.ts:220` writes to the database and raises the version itself. It also accepts either 403 or 404 | Use the administrator route and assert one status |
| U6 | The 60 s limit on clinical file links | The constant is asserted for profile photos only | Assert the lifetime passed when a record or patient document is downloaded |
| U7 | `GET /auth/session` keeps showing the token's permissions after a change | Read from the code only. It affects display, not access | Change a permission, assert the old list in the session and a refusal on the route |

## 4. One detail to read closely

When an account is deactivated, the API revokes its sessions just after the update, not in the same
transaction. The next request is still refused, because claim 1 reads the account's status. The ADR says
"next request: 401", which is correct. A role change is different: there the database trigger acts in the
same transaction.

## 5. Reviewer record

The reviewer must be a person who did not write the change and is qualified in authorization.

| Field | Value |
|---|---|
| Name and role | |
| Commit reviewed | |
| Rows rejected, with reasons | |
| U1 to U7: accepted as follow-up, or required first | |
| Conclusion: the correction is confirmed / not confirmed | |
| Date | |

After a confirmed review, the owner decides whether to accept the ADR.
