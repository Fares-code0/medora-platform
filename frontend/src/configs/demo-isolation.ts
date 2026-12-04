import { env } from '@/configs/env';

/**
 * Demo isolation (owner decision M1).
 *
 * The public Vercel demo (`npm run build:demo`, `VITE_APP_ENV=staging`,
 * `VITE_ENABLE_MOCKS=true`) is a mock-only demonstration. It may show the
 * doctor AI mock, because that is the one place fabricated clinical prose is
 * harmless: every record in it is seeded synthetic data and nothing it does
 * can leave the browser tab. Two functions here hold that line.
 *
 * ## The designated demo ("all-mock build")
 *
 * Three conditions, ALL required, each read from a constant the build fixes:
 *
 * 1. not a production-mode build — `MEDORA_MOCKS_STRIPPED` is not `true`
 *    (`vite build` in mode `production` defines it; `build:demo` does not);
 * 2. `VITE_APP_ENV` is explicitly `development` or `staging`. Absent or
 *    `production` is not the demo. (An invalid value already fails boot in
 *    `configs/env.ts`; `production` + mocks fails there too.)
 * 3. `VITE_ENABLE_MOCKS` is explicitly `true`. Absent, empty or `false` is not.
 *
 * The raw `import.meta.env` values are read, not `env.*`: `parseEnv` fills a
 * missing `VITE_APP_ENV` with `development`, and a missing variable must mean
 * "not the demo", never "a demo by default".
 *
 * ## Two boundaries, not one
 *
 * - `isDemoAiMockAllowed()` — the AI mock may run only in the demo. Anything
 *   else (production, mocks off, a missing or odd variable) gets the typed
 *   `AI_UNAVAILABLE` service.
 * - `assertMockTransportAllowed()` — the real boundary, enforced inside
 *   `ApiClient`, the only code in the app that calls `fetch`. While mocks are
 *   enabled in a non-production build (a superset of the demo, so a half-set
 *   configuration refuses too), the client refuses every request before it is
 *   built. A seam that was missed, an adapter selected by mistake or the mock
 *   itself therefore cannot reach any backend, production or otherwise. This is
 *   not UI hiding: nothing is sent.
 *
 * A production build cannot take either path: `MEDORA_MOCKS_STRIPPED` is the
 * constant `true`, so both answer "no mocks" and the guard stays out of the
 * way of the real API.
 */

export function isDemoAiMockAllowed(): boolean {
  const appEnv: unknown = import.meta.env.VITE_APP_ENV;
  return (
    import.meta.env.MEDORA_MOCKS_STRIPPED !== true &&
    (appEnv === 'development' || appEnv === 'staging') &&
    import.meta.env.VITE_ENABLE_MOCKS === 'true' &&
    env.enableMocks
  );
}

/** True while this build is a mock build and so must not touch the network. */
export function isMockTransportBlocked(): boolean {
  return import.meta.env.MEDORA_MOCKS_STRIPPED !== true && env.enableMocks;
}

/** What the transport throws instead of sending. Typed so callers and tests can tell it apart. */
export class MockTransportRefusedError extends Error {
  readonly code = 'MOCK_TRANSPORT_REFUSED';
  constructor(method: string) {
    // The path is left out on purpose: it can carry a patient handle.
    super(`${method} refused: this is a mock-only build and sends no network requests.`);
    this.name = 'MockTransportRefusedError';
  }
}

/**
 * The bypass flag lives on `globalThis` under a registered symbol, so the test
 * setup can set it without importing this module (importing it there would
 * load `configs/env` before a suite's own `vi.mock` of it).
 */
const TEST_BYPASS = Symbol.for('medora.mockTransportBypassForTests');

/**
 * Lets the unit suite exercise the real `ApiClient` against a stubbed `fetch`
 * (the suite runs with mocks on). Honoured only when Vitest is the runner
 * (`MODE === 'test'`); set by `src/test/setup.ts`, and a test in this folder
 * asserts no other source file mentions it.
 */
export function setMockTransportBypassForTests(bypass: boolean): void {
  (globalThis as Record<symbol, unknown>)[TEST_BYPASS] = bypass;
}

function bypassed(): boolean {
  return (
    import.meta.env.MODE === 'test' &&
    !import.meta.env.PROD &&
    (globalThis as Record<symbol, unknown>)[TEST_BYPASS] === true
  );
}

/** Throws before any request is built when this build must not use the network. */
export function assertMockTransportAllowed(method: string): void {
  if (bypassed()) return;
  if (isMockTransportBlocked()) throw new MockTransportRefusedError(method);
}
