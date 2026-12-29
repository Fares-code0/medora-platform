/**
 * React Native's Jest environment, plus Node's own `fetch` under another name.
 *
 * Expo replaces the global `fetch` with a native module, which Jest can only
 * stub. The journeys need requests that really leave the process, so
 * `setup.ts` puts this one back.
 */
const presetEnvironment = require(
  require.resolve(require('jest-expo/jest-preset').testEnvironment),
);
const Base = presetEnvironment.default ?? presetEnvironment;

module.exports = class EndToEndEnvironment extends Base {
  async setup() {
    await super.setup();
    this.global.nodeFetch = fetch;
  }
};
