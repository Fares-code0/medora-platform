import '@testing-library/react-native/extend-expect';

/**
 * Runs after `src/test/setup.ts`, whose platform fakes (keychain, network
 * state, fonts) stay in place. This turns the fixture services off, so the
 * app uses its real HTTP adapters, and points them at the local backend.
 */
process.env.EXPO_PUBLIC_API_BASE_URL =
  process.env.E2E_API_BASE_URL ?? 'http://localhost:3000/api/v1';
process.env.EXPO_PUBLIC_APP_ENV = 'development';
process.env.EXPO_PUBLIC_ENABLE_MOCKS = 'false';

// See environment.js.
const { nodeFetch } = globalThis as typeof globalThis & { nodeFetch: typeof fetch };
Object.defineProperty(globalThis, 'fetch', {
  configurable: true,
  writable: true,
  value: nodeFetch,
});
