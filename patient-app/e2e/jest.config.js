/**
 * The journeys in this folder need a running backend, so they have their own
 * configuration: `npm test` never picks them up. See e2e/README.md.
 */
const base = require('../jest.config');

module.exports = {
  ...base,
  rootDir: '..',
  testMatch: ['<rootDir>/e2e/**/*.e2e.tsx'],
  testEnvironment: '<rootDir>/e2e/environment.js',
  setupFilesAfterEnv: [...base.setupFilesAfterEnv, '<rootDir>/e2e/setup.ts'],
  testTimeout: 60_000,
  // The app's cache keeps five-minute clean-up timers, which would hold the process open.
  forceExit: true,
};
