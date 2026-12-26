/**
 * The policy slices, handed from the authorization guard's read to the
 * maintenance guard's (#175).
 *
 * On every request by a doctor the two guards run one after the other, and
 * each read the database under the same `system` scope: the doctor's staffing,
 * then `platform_settings`. The staffing statement now returns the slices as
 * well, and the maintenance guard's policy read takes them from here instead
 * of sending its own statement.
 *
 * ## One request, one use
 *
 * The rows live in the request's own store and are removed by the read that
 * takes them, so nothing is cached: no other request can see them, a handler
 * that asks for the policy reads the database again, and a switch flipped by
 * an administrator is seen by the next request exactly as before.
 */

import { forgetInRequest, peekInRequest, refreshInRequest } from '../authz/request-scope';

/** The slices the policy is built from (`PrismaPlatformPolicySource`). */
export const POLICY_SLICES = ['security', 'general', 'retention'] as const;

/** `{ slice: stored value }`; a slice with no row is absent. */
export type StoredPolicySlices = Readonly<Record<string, unknown>>;

const KEY = 'platform-policy-slices';

export function handOverPolicySlices(slices: StoredPolicySlices): void {
  void refreshInRequest(KEY, () => Promise.resolve(slices));
}

/** The slices the guard has just read, once; `undefined` when there are none. */
export function takePolicySlices(): Promise<StoredPolicySlices> | undefined {
  const slices = peekInRequest<StoredPolicySlices>(KEY);
  forgetInRequest(KEY);
  return slices;
}
