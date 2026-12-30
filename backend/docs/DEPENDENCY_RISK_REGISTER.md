# Dependency risk register

## State on 2026-12-30

`npm audit --package-lock-only` (npm 11.21.3, Node 24) on copies of the lockfiles of `main` (`c60ebbcc`). Nothing was
installed or upgraded. **This section replaces the counts and the "until merged" wording below;** sections 1 to 6 remain the
record of 2026-12-23. The fixes they call "on this branch" (F-1, F-3, P-1) are on `main` since #433 (2026-12-25), and none
of those advisories is reported any more.

| Tree | Scope | Packages (critical / high / moderate / low) | Unique advisories |
|---|---|---|---|
| `backend/` | all | 20 (0 / 8 / 9 / 3) | 15 |
| `backend/` | `--omit=dev` | 6 (0 / 4 / 2 / 0) | 3 |
| `frontend/` | all | 12 (2 / 4 / 6 / 0) | 14 |
| `frontend/` | `--omit=dev` | 3 (0 / 2 / 1 / 0) | 5 |
| `patient-app/` | all | 19 (0 / 6 / 13 / 0) | 7 |
| `patient-app/` | `--omit=dev` | 6 (0 / 1 / 5 / 0) | 5 |

**What remains in `backend/`**

- **B-1 (high, production tree), unchanged:** `effect` 3.20.0 and `mysql2` 3.24.4, through `prisma` 7.10.1.
- **B-3 (moderate, production tree), unchanged:** `@nestjs/core` 10.4.22.
- **B-2 (high, development only), unchanged:** the `@nestjs/cli` 10 chain.
- **New (moderate, development only):** GHSA-p9q2-3w37-w9wr, `minimatch` 11.0.21 through `typescript-eslint`, fixed in
  11.0.25. The fix is inside the declared range (`^11.0.1`), so a lockfile-only update is enough. Not applied here.

**B-1 review: overdue, needs the owner's decision.** It was due on 2026-12-29 and none is recorded here or on #373. This
update does not extend the deferral or change its proposed limit (2027-01-31). Facts for the review:

- 7.10.1 is still the newest stable 7.x, so there is still no compatible fix.
- `prisma` 8.0.1 is the `latest` release, but npm has no `@prisma/client` or `@prisma/adapter-pg` 8.0.1. Their newest stable
  release is 7.10.1.
- The Node version no longer blocks Prisma 8: the image is `node:24-alpine` since #441.

**B-1 deferral: extended by the owner on 2026-12-30** ([record](../../docs/DECISIONS.md#owner-decision-record--approval-of-2026-12-30)).
This answers the overdue review above and replaces the "Proposed deadline" and "Reassess" cells of B-1 in section 2.

| | |
|---|---|
| What | B-1 stays temporarily deferred. This is not a permanent risk acceptance |
| Accepting owner | Fares (Product Owner). The person who does the technical work is still to be confirmed |
| Next review | **2027-01-29**. The owner gave no date: this one was **proposed by the implementer**, 30 days on, following the review cycle in section 2. The owner may change it |
| Until then | Check the Prisma stable channel **every week** (section 5, item 5): is there a 7.x with fixed `effect` and `mysql2`, or a stable `@prisma/client` and `@prisma/adapter-pg` 8? |
| Limit | 2027-01-31, still only proposed. Two days after the review, so the review must fix it or set a new one |
| Ends early if | a compatible fix appears, or application code starts to load either package |

B-2 and B-3 keep their dates in section 2 (reassess by 2027-01-22). No decision defers a frontend or patient-app entry. The
`database/` folder named in the record below was removed on 2026-12-30 (#108); it had no packages.

**What remains in the clients**

- `frontend/`: F-2, C-1, F-4, C-2 and C-3, with no new advisory.
- `patient-app/`: C-1, C-2 and C-3, and one **new** advisory: GHSA-xmcr-vgrj-vxj8 (moderate), `ua-parser-js` 1.0.41 through
  `fbjs`, in the production tree. `npm audit` reports a compatible fix. Whether the app runs this code was not checked.

## Record of 2026-12-23

Verified 2026-12-23 with `npm audit` against the three lockfiles of `main` (`a280c9c`): `backend/`, `frontend/` and
`patient-app/`, and again after the compatible fixes in this pull request (F-1, F-3, P-1). There are no other packages:
`database/` and `scripts/` have no `package.json`. Tracking issue: #373 (backend). The client trees have no tracking issue yet. Advisories are published daily, so re-run the commands at the end
before relying on an entry.

**Owner decision (Fares, 2026-12-22):** the remaining NestJS and Prisma advisories are *temporarily deferred*. This is not
a permanent risk acceptance. No untested override and no forced major upgrade. That decision covers `backend/` only: **no
decision defers any frontend or patient-app entry.**

**Every deadline here is proposed** until the owner confirms it. **Every named owner is "to be confirmed":** the repository
names teams and lead roles, but no person for them.

## 1. Counts

Vulnerable packages, as `npm audit` counts them (critical / high / moderate / low). "Before" is `main` at `a280c9c`;
"after" is pull request #433, now merged. For the current counts, see "State on 2026-12-30".

| Tree | Scope | Before | After | Unique advisories, before → after |
|---|---|---|---|---|
| `backend/` | all | 20 (0 / 8 / 9 / 3) | 20, unchanged | 14 → 14 |
| `backend/` | `--omit=dev` | 6 (0 / 4 / 2 / 0) | 6, unchanged | 3 → 3 |
| `frontend/` | all | 31 (5 / 11 / 15 / 0) | 18 (2 / 4 / 12 / 0) | 44 → 14 |
| `frontend/` | `--omit=dev` | 3 (0 / 2 / 1 / 0) | 3, unchanged | 5 → 5 |
| `patient-app/` | all | 27 (0 / 6 / 20 / 1) | 24 (0 / 6 / 18 / 0) | 9 → 6 |
| `patient-app/` | `--omit=dev` | 8 (0 / 1 / 6 / 1) | 5 (0 / 1 / 4 / 0) | 8 → 5 |

For comparison, the register of 2026-12-22 counted, for all / `--omit=dev`: `backend/` 38 / 10 packages, `frontend/` 31 / 3,
`patient-app/` 38 / 19.

One package can carry several advisories, and one advisory can mark several packages, so the two counts differ.
**No critical advisory is in a production dependency tree.** The critical ones are all in frontend
development tools: five packages before, two after (`tinypool` and `vitest`, F-2).

**Changed since 2026-12-22**

- **Fixed on this branch:** 30 frontend advisories (F-1, F-3) and 3 patient-app advisories (P-1). See section 6.
- **No new advisory** between `2d33aef` and `a280c9c`: the three trees report the same set.
- **Closed, backend: 20 advisories**, by #385 and #386, both now on `main`. See section 6.
- **No longer reported, patient app:** GHSA-rwwr-mcmf-whxp (`plist` 3.1.1). The lockfile did not change; the npm advisory
  service no longer matches this version. The reason (withdrawn or narrowed) was not established.
- **New, frontend:** GHSA-67xj-gfww-g738 (`postcss-selector-parser`, moderate, development only). Fixed with F-3.
- **New upstream release:** Prisma 8.0.1 became stable on 2026-12-22. See B-1.

## 2. Priorities

Proposed rule: **7 days** for a critical or high advisory with a compatible fix; a **decision by 2027-01-08** for a critical
one that needs a major upgrade; **2027-01-31** for everything else. Every entry is **reassessed by 2027-01-22 at the latest**.

**30-day review cycle.** Every risk that stays open (F-2, B-1, C-1, F-4, B-2, C-2, B-3, C-3) is reviewed at least every
30 days until it is closed: first by **2027-01-22**, then by **2027-02-21**, and so on. An earlier date in the table
applies first; B-1 is also checked weekly. A review re-runs the commands at the end, and confirms or changes the severity,
the exposure, the mitigation and the deadline. Passing a review does not extend a deadline by itself.

| # | Entry | Highest severity | In production? | Fix | Team | Named owner | Proposed deadline | Reassess |
|---|---|---|---|---|---|---|---|---|
| 1 | **F-1** `vite`, `storybook`, `cross-spawn` | Critical | No | **Fixed on this branch** | Frontend | To be confirmed | Merge by **2026-12-29** | 2026-12-29 |
| 2 | **F-2** `tinypool`, `vitest` | Critical | No | Major: vitest 4 | Frontend | To be confirmed | Decide 2027-01-08, fix 2027-01-22 | 2027-01-08 |
| 3 | **B-1** `effect`, `mysql2` (Prisma) | High | In the image, not loaded by the API | None compatible | Backend, with Database | To be confirmed | Review 2026-12-29, limit 2027-01-31 | 2026-12-29, then weekly |
| 4 | **F-3** other build tools | High | No | **Fixed on this branch** | Frontend | To be confirmed | Merge by **2026-12-29**, with F-1 | 2026-12-29 |
| 5 | **C-1** `zod` 3 in both clients | High | **Yes** | Major: zod 4 | Frontend; Patient app | To be confirmed | 2027-01-31 | 2027-01-22 |
| 6 | **F-4** `react-router` | High | **Yes** | Major: version 7 | Frontend | To be confirmed | 2027-01-31 | 2027-01-22 |
| 7 | **B-2** Nest CLI tools | High | No | Major: Nest CLI | Backend | To be confirmed | 2027-01-31 | 2027-01-22 |
| 8 | **C-2** `parse5` (jsdom) | High | No | Major, or upstream | Frontend; Patient app | To be confirmed | 2027-01-31 | 2027-01-22 |
| 9 | **B-3** `@nestjs/core` | Moderate | Yes, feature not used | Major: NestJS 11 | Backend | To be confirmed | Decide 2027-01-31 | 2027-01-22 |
| 10 | **P-1** `semver`, `terser`, `node-forge` | Moderate | Build tools only | **Fixed on this branch** | Patient app | To be confirmed | Merge by 2027-01-31 (can go earlier) | 2027-01-22 |
| 11 | **C-3** `glob`, `minimatch` in the clients | Moderate | Build tools only | Partly upstream | Frontend; Patient app | To be confirmed | 2027-01-31 | 2027-01-22 |

## 3. Critical and high

"Exposure" says who loads the package and whether untrusted input reaches it. It was read from the lockfiles and the source,
not tested by attack.

### F-1. `vite`, `storybook`, `cross-spawn` — critical, fixed on this branch

| Package | On `main` | Path | Advisories | Fixed in |
|---|---|---|---|---|
| `vite` | 6.4.3 | direct (dev) | GHSA-p4f5-76q4-ffq7 (**critical**), GHSA-587h-7wmj-h5pm (high), GHSA-698v-4r3x-3vcv, GHSA-r825-w8mm-5pxw, GHSA-rq7h-c2jc-7f22 (moderate), GHSA-9jrq-w75r-8gcw (low) | 6.4.6 (now 6.4.6) |
| `storybook` | 10.5.10 | direct (dev) | GHSA-f2ph-cmg5-wxc8 (**critical**), GHSA-px85-f4q5-jh77 (high) | 10.6.2 (now 10.6.11) |
| `cross-spawn` | 7.0.6 | `eslint`, `foreground-child` | GHSA-ghv9-86vm-4v8m (**critical**), GHSA-m6qr-m48x-3xhh, GHSA-w3gc-668g-rf8f (high) | 7.1.1 (now 7.1.2) |

- **Exposure:** developer machines. Not in the shipped bundle. CI builds with Vite but starts no development server, and
  runs no Storybook step.
- **Exploitability:** `vite` critical needs a network-exposed development server; `vite.config.ts` sets no `host`, so it
  listens on localhost by default. `storybook` can be reached from the local network or by a malicious page while it runs.
  `cross-spawn` and most of the `vite` items concern Windows only; CI runs on Linux.
- **Impact:** code execution on a developer's machine, and through it access to their credentials.
- **Mitigation until merged:** never start Vite with `--host`; stop Storybook when it is not in use, and do not run it on a
  shared network.
- **Status:** fixed in `frontend/package-lock.json` on this branch, inside the ranges `package.json` already declares.
  Closed once merged. Every developer must then run `npm ci` in `frontend/`.

### F-2. `tinypool` and `vitest` — critical, major upgrade

- **Packages:** `tinypool` 1.1.1 (`vitest`): GHSA-5gmw-xhrv-c9v3, GHSA-85c8-ppgw-ccpr (**critical**). `vitest` and
  `@vitest/mocker` 3.2.7: GHSA-82fw-gwwq-j7x9, GHSA-qxg6-89mg-rqv8 (moderate).
- **Exposure:** the test runner, on developer machines and CI, on this repository's own tests. Not in the bundle.
- **Exploitability:** low. `tinypool` needs attacker-controlled worker options or a polluted prototype inside the test run.
- **Impact:** code execution in the test process.
- **Fix:** `npm audit` proposes vitest 5. **vitest 4.1.12 is enough:** it no longer depends on `tinypool`, it accepts the
  current Vite 6, and `backend/` already uses it. Resolved on a lockfile copy, it left no critical advisory. The tests were
  not run with it.
- **Mitigation until fixed:** do not run tests from untrusted branches on a machine that holds credentials.
- **Status:** needs major-upgrade approval.

### B-1. `effect` and `mysql2` through Prisma — high, deferred

| Package | Installed | Path | Advisory | Fixed in |
|---|---|---|---|---|
| `effect` | 3.20.0 | `prisma` 7.10.1 → `@prisma/config` (exact pin) | GHSA-7589-6fvf-x4pw (high) | above 3.22.0 |
| `mysql2` | 3.24.4 | `prisma` 7.10.1 (exact pin) | GHSA-f763-mv98-7rv9 (high) | above 3.24.6 |

- **Exposure:** both are in the runtime image, because `@prisma/client` peers on `prisma` and `npm prune --omit=dev` keeps
  it. No file under `backend/src` or `backend/prisma` imports either one. Only `prisma.config.ts` loads `prisma/config`, for
  command-line work, and the image starts `node dist/main.js`.
- **Exploitability:** very low. No request path loads them. `effect` is a slow regular expression in a schema feature;
  `mysql2` needs a MySQL connection, and Medora uses PostgreSQL only.
- **Impact if it were reachable:** denial of service (`effect`); SQL injection (`mysql2`).
- **Fix:** no compatible one. 7.10.1 is still the newest stable 7.x. Do not downgrade to 6.x, which `npm audit fix --force`
  has proposed.
- **Prisma 8.0.1 is not a clean way out.** It ships fixed `effect` and `mysql2`, but on a lockfile copy it brings `tar`
  7.5.24, which has 22 advisories of its own (21 high). It also needs Node 22.18 or later, which the image has since
  #441, and it is a major upgrade (one day old on 2026-12-23).
- **Mitigation:** the image does not run the Prisma CLI. Leaving the CLI out of the image would remove both packages from
  it; not tested.
- **Status:** temporarily deferred by the owner. The review due 2026-12-29 is **overdue**. Escalate if application code starts to load either package.

### F-3. Other frontend build tools — high, fixed on this branch

| Package | On `main` | Now | Path | Advisories |
|---|---|---|---|---|
| `brace-expansion` | 1.1.16, 2.1.4, 5.0.7, 5.0.9 | 1.1.22, 2.1.8, 5.1.6 | `minimatch` (ESLint, coverage, Storybook) | GHSA-mh99-v99m-4gvg, GHSA-rgw5-rvv9-x895, GHSA-qhr7-859c-m2p7, GHSA-6j4f-fj2g-mc7p (high), GHSA-q2hr-2g5m-vwhr (moderate) |
| `browserslist` | 4.28.5 | 4.30.0 | `autoprefixer`, Babel | GHSA-c83g-rgw3-j3cx, GHSA-73wf-gq98-2v4g (high) |
| `js-yaml` | 4.3.0 | 4.3.3 | `@eslint/eslintrc` | GHSA-5p4m-2wfm-xmqj (CVE-2026-59870), GHSA-2883-xcg3-v3hh (high) |
| `nanoid` | 3.3.15 | 3.3.20 | `postcss` | GHSA-28wg-ghj8-5hjv, GHSA-2v37-7h3g-55p8 (high) |
| `postcss` | 8.5.16 | 8.5.35 | direct (dev), Tailwind | GHSA-r28c-9q8g-f849 (high), GHSA-fxqj-rqcc-2cmp (moderate) |
| `source-map-js` | 1.2.1 | 1.3.0 | `postcss`, `magicast` | GHSA-68fv-2mgg-jv7q (high) |
| `ws` | 8.21.3 | 8.23.4 | `storybook`, `jsdom` | GHSA-37g9-w4hg-h9qr (high) |
| `postcss-selector-parser` | 6.1.4 | 6.1.6 | `tailwindcss`, `postcss-nested` | GHSA-rj75-hqrm-r3gf, **GHSA-67xj-gfww-g738 (new)** (moderate) |
| `baseline-browser-mapping` | 2.10.42 | 2.11.46 | `browserslist` | GHSA-w5vr-8v7q-w6rv (moderate) |
| `semver` | 6.3.1, 7.8.5 | 6.3.2, 7.8.6 | Babel, ESLint, Storybook | GHSA-rfgr-cjwv-66j6 (moderate) |

- **Exposure and exploitability:** build, lint and test tools that read this repository's own files. An attacker would need
  to change the source first. `ws` is the exception: the Storybook server uses it while it runs.
- **Impact:** a hung or crashed build; for `postcss`, reading a local file named by a hostile stylesheet.
- **Mitigation:** trusted input; pull requests are the only way in.
- **Status:** fixed on this branch together with F-1, by a lockfile-only update. Closed once merged.

### C-1. `zod` 3.25.76 — high, major upgrade, ships in both clients

- **Advisory:** GHSA-mrhx-c7xc-m3w5, fixed in 4.6.6. Direct dependency of `frontend/` and `patient-app/`. `backend/`
  already uses 4.6.7 and is **not affected**.
- **Exposure, web:** 8 files, all form schemas (sign-in, sign-up, settings). The input is what the user types.
- **Exposure, patient app:** 16 files, including the response envelope and the API endpoints. It validates answers from
  Medora's own API, so a hostile answer would need a compromised API or TLS session.
- **Exploitability:** low in both. **Impact:** memory exhaustion of that one tab or app; no data exposure.
- **Mitigation:** none specific to add.
- **Status:** needs major-upgrade approval, one pull request per client.

### F-4. `react-router` 6.30.6 — high, major upgrade, ships in the bundle

| Advisory | Severity | Exposure |
|---|---|---|
| GHSA-x8j4-g9rr-8j87 | High | Slow path matching. A crafted link freezes the tab of the person who opens it. **Reachable from an untrusted link** |
| GHSA-wrjc-x8rr-h8h6 (CVE-2025-68470) | Moderate | Open redirect with a backslash. `resolveDestination` screens `returnTo`, and `useInternalLinkNavigation` refuses `//` and backslash links |
| GHSA-7m2v-44vx-v55w | Moderate | Open redirect with a tab character. Neither guard screens it by name. The `returnTo` callers use replace navigation, which browsers refuse across origins (read from the code, not tested) |
| GHSA-337j-9hxr-rhxg | Moderate | Needs server-side rendering. This is a client-only application: not used |

- **Path:** `react-router-dom` (direct). 6.30.6 is the newest 6.x, so there is no compatible fix; npm proposes 7.18.8.
- **Exploitability:** low to moderate, because it needs the user to open a link. **Impact:** a frozen tab, or at worst a
  redirect used for phishing.
- **Status:** needs major-upgrade approval. If approval is delayed, screening the tab character is a small separate change.

### B-2. Nest CLI tools — high, deferred

All come through `@nestjs/cli` 10 (`devDependencies`), which pins exact versions.

| Package | Installed | Path | Advisories |
|---|---|---|---|
| `glob` | 10.4.5 | direct | GHSA-5j98-mcp5-4vw2 (high), GHSA-3g3m-2fjr-6pw4 (moderate) |
| `tmp` | 0.0.33 | `inquirer` → `external-editor` | GHSA-ph9p-34f9-6g65 (high), GHSA-52f5-9888-hmc6 (low) |
| `picomatch` | 4.0.1 | `@angular-devkit/core` | GHSA-c2c7-rcm5-vvqj (high), GHSA-3v7f-55p6-f55p (moderate) |
| `ajv` | 8.12.0 | `@angular-devkit/core` | GHSA-2g4f-4pwh-qvx6 (moderate) |
| `minimatch` | 9.0.9 | `glob` | GHSA-c859-jr93-m5j4, GHSA-g3hv-75wg-m249 (moderate) |
| `webpack` | 5.97.1 | direct | GHSA-8fgc-7cc6-rx7x, GHSA-38r7-794h-5758 (low) |

- **Exposure:** developer machines and CI, on this repository's own files. Not in the runtime image.
- **Exploitability:** low. The affected features (`glob --cmd`, interactive prompts, `buildHttp`, the `$data` option) are not
  used. **Impact:** a disturbed build or a command on the build machine.
- **Fix:** major. On a lockfile copy, `@nestjs/cli` 11.0.24 clears every high entry and leaves `glob` and `minimatch`
  (moderate); npm proposes 12.1.0, which it reports as clearing all.
- **Mitigation:** trusted input; CI tokens are read-only.
- **Status:** temporarily deferred by the owner, together with B-3.

### C-2. `parse5` 7.3.0 — high, tests only

- **Advisory:** GHSA-wp8c-jm64-5g84. Path: `jsdom`, in Vitest (web) and Jest (patient app).
- **Exposure:** parses HTML written in our own tests. Not in either product. **Exploitability:** very low.
  **Impact:** a hung test run.
- **Fix, web:** jsdom 31 (major), which needs Node 22.22.2 or later. **Fix, patient app:** npm proposes a `jest-expo`
  downgrade: **do not apply**. Await Expo.
- **Mitigation:** test input is our own. **Status:** web waits for the Node upgrade; patient app waits for upstream.

## 4. Moderate and low

### B-3. `@nestjs/core` 10.4.22 — moderate, deferred

- **Advisory:** GHSA-36xv-jgw5-4q75, affected up to 11.1.17. Direct; it also marks `@nestjs/platform-express` and
  `@nestjs/testing`.
- **Exposure:** the package runs in production, but the flaw is in `@Sse()` routes and there are none. The AI streams write
  their own frames through `@Res()`. **Exploitability:** none today. **Impact if used:** forged events in a stream.
- **Mitigation:** do not add an `@Sse()` route before the upgrade.
- **Fix:** major, with an ADR. NestJS 11.2.15 is outside the affected range. It moves to Express 5: check route patterns,
  query parsing and the `overrides` in `backend/package.json`.
- **Status:** temporarily deferred by the owner.

### P-1. Patient app build tools — moderate and low, fixed on this branch

| Package | On `main` | Now | Path | Advisory |
|---|---|---|---|---|
| `semver` | 6.3.1, 7.8.5 | 6.3.2, 7.8.6 | Babel, ESLint, `react-native` | GHSA-rfgr-cjwv-66j6 (moderate) |
| `terser` | 5.51.2 | 5.51.4 | `metro-minify-terser` | GHSA-6jpm-p5cq-9q44 (moderate) |
| `node-forge` | 1.4.3 | 1.4.5 | `@expo/cli`, `@expo/code-signing-certificates` | GHSA-w73w-hhm4-q25p (low) |

- **Exposure:** `npm audit --omit=dev` lists them because Expo's build tools are ordinary dependencies. No application code
  imports them. **Exploitability:** low. **Impact:** a slow build; for `terser`, source text left in an output source map.
- **Mitigation:** trusted input; do not publish source maps.
- **Status:** fixed in `patient-app/package-lock.json` on this branch, including the `semver` copy under `react-native`.
  `package.json` is unchanged. Closed once merged.

### C-3. `glob` and `minimatch` in the clients — moderate

- **Advisories:** GHSA-3g3m-2fjr-6pw4, GHSA-qxr8-q827-836c (`glob`); GHSA-g3hv-75wg-m249, GHSA-c859-jr93-m5j4 (`minimatch`).
- **Installed, web:** `glob` 10.5.0 (coverage) and 13.0.6 (Storybook); `minimatch` 9.0.9, 10.2.5 and 10.2.6.
- **Installed, patient app:** `glob` 9.3.5, 10.5.0 and 13.0.6; `minimatch` 8.0.7, 9.0.9 and 10.2.6. Through `@expo/cli`,
  `@expo/fingerprint`, `babel-plugin-module-resolver` and Jest.
- **Exposure:** build and test tools, on our own patterns. **Exploitability:** low. **Impact:** a slow or wrong file match.
- **Fix:** partly compatible, **not applied here**: `typescript-eslint` 8.77.0, inside the declared range, clears the
  `minimatch` copies it brings in, in both trees (seen on a lockfile copy only). It changes the lint rules' version, so it
  needs its own lint run. F-2 removes the coverage copies on the web. The rest waits for upstream. npm proposes a
  `babel-plugin-module-resolver` downgrade: **do not apply**.
- **Mitigation:** trusted input. **Status:** open. The `typescript-eslint` update is not started; the rest awaits upstream.

## 5. Applied here, and still recommended

**Compatible fixes: applied in this pull request.** `npm update` was run for the named packages only. Both `package.json`
files are unchanged: no major upgrade, no override, no `npm audit fix`.

| Tree | Checked on 2026-12-23 (Node 22) |
|---|---|
| `frontend/` | `npm ci`, typecheck, lint (0 errors, 19 warnings) and build pass. Full test run: 4,898 passed, 3 skipped |
| `patient-app/` | `npm ci`, typecheck, lint and build (`expo export`) pass. Full test run: 3,088 passed, 3 skipped |

- The full frontend test run was made just before a last lockfile clean-up, which put `react-docgen`, `is-core-module` and one
  `resolve` copy back to the versions on `main`. After it, everything else was run again, with 377 of the tests.
- **`build-storybook` fails, with this update and without it.** The `medora:mock-boundary` build check stops it, with the
  lockfile of `main` too. With that check left out in a temporary copy of the configuration, Storybook 10.6.11 builds. The
  defect is separate and is not fixed here.
- Storybook 10.6 writes `.storybook/storybook.lock` on its first run and asks for it to be committed. It is not in this
  pull request.

No compatible fix is left for F-2, B-1, C-1, F-4, B-2, C-2 or B-3. C-3 has a partial one. `backend/` was not changed.

**Major upgrades: each needs approval, a review and its own pull request.**

1. vitest 4 in `frontend/` (F-2). With npm 10.9.9 this step crashes (`edgesOut`), as #386 recorded; npm 11 resolves it.
2. zod 4 in each client (C-1).
3. React Router 7 (F-4).
4. NestJS and Nest CLI 11 or later (B-2, B-3), with an ADR.
5. A Prisma release that clears B-1. Check the stable channel by 2026-12-29 and weekly after that. When one qualifies, run
   the full backend suite, the runtime-role suite, `db:check` and the image build.
6. jsdom 31 (C-2), after the Node upgrade.

**Never run `npm audit fix --force`.** It would apply the major upgrades and downgrades above without review.

## 6. Closed since 2026-12-22

**Closed by this pull request, once merged**

| Tree | Advisories |
|---|---|
| `frontend/` | All 11 in F-1 and all 19 in F-3 |
| `patient-app/` | All 3 in P-1: GHSA-rfgr-cjwv-66j6, GHSA-6jpm-p5cq-9q44 (moderate), GHSA-w73w-hhm4-q25p (low) |

**Already on `main`**

| Merged | Advisories closed in `backend/` |
|---|---|
| #385 (production) | `cross-spawn`: GHSA-ghv9-86vm-4v8m (critical), GHSA-m6qr-m48x-3xhh, GHSA-w3gc-668g-rf8f (high). `semver`: GHSA-rfgr-cjwv-66j6 (moderate). `ajv` GHSA-2g4f-4pwh-qvx6 on its production path only; the CLI path is in B-2 |
| #386 (development) | `vite`: GHSA-p4f5-76q4-ffq7 (critical), GHSA-587h-7wmj-h5pm (high), GHSA-698v-4r3x-3vcv, GHSA-r825-w8mm-5pxw, GHSA-rq7h-c2jc-7f22, GHSA-vfpm-58rq-9qcg (moderate), GHSA-9jrq-w75r-8gcw (low). `vitest`: GHSA-82fw-gwwq-j7x9, GHSA-qxg6-89mg-rqv8 (moderate). `brace-expansion`: GHSA-6j4f-fj2g-mc7p, GHSA-qhr7-859c-m2p7 (high), GHSA-q2hr-2g5m-vwhr (moderate). `js-yaml`: GHSA-2883-xcg3-v3hh (high). `source-map-js`: GHSA-68fv-2mgg-jv7q (high). `terser`: GHSA-6jpm-p5cq-9q44 (moderate). `fast-copy`: GHSA-jggr-w7fw-pc2j (moderate) |

Several of these were closed in `backend/` first; the client copies are closed by this pull request.

CVE numbers are given where the npm advisory title states one. The others are on each advisory's page
(`https://github.com/advisories/<GHSA id>`), which was not reachable when this was verified.

## How to re-run

```bash
for tree in backend frontend patient-app; do
  (cd "$tree" && npm audit --package-lock-only; npm audit --package-lock-only --omit=dev)
done
```
