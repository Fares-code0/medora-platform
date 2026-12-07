import * as Location from 'expo-location';
import { Linking } from 'react-native';

/**
 * The one place this app touches the device's location (Compare
 * Hospitals → Nearby). `docs/STORE_PRIVACY.md` §1 describes it.
 *
 * ── The terms ─────────────────────────────────────────────────────────
 * - **Foreground only.** Nothing here asks for, or can use, background
 *   location; the manifest blocks it, and FINE location, too.
 * - **Asked only from a tap on Nearby,** after the screen has explained
 *   why (`NearbyPanel`). Reading the current permission
 *   (`readPermission`) never raises a prompt.
 * - **One reading, coarse.** A single low-accuracy fix, then rounded to
 *   two decimal places (about a kilometre) before anything else sees it.
 *   iOS is configured to offer approximate location by default
 *   (`isIosReducedAccuracyByDefault`); Android holds COARSE only.
 *   No watch, no history, no storage: the value lives in the screen's
 *   state, and the results computed from it are removed from the query
 *   cache when Nearby is turned off or the screen closes
 *   (`forgetNearbyResults`).
 * - **Never logged, never in analytics.** Nothing in this module or its
 *   callers passes the position to `logger` or `track`.
 */

/** Where the permission stands, without asking for it. */
export type LocationPermission = 'granted' | 'undetermined' | 'denied' | 'blocked';

/** Two decimal places ≈ 1.1 km: enough to rank hospitals, not to find a home. */
const COARSE_DECIMALS = 2;

/** A fix that takes longer than this is reported as unavailable. */
export const LOCATION_TIMEOUT_MS = 15_000;

function toPermission(response: Location.LocationPermissionResponse): LocationPermission {
  if (response.granted) return 'granted';
  // `canAskAgain: false` is the OS saying another request would show no
  // dialog — only Settings can change it now.
  if (!response.canAskAgain) return 'blocked';
  return response.status === Location.PermissionStatus.UNDETERMINED ? 'undetermined' : 'denied';
}

export async function readPermission(): Promise<LocationPermission> {
  return toPermission(await Location.getForegroundPermissionsAsync());
}

/** Raises the OS dialog. Call only from the patient's own tap. */
export async function requestPermission(): Promise<LocationPermission> {
  return toPermission(await Location.requestForegroundPermissionsAsync());
}

export type CoarsePositionResult =
  | { readonly kind: 'ok'; readonly near: string }
  | { readonly kind: 'servicesOff' }
  | { readonly kind: 'unavailable' };

/** Rounds a coordinate to the coarse grid. Exported for its test. */
export function coarsen(value: number): number {
  const factor = 10 ** COARSE_DECIMALS;
  return Math.round(value * factor) / factor;
}

/** `"lat,lng"`, the shape `GET /patient/discovery/search` takes for `near`. */
export function toNear(latitude: number, longitude: number): string {
  return `${coarsen(latitude).toFixed(COARSE_DECIMALS)},${coarsen(longitude).toFixed(COARSE_DECIMALS)}`;
}

/**
 * One coarse position, or why there is none. The caller has already
 * confirmed the permission; this does not ask for it.
 */
/**
 * Whether location services are on for the whole phone. iOS reports a
 * permission as denied-and-final while they are off, so a "blocked"
 * answer is checked against this before telling the patient Medora is
 * the one turned off.
 */
export function servicesEnabled(): Promise<boolean> {
  return Location.hasServicesEnabledAsync();
}

export async function readCoarsePosition(): Promise<CoarsePositionResult> {
  if (!(await servicesEnabled())) return { kind: 'servicesOff' };

  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), LOCATION_TIMEOUT_MS);
  });

  try {
    const position = await Promise.race([
      Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Low }),
      timeout,
    ]);
    if (position === null) return { kind: 'unavailable' };
    return { kind: 'ok', near: toNear(position.coords.latitude, position.coords.longitude) };
  } catch {
    // Deliberately not logged: the error can carry the provider's detail.
    return { kind: 'unavailable' };
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/** Sends the patient to this app's page in Settings, for a blocked permission. */
export function openSettings(): Promise<void> {
  return Linking.openSettings();
}
