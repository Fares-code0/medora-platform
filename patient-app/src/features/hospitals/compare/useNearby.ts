import { useCallback, useEffect, useRef, useState } from 'react';

import {
  readCoarsePosition,
  readPermission,
  requestPermission,
  servicesEnabled,
  type LocationPermission,
} from './location';

/**
 * Nearby, as a small state machine. Every transition starts from the
 * patient's own tap; nothing here runs on mount.
 *
 *   off ──tap Nearby──▶ (permission already granted) ──▶ locating
 *                     ▶ (undetermined / denied)        ──▶ explaining
 *                     ▶ (blocked)                      ──▶ blocked
 *                     ▶ (refused, services off)        ──▶ servicesOff
 *   explaining ──Continue──▶ OS dialog ──▶ locating | denied | blocked
 *   explaining ──Not now───▶ off
 *   locating ──▶ on | servicesOff | unavailable
 *   any ──turn off──▶ off (the position is dropped; a late fix is ignored)
 *
 * A denial is final until the patient taps again: `denied` offers a retry
 * that goes back through the explanation, and `blocked` offers Settings —
 * plus a re-check that only READS the permission, for a patient who has
 * just allowed it there.
 */
export type NearbyStatus =
  | 'off'
  | 'checking'
  | 'explaining'
  | 'locating'
  | 'on'
  | 'denied'
  | 'blocked'
  | 'servicesOff'
  | 'unavailable';

export interface Nearby {
  readonly status: NearbyStatus;
  /** The coarse `"lat,lng"` while Nearby is on; otherwise `undefined`. */
  readonly near: string | undefined;
  /** Nearby was tapped: check, then explain or locate. */
  readonly start: () => void;
  /** The patient read the explanation and chose to continue. */
  readonly confirmExplanation: () => void;
  /** The patient dismissed the explanation. */
  readonly dismissExplanation: () => void;
  /** Turn Nearby off, or cancel a lookup, and forget the position. */
  readonly stop: () => void;
}

export interface NearbyOptions {
  /** A position arrived. */
  readonly onLocated?: () => void;
  /** The position was dropped — by the patient, or because the screen closed. */
  readonly onStopped?: () => void;
}

export function useNearby(options: NearbyOptions = {}): Nearby {
  const [status, setStatus] = useState<NearbyStatus>('off');
  const [near, setNear] = useState<string | undefined>(undefined);
  // Each tap starts a new run; a result from an older run (or one that
  // arrives after `stop`) is discarded.
  const generation = useRef(0);
  const callbacks = useRef(options);
  callbacks.current = options;

  const locate = useCallback(async (current: number) => {
    setStatus('locating');
    const result = await readCoarsePosition();
    if (current !== generation.current) return;
    if (result.kind === 'ok') {
      setNear(result.near);
      setStatus('on');
      callbacks.current.onLocated?.();
    } else {
      setStatus(result.kind);
    }
  }, []);

  /** Settles a permission answer that is not `granted`. */
  const settleRefusal = useCallback(
    async (current: number, permission: LocationPermission, otherwise: NearbyStatus) => {
      // iOS reports location services switched off system-wide as a final
      // refusal; say what is really off rather than blaming Medora's setting.
      const servicesOn = await servicesEnabled().catch(() => true);
      if (current !== generation.current) return;
      if (!servicesOn) setStatus('servicesOff');
      else setStatus(permission === 'blocked' ? 'blocked' : otherwise);
    },
    [],
  );

  const run = useCallback(
    (ask: () => Promise<LocationPermission>, otherwise: NearbyStatus) => {
      const current = ++generation.current;
      setStatus('checking');
      ask().then(
        (permission) => {
          if (current !== generation.current) return;
          if (permission === 'granted') void locate(current);
          else void settleRefusal(current, permission, otherwise);
        },
        () => {
          if (current === generation.current) setStatus('unavailable');
        },
      );
    },
    [locate, settleRefusal],
  );

  const start = useCallback(() => run(readPermission, 'explaining'), [run]);
  const confirmExplanation = useCallback(() => run(requestPermission, 'denied'), [run]);

  const stop = useCallback(() => {
    generation.current += 1;
    setNear(undefined);
    setStatus('off');
    callbacks.current.onStopped?.();
  }, []);

  // Leaving the screen is turning Nearby off.
  useEffect(
    () => () => {
      generation.current += 1;
      callbacks.current.onStopped?.();
    },
    [],
  );

  return { status, near, start, confirmExplanation, dismissExplanation: stop, stop };
}
