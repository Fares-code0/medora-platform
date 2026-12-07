import * as Location from 'expo-location';
import { Linking } from 'react-native';

import {
  coarsen,
  LOCATION_TIMEOUT_MS,
  openSettings,
  readCoarsePosition,
  readPermission,
  requestPermission,
  toNear,
} from './location';

/**
 * Compare Hospitals — the one module that touches device location.
 *
 * Pins coarsening to two decimals, the permission mapping, that merely
 * reading the permission never prompts, that a position is read once at
 * low accuracy (services check first, 15 s timeout), and that no
 * background or watch API is ever used.
 */

jest.mock('expo-location', () => ({
  Accuracy: { Low: 2 },
  PermissionStatus: { UNDETERMINED: 'undetermined', GRANTED: 'granted', DENIED: 'denied' },
  getForegroundPermissionsAsync: jest.fn(),
  requestForegroundPermissionsAsync: jest.fn(),
  requestBackgroundPermissionsAsync: jest.fn(),
  hasServicesEnabledAsync: jest.fn(),
  getCurrentPositionAsync: jest.fn(),
  watchPositionAsync: jest.fn(),
  startLocationUpdatesAsync: jest.fn(),
}));

const mocked = Location as jest.Mocked<typeof Location>;

function permission(status: string, canAskAgain: boolean) {
  return {
    status,
    granted: status === 'granted',
    canAskAgain,
    expires: 'never',
  } as unknown as Location.LocationPermissionResponse;
}

afterEach(() => {
  jest.useRealTimers();
});

describe('coarsen and toNear', () => {
  it('rounds to two decimals', () => {
    expect(coarsen(31.95678)).toBe(31.96);
    expect(coarsen(35.91234)).toBe(35.91);
    expect(toNear(31.95678, 35.91234)).toBe('31.96,35.91');
  });

  it('keeps trailing zeros so the shape is always lat,lng with two decimals', () => {
    expect(toNear(32, 35.5)).toBe('32.00,35.50');
  });

  it('handles negative coordinates', () => {
    expect(toNear(-33.86882, -151.20929)).toBe('-33.87,-151.21');
    expect(toNear(-0.004, 0.004)).toMatch(/^-?0\.00,0\.00$/);
  });
});

describe('readPermission', () => {
  it.each([
    ['granted', permission('granted', true), 'granted'],
    ['undetermined', permission('undetermined', true), 'undetermined'],
    ['denied but can ask again', permission('denied', true), 'denied'],
    ['denied and cannot ask again', permission('denied', false), 'blocked'],
  ])('maps %s', async (_name, response, expected) => {
    mocked.getForegroundPermissionsAsync.mockResolvedValue(response);
    await expect(readPermission()).resolves.toBe(expected);
  });

  it('never raises the OS prompt', async () => {
    mocked.getForegroundPermissionsAsync.mockResolvedValue(permission('undetermined', true));
    await readPermission();
    expect(mocked.requestForegroundPermissionsAsync).not.toHaveBeenCalled();
  });
});

describe('requestPermission', () => {
  it('raises the prompt and maps the answer', async () => {
    mocked.requestForegroundPermissionsAsync.mockResolvedValue(permission('granted', true));
    await expect(requestPermission()).resolves.toBe('granted');
    expect(mocked.requestForegroundPermissionsAsync).toHaveBeenCalledTimes(1);

    mocked.requestForegroundPermissionsAsync.mockResolvedValue(permission('denied', false));
    await expect(requestPermission()).resolves.toBe('blocked');
  });
});

describe('readCoarsePosition', () => {
  it('reports servicesOff without reading a position', async () => {
    mocked.hasServicesEnabledAsync.mockResolvedValue(false);
    await expect(readCoarsePosition()).resolves.toEqual({ kind: 'servicesOff' });
    expect(mocked.getCurrentPositionAsync).not.toHaveBeenCalled();
  });

  it('returns a coarse near string, read once at low accuracy', async () => {
    mocked.hasServicesEnabledAsync.mockResolvedValue(true);
    mocked.getCurrentPositionAsync.mockResolvedValue({
      coords: { latitude: 31.95678, longitude: 35.91234 },
    } as Location.LocationObject);

    await expect(readCoarsePosition()).resolves.toEqual({ kind: 'ok', near: '31.96,35.91' });
    expect(mocked.getCurrentPositionAsync).toHaveBeenCalledTimes(1);
    expect(mocked.getCurrentPositionAsync).toHaveBeenCalledWith({
      accuracy: Location.Accuracy.Low,
    });
  });

  it('reports unavailable when the read fails', async () => {
    mocked.hasServicesEnabledAsync.mockResolvedValue(true);
    mocked.getCurrentPositionAsync.mockRejectedValue(new Error('provider detail'));
    await expect(readCoarsePosition()).resolves.toEqual({ kind: 'unavailable' });
  });

  it('reports unavailable after the timeout', async () => {
    jest.useFakeTimers();
    mocked.hasServicesEnabledAsync.mockResolvedValue(true);
    mocked.getCurrentPositionAsync.mockReturnValue(new Promise(() => undefined));

    const result = readCoarsePosition();
    await jest.advanceTimersByTimeAsync(LOCATION_TIMEOUT_MS);
    await expect(result).resolves.toEqual({ kind: 'unavailable' });
  });

  it('does not time out when the fix arrives in time, and leaves no timer behind', async () => {
    jest.useFakeTimers();
    mocked.hasServicesEnabledAsync.mockResolvedValue(true);
    mocked.getCurrentPositionAsync.mockResolvedValue({
      coords: { latitude: 1.234, longitude: 2.345 },
    } as Location.LocationObject);

    await expect(readCoarsePosition()).resolves.toEqual({ kind: 'ok', near: '1.23,2.35' });
    expect(jest.getTimerCount()).toBe(0);
  });
});

describe('no background location', () => {
  it('never calls a background, watch or task API on any path', async () => {
    mocked.getForegroundPermissionsAsync.mockResolvedValue(permission('granted', true));
    mocked.requestForegroundPermissionsAsync.mockResolvedValue(permission('granted', true));
    mocked.hasServicesEnabledAsync.mockResolvedValueOnce(false).mockResolvedValue(true);
    mocked.getCurrentPositionAsync
      .mockResolvedValueOnce({ coords: { latitude: 1, longitude: 2 } } as Location.LocationObject)
      .mockRejectedValueOnce(new Error('x'));

    await readPermission();
    await requestPermission();
    await readCoarsePosition();
    await readCoarsePosition();
    await readCoarsePosition();

    expect(mocked.requestBackgroundPermissionsAsync).not.toHaveBeenCalled();
    expect(mocked.watchPositionAsync).not.toHaveBeenCalled();
    expect(mocked.startLocationUpdatesAsync).not.toHaveBeenCalled();
  });
});

describe('openSettings', () => {
  it('sends the patient to the app’s Settings page', async () => {
    const spy = jest.spyOn(Linking, 'openSettings').mockResolvedValue(undefined);
    await openSettings();
    expect(spy).toHaveBeenCalledTimes(1);
    spy.mockRestore();
  });
});
