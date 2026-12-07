import { apiClient } from '@/api/client';
import {
  asRecord,
  malformedResponse,
  readBoolean,
  readData,
  readString,
} from '@/api/http';

/**
 * The administrator's own profile over HTTP: `GET /me/profile`
 * (`backend/src/modules/users/controllers/self-profile.controller.ts`,
 * `@Authenticated()`, no role or scope guard: it answers the caller's own
 * document and nothing else).
 *
 * The document is `{ account, patient, doctor }`. An administrator has an
 * account and neither of the other two (`patient` and `doctor` are `null`), so
 * only `account` is read. `PATCH /me/profile` and `PUT /me/profile/photo` are
 * practitioner-only (404 for an account with no `doctors` row), so this screen
 * is **read-only**; the editable account fields (username, phone, password,
 * two-factor) are the Account and Security panels of My Settings, which the
 * screen links to rather than duplicates.
 *
 * What the demo profile held and the API has no contract for, and so is not
 * shown live: job title, biography, emergency contact, education,
 * certifications, links, landing-page preference, weekly digest, and the
 * session, device and activity lists on this screen.
 */

export interface LiveAdminAccount {
  readonly displayName: string;
  readonly firstName: string;
  readonly lastName: string;
  readonly email: string;
  readonly phone: string;
  readonly emailVerified: boolean;
  readonly twoFactorEnabled: boolean;
}

export function toAdminAccount(body: unknown): LiveAdminAccount {
  const root = asRecord(readData(body, 'profile'), 'profile');
  const what = 'profile.account';
  const account = root['account'];
  if (account === undefined || account === null) throw malformedResponse(what);
  const record = asRecord(account, what);
  return {
    displayName: readString(record, 'displayName', what),
    firstName: readString(record, 'firstName', what),
    lastName: readString(record, 'lastName', what),
    email: readString(record, 'email', what),
    phone: readString(record, 'phone', what),
    emailVerified: readBoolean(record, 'emailVerified', what),
    twoFactorEnabled: readBoolean(record, 'twoFactorEnabled', what),
  };
}

export const httpAdminProfileService = {
  load: async (): Promise<LiveAdminAccount> => toAdminAccount(await apiClient.get('/me/profile')),
};

export const adminProfileKeys = {
  account: ['admin', 'profile', 'live'] as const,
};
