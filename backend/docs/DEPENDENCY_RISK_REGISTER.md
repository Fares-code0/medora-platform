# Dependency risk register

Verified 2026-12-22 with `npm audit` against the three lockfiles of `main` (`884faca`): `backend/`, `frontend/` and
`patient-app/`. There are no other packages: the repository has no shared workspace, and `database/` and `scripts/`
have no `package.json`. Tracking issue: #373 (backend). The client trees have no tracking issue yet.
Re-run the commands at the end before relying on a row; advisories are published daily.

**Owner decision (Fares, 2026-12-22):** the remaining NestJS and Prisma advisories are *temporarily
deferred*. This is not a permanent risk acceptance. No untested override and no forced major upgrade.
Deadlines below are **proposed** until the owner confirms them.

## Current exposure: backend

`main` does **not** have the fixes of #385 and #386: both are unmerged.

| `npm audit` | `main` (`884faca`) | with #385 + #386 (unmerged) |
|---|---|---|
| Vulnerable packages (all) | 38 (2 critical, 11 high, 22 moderate, 3 low) | 20 (0 critical, 8 high, 9 moderate, 3 low) |
| Unique advisories (all) | 34 | 14 |
| Vulnerable packages, `--omit=dev` | 10 (1 critical, 4 high, 5 moderate) | 6 (0 critical, 4 high, 2 moderate) |
| Unique advisories, `--omit=dev` | 8 | 3 |

One package can carry several advisories and one advisory can mark several packages, so the two counts differ.
GHSA-f763-mv98-7rv9 (`mysql2`) is new since the 2026-12-16 audit in #373.

## A. Production tree: deferred by owner decision

| Advisory | Package | Severity | Version | Dependency path | Exposure | Mitigation | Residual risk | Accountable owner | Follow-up deadline | Status |
|---|---|---|---|---|---|---|---|---|---|---|
| GHSA-7589-6fvf-x4pw **(first priority)** | `effect` | High | 3.20.0, affected ≤ 3.22.0 | `prisma` → `@prisma/config` (exact pin) | ReDoS in `Schema.TemplateLiteral`. Loaded by the Prisma CLI. No application code imports it. It is in the image, because `@prisma/client` peers on `prisma`, so `npm prune --omit=dev` keeps it | CLI input is our own config; the image does not run the CLI | Low while no request path loads it | OWNER ASSIGNMENT REQUIRED (proposed: backend lead) | Proposed: first review 2026-12-29, outer limit 2027-01-31 | Awaiting a compatible stable Prisma. `@prisma/config` 7.11.0-dev.18 already pins the fixed 3.22.1; stable is still 7.10.1 |
| GHSA-f763-mv98-7rv9 | `mysql2` | High | 3.24.4, affected ≤ 3.24.6 | `prisma` (exact pin) | SQL injection under a MySQL server mode. Medora uses PostgreSQL only, and no application code imports it. In the image for the same reason | No MySQL connection exists | Very low | OWNER ASSIGNMENT REQUIRED (proposed: backend lead) | Same as above | Awaiting upstream. Prisma 7.11.0-dev.18 still pins 3.24.4; only the 8.0 release candidate has a fixed version |
| GHSA-36xv-jgw5-4q75 | `@nestjs/core` (also marks `platform-express`, `testing`) | Moderate | 10.4.22, affected ≤ 11.1.17 | direct | Output injection in Nest's server-sent-events (`@Sse()`) stream | Medora has no `@Sse()` route. The AI streams write their own frames through `@Res()` | Low. Adding an `@Sse()` route before the upgrade would expose it | OWNER ASSIGNMENT REQUIRED (proposed: backend lead) | Proposed: upgrade decision by 2027-01-31 | Requires a major upgrade and an ADR |

## B. Development tooling only: Nest CLI chain, deferred

All eleven come through `@nestjs/cli` 10 (`devDependencies`). None is in the runtime image. They run on developer
machines and CI runners, on this repository's own files. `@nestjs/cli` 12.1.0 clears them and is a major upgrade.

- **Shared by every row:** mitigation: trusted input and `contents: read` CI tokens. Residual risk: low. Accountable
  owner: OWNER ASSIGNMENT REQUIRED (proposed: backend lead). Follow-up deadline: proposed 2027-01-31, with the NestJS decision.
  Status: requires major-upgrade approval.

| Advisory | Package | Severity | Version | Dependency path (`@nestjs/cli` → …) | Exposure |
|---|---|---|---|---|---|
| GHSA-5j98-mcp5-4vw2 | `glob` | High | 10.4.5 | direct | Command injection through the `glob` CLI's `--cmd`; not used |
| GHSA-3g3m-2fjr-6pw4 | `glob` | Moderate | 10.4.5 | direct | Traversal after an abort; build only |
| GHSA-ph9p-34f9-6g65 | `tmp` | High | 0.0.33 | `inquirer` → `external-editor` | Path traversal through a prefix; interactive prompts only |
| GHSA-52f5-9888-hmc6 | `tmp` | Low | 0.0.33 | `inquirer` → `external-editor` | Symlink write; interactive prompts only |
| GHSA-c2c7-rcm5-vvqj | `picomatch` | High | 4.0.1 | `@angular-devkit/core` | ReDoS on a glob pattern; our own patterns |
| GHSA-3v7f-55p6-f55p | `picomatch` | Moderate | 4.0.1 | `@angular-devkit/core` | Wrong matches on POSIX classes |
| GHSA-2g4f-4pwh-qvx6 | `ajv` | Moderate | 8.12.0 | `@angular-devkit/core` | ReDoS with the `$data` option; our own schemas |
| GHSA-c859-jr93-m5j4 | `minimatch` | Moderate | 9.0.9 | `glob` | `escape()` output mismatch |
| GHSA-g3hv-75wg-m249 | `minimatch` | Moderate | 9.0.9 | `glob` | Denial of service on a pattern; our own patterns |
| GHSA-8fgc-7cc6-rx7x | `webpack` | Low | 5.97.1 | direct | `buildHttp` allow-list bypass; not enabled |
| GHSA-38r7-794h-5758 | `webpack` | Low | 5.97.1 | direct | `buildHttp` redirect bypass; not enabled |

## C. Fixed only in an unmerged PR: still present on `main`

Accountable owner for both: the independent reviewer and the owner, who must review and merge. No deadline is set.

| PR | Advisories |
|---|---|
| #385 (production) | `cross-spawn`: GHSA-ghv9-86vm-4v8m (**critical**), GHSA-m6qr-m48x-3xhh (high), GHSA-w3gc-668g-rf8f (high). `semver`: GHSA-rfgr-cjwv-66j6 (moderate). `ajv` GHSA-2g4f-4pwh-qvx6 on its production path only (the CLI path stays, table B) |
| #386 (development) | `vite`: GHSA-p4f5-76q4-ffq7 (**critical**), GHSA-587h-7wmj-h5pm (high), GHSA-698v-4r3x-3vcv, GHSA-r825-w8mm-5pxw, GHSA-rq7h-c2jc-7f22, GHSA-vfpm-58rq-9qcg (moderate), GHSA-9jrq-w75r-8gcw (low). `vitest`: GHSA-82fw-gwwq-j7x9, GHSA-qxg6-89mg-rqv8 (moderate). `brace-expansion`: GHSA-6j4f-fj2g-mc7p, GHSA-qhr7-859c-m2p7 (high), GHSA-q2hr-2g5m-vwhr (moderate). `js-yaml`: GHSA-2883-xcg3-v3hh (high). `source-map-js`: GHSA-68fv-2mgg-jv7q (high). `terser`: GHSA-6jpm-p5cq-9q44 (moderate). `fast-copy`: GHSA-jggr-w7fw-pc2j (moderate) |

Nothing is recorded as already fixed on `main`. CVE numbers are on each advisory's page (`https://github.com/advisories/<GHSA id>`).

## D. Frontend: production bundle

Both packages ship to the browser. No Docker image is built from this tree. The owner's deferral above names NestJS and
Prisma only, so these rows are **not deferred by any decision**: they are new here and need one.

| `npm audit` on `main` | Vulnerable packages | Unique advisories |
|---|---|---|
| `frontend/`, all | 31 (5 critical, 11 high, 15 moderate) | 43 |
| `frontend/`, `--omit=dev` | 3 (2 high, 1 moderate) | 5 |
| `patient-app/`, all | 38 (18 high, 19 moderate, 1 low) | 10 |
| `patient-app/`, `--omit=dev` | 19 (13 high, 5 moderate, 1 low) | 9 |

| Advisory | Package | Severity | Version | Exposure and exploitability | Mitigation | Residual risk | Accountable owner | Follow-up deadline | Status |
|---|---|---|---|---|---|---|---|---|---|
| GHSA-mrhx-c7xc-m3w5 | `zod` (direct) | High | 3.25.76, affected < 4.6.6 | Memory exhaustion while validating an oversized collection. The schemas validate the user's own form input, so an attacker would exhaust only their own tab | Input comes from the same user | Low | OWNER ASSIGNMENT REQUIRED (proposed: frontend lead) | Proposed 2027-01-31 | Fix is zod 4, a major upgrade: needs approval |
| GHSA-x8j4-g9rr-8j87 | `react-router` through `react-router-dom` | High | 6.30.6, affected < 7.18.3 | ReDoS in path matching. It runs in the browser of whoever opens a crafted link and freezes that tab only | None specific | Low | Same | Same | Fix is React Router 7, a major upgrade: needs approval |
| GHSA-wrjc-x8rr-h8h6, GHSA-7m2v-44vx-v55w | same | Moderate | same | Open redirect when an untrusted path reaches `navigate`, `<Link>` or `redirect()` | `resolveDestination` screens `returnTo`; `useInternalLinkNavigation` refuses `//` and backslash links. The newer tab-character variant is not screened by either; the `returnTo` callers use replace navigation, which browsers refuse across origins (read from the code, not tested) | Low | Same | Same | Same |
| GHSA-337j-9hxr-rhxg | same | Moderate | same | Needs server-side rendering hydration. This is a client-only SPA | Not used | Very low | Same | Same | Same |

## E. Frontend: build and development tooling

None of these is in the bundle. They run on developer machines and CI, on this repository's own files. Accountable owner:
OWNER ASSIGNMENT REQUIRED (proposed: frontend lead).

| Group | Advisories | Exposure | Status and proposed deadline |
|---|---|---|---|
| **Fix available without a major upgrade. Do first** | `vite` 6.4.3: GHSA-p4f5-76q4-ffq7 (**critical**), GHSA-587h-7wmj-h5pm (high), GHSA-698v-4r3x-3vcv, GHSA-r825-w8mm-5pxw, GHSA-rq7h-c2jc-7f22 (moderate), GHSA-9jrq-w75r-8gcw (low). `storybook` 10.5.10: GHSA-f2ph-cmg5-wxc8 (**critical**), GHSA-px85-f4q5-jh77 (high). `cross-spawn` 7.0.6: GHSA-ghv9-86vm-4v8m (**critical**), GHSA-m6qr-m48x-3xhh, GHSA-w3gc-668g-rf8f (high) | Development servers and Windows process spawning. Vite listens on localhost unless started with `--host`, so do not use `--host` on a shared network. A Storybook server left running can be reached by a malicious page in the same browser | Not started: no PR covers `frontend/`. Proposed 2026-12-29 |
| Fix available without a major upgrade | `brace-expansion`: GHSA-mh99-v99m-4gvg, GHSA-rgw5-rvv9-x895, GHSA-qhr7-859c-m2p7, GHSA-6j4f-fj2g-mc7p (high), GHSA-q2hr-2g5m-vwhr (moderate). `browserslist`: GHSA-c83g-rgw3-j3cx, GHSA-73wf-gq98-2v4g. `js-yaml`: GHSA-5p4m-2wfm-xmqj, GHSA-2883-xcg3-v3hh. `nanoid`: GHSA-28wg-ghj8-5hjv, GHSA-2v37-7h3g-55p8. `postcss`: GHSA-r28c-9q8g-f849 (high), GHSA-fxqj-rqcc-2cmp (moderate). `source-map-js`: GHSA-68fv-2mgg-jv7q. `ws`: GHSA-37g9-w4hg-h9qr (high). `baseline-browser-mapping`: GHSA-w5vr-8v7q-w6rv. `postcss-selector-parser`: GHSA-rj75-hqrm-r3gf. `semver`: GHSA-rfgr-cjwv-66j6 (moderate) | Denial of service or file reads on our own source files | Not started. Proposed 2026-12-29, same PR |
| Needs a major upgrade (vitest 5, jsdom 31) | `tinypool` 1.1.1: GHSA-5gmw-xhrv-c9v3, GHSA-85c8-ppgw-ccpr (**critical**). `vitest` / `@vitest/mocker` 3.2.7: GHSA-82fw-gwwq-j7x9, GHSA-qxg6-89mg-rqv8. `glob`: GHSA-3g3m-2fjr-6pw4, GHSA-qxr8-q827-836c. `minimatch`: GHSA-g3hv-75wg-m249, GHSA-c859-jr93-m5j4 (moderate). `parse5`: GHSA-wp8c-jm64-5g84 (high) | Test runner only. `tinypool` needs attacker-controlled worker options | Needs major-upgrade approval. Proposed 2027-01-31 |

## F. Patient app

`npm audit --omit=dev` lists 19 packages because Expo's build tools are ordinary dependencies. Only `zod` is
imported by application code. Accountable owner: OWNER ASSIGNMENT REQUIRED (proposed: patient-app lead).

| Advisory | Package | Severity | Path | Exposure and exploitability | Status and proposed deadline |
|---|---|---|---|---|---|
| GHSA-mrhx-c7xc-m3w5 | `zod` 3.25.76 | High | direct, **in the app** | Validates responses of Medora's own API and the user's forms. A hostile response would need a compromised API or TLS session | Fix is zod 4 (major). Proposed 2027-01-31, together with the frontend |
| GHSA-rwwr-mcmf-whxp | `plist` 3.1.1 | High | `simple-plist`, Expo config tooling | Parses the project's own iOS files at build time | npm offers only an Expo downgrade to 52: **do not apply**. Awaiting Expo |
| GHSA-w73w-hhm4-q25p | `node-forge` 1.4.3 | Low | `@expo/cli`, `@expo/code-signing-certificates` | Local development certificates | Fix without a major upgrade. Proposed 2026-12-29 |
| GHSA-6jpm-p5cq-9q44 | `terser` 5.51.2 | Moderate | `metro-minify-terser` | Source text can leak into an output source map at build time | Fix without a major upgrade. Proposed 2026-12-29 |
| GHSA-rfgr-cjwv-66j6 | `semver` 6.3.1 | Moderate | `@babel/core` | Build only | Fix without a major upgrade. Proposed 2026-12-29 |
| GHSA-3g3m-2fjr-6pw4, GHSA-qxr8-q827-836c, GHSA-g3hv-75wg-m249, GHSA-c859-jr93-m5j4 | `glob`, `minimatch` | Moderate | `@expo/cli`, `@expo/fingerprint`, `babel-plugin-module-resolver`, Jest | Build and test only, on our own patterns | npm offers only a downgrade of `babel-plugin-module-resolver`: do not apply. Awaiting upstream |
| GHSA-wp8c-jm64-5g84 | `parse5` 7.3.0 | High | `jsdom` (Jest) | Tests only | npm offers only a downgrade of `jest-expo`: do not apply. Awaiting upstream |

## Follow-up work

1. **Prisma (first).** Check the stable channel by 2026-12-29 and weekly after that. When a stable 7.x pins `effect` ≥ 3.22.1,
   upgrade in its own PR with the full backend suite, the runtime-role suite, `db:check` and the image build.
   Do not downgrade to 6.19.3, which `npm audit fix --force` proposes. Escalate to the owner if application code starts
   to load `effect` or `mysql2`, or if a compatible fix appears sooner.
2. **NestJS and Nest CLI.** One dedicated task with an ADR. npm proposes 12.x; the `11.x` line (11.2.15) is also outside
   the affected range. Nest 11 and later move to Express 5: check route patterns, query parsing, and the `express`,
   `body-parser`, `multer`, `qs` and `proxy-addr` overrides in `backend/package.json`.
3. **Client trees.** One dependency PR per tree for the in-range fixes in E and F, each with that tree's full gate. zod 4 and
   React Router 7 are separate, approved upgrades.
4. **Image contents.** Consider leaving the Prisma CLI out of the runtime image, which would remove `effect` and `mysql2`
   from it. Not tested.

## How to re-run

```bash
cd backend && npm ci && npm audit; npm audit --omit=dev; npm explain effect mysql2
cd ../frontend && npm audit; npm audit --omit=dev
cd ../patient-app && npm audit; npm audit --omit=dev
```
