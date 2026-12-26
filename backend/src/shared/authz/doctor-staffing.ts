/**
 * What one read of a doctor's staffing says (#175).
 *
 * The authorization guard asks three questions about a doctor on every
 * request: their clinical standing (F-09), the hospital of their active
 * employment (§2.15) and whether they are verified (owner decision #18).
 * Each used to be its own read of the same `doctors`, `doctor_employments`
 * and `hospitals` rows, four statements in all, each in its own
 * tenant-context transaction. The standing check now reads them once, and
 * the other two questions are answered from that read by the functions
 * below, which apply the same conditions their own queries do.
 *
 * ## It never outlives the guard's decision
 *
 * The standing check always reads the database; nothing here answers it.
 * The row set is held in the request's own store only while the guard decides
 * (`shareDoctorStaffing` to `forgetDoctorStaffing`); a standing check anywhere
 * else, sign-in's for one, holds nothing. A handler
 * that asks again reads again, no other request can see it, and an
 * employment ended or a verification withdrawn is seen by the next request
 * exactly as before.
 */

import type { DoctorPracticeStatus } from '../../generated/prisma/enums';
import { forgetInRequest, peekInRequest, refreshInRequest } from './request-scope';

export interface DoctorEmploymentFacts {
  readonly endedAt: Date | null;
  readonly hospitalId: string;
  readonly hospital: { readonly name: string; readonly status: string; readonly deletedAt: Date | null };
  /** One of the two latest by `started_at`: the only ones standing looks at. */
  readonly recent: boolean;
}

export interface DoctorStaffing {
  readonly deletedAt: Date | null;
  /** The Prisma enum name, e.g. `VERIFIED`. */
  readonly verificationStatus: string;
  readonly practiceStatus: DoctorPracticeStatus;
  /** Newest first. */
  readonly employments: readonly DoctorEmploymentFacts[];
}

const keyOf = (userId: string): string => `doctor-staffing:${userId}`;

const guardOf = (userId: string): string => `doctor-staffing-guard:${userId}`;

/** Called by the guard before it decides: its standing read may be reused until it has. */
export function shareDoctorStaffing(userId: string): void {
  void refreshInRequest(guardOf(userId), () => Promise.resolve(true));
}

/**
 * Runs `read` (always) and, inside the guard, keeps its answer for the rest of
 * it. `read` is told whether the guard is asking, because only then does a
 * policy read follow for it to answer as well (`guard-policy-rows.ts`).
 */
export function readDoctorStaffing(
  userId: string,
  read: (inGuard: boolean) => Promise<DoctorStaffing | null>,
): Promise<DoctorStaffing | null> {
  return peekInRequest(guardOf(userId)) === undefined
    ? read(false)
    : refreshInRequest(keyOf(userId), () => read(true));
}

/** The guard's own read, when it has just made one; `undefined` otherwise. */
export function knownDoctorStaffing(userId: string): Promise<DoctorStaffing | null> | undefined {
  return peekInRequest<DoctorStaffing | null>(keyOf(userId));
}

/** Called by the guard once it has decided. */
export function forgetDoctorStaffing(userId: string): void {
  forgetInRequest(guardOf(userId));
  forgetInRequest(keyOf(userId));
}
