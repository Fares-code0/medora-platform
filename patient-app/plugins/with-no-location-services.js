/**
 * Removes expo-location's two location foreground services from the Android
 * build (`docs/STORE_PRIVACY.md` §1.1).
 *
 * expo-location's own `AndroidManifest.xml` declares two services with
 * `android:foregroundServiceType="location"`: `LocationTaskService`, which
 * delivers background updates to a TaskManager task, and
 * `LocationForegroundService`, its newer foreground-service API. The manifest
 * merger copies both into every app that installs the library, whatever the
 * config plugin's options say.
 *
 * Medora uses neither. Nearby reads ONE position while the screen is open
 * (`src/features/hospitals/compare/location.ts`; `location.test.ts` fails on
 * any watch, background or task call), `expo-task-manager` is not installed,
 * and FOREGROUND_SERVICE / FOREGROUND_SERVICE_LOCATION / ACCESS_BACKGROUND_LOCATION
 * are not requested. So the two components could never run, but a store
 * reviewer reading the merged manifest sees "location foreground service" and
 * is entitled to ask why. Marking them `tools:node="remove"` in the app's
 * manifest makes the merger drop them, so the shipped manifest says what the
 * app does.
 *
 * If a future expo-location adds another such service, `store-privacy.test.ts`
 * fails until it is listed here.
 */

// Expo loads config plugins with Node's `require`, before any bundler runs.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { AndroidConfig, withAndroidManifest } = require('expo/config-plugins');

/** Fully qualified: the library's manifest names them relative to `expo.modules.location`. */
const LOCATION_SERVICES = [
  'expo.modules.location.services.LocationTaskService',
  'expo.modules.location.next.locationForegroundService.LocationForegroundService',
];

const TOOLS_NAMESPACE = 'http://schemas.android.com/tools';

/** Adds a `tools:node="remove"` entry for each service to the app manifest. */
function removeLocationServices(androidManifest) {
  androidManifest.manifest.$ = { ...androidManifest.manifest.$, 'xmlns:tools': TOOLS_NAMESPACE };

  const application = AndroidConfig.Manifest.getMainApplicationOrThrow(androidManifest);
  const others = (application.service ?? []).filter(
    (service) => !LOCATION_SERVICES.includes(service.$['android:name']),
  );
  application.service = [
    ...others,
    ...LOCATION_SERVICES.map((name) => ({ $: { 'android:name': name, 'tools:node': 'remove' } })),
  ];
  return androidManifest;
}

function withNoLocationServices(config) {
  return withAndroidManifest(config, (mod) => {
    mod.modResults = removeLocationServices(mod.modResults);
    return mod;
  });
}

module.exports = withNoLocationServices;
module.exports.LOCATION_SERVICES = LOCATION_SERVICES;
module.exports.removeLocationServices = removeLocationServices;
