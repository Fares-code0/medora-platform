import { apiClient } from '@/api/client';
import { asRecord, readBoolean, readOptionalString, readPage, readString } from '@/api/http';

import { HOSPITAL_SEARCH_MAX, HOSPITALS_PAGE_SIZE, type AdminRosterStatus } from './hospitals';

/**
 * Who holds Platform Admin scope (#288): `GET /platform/admins`,
 * `roles.manage` on the platform tier. A read only; the grant and revoke
 * routes exist, and this screen offers neither.
 *
 * A row is one grant, not one account: someone granted again after a
 * revocation has a row for each.
 */
export interface PlatformAdminGrant {
  /** The account's `usr_…` id. */
  readonly userId: string;
  readonly displayName: string;
  readonly startedAt: string;
  readonly revokedAt: string | null;
  /** In force now, by the server's own rule: more than "not revoked". */
  readonly active: boolean;
}

/**
 * - `active`: the grant is in force;
 * - `dormant`: never revoked, but its account is deactivated or no longer an
 *   administrator. It gives nothing now and would again if that were undone,
 *   so it must not read as revoked;
 * - `revoked`: ended.
 */
export type GrantState = 'active' | 'dormant' | 'revoked';

export function grantState(grant: PlatformAdminGrant): GrantState {
  if (grant.revokedAt !== null) return 'revoked';
  return grant.active ? 'active' : 'dormant';
}

export interface PlatformAdminQuery {
  readonly page: number;
  readonly status: AdminRosterStatus;
  /** Matches the display name; trimmed, and left out when blank. */
  readonly q: string;
}

export function toPlatformAdmin(value: unknown): PlatformAdminGrant {
  const what = 'platform admin';
  const record = asRecord(value, what);
  return {
    userId: readString(record, 'userId', what),
    displayName: readString(record, 'displayName', what),
    startedAt: readString(record, 'startedAt', what),
    revokedAt: readOptionalString(record, 'revokedAt', what),
    active: readBoolean(record, 'active', what),
  };
}

export async function listPlatformAdmins(query: PlatformAdminQuery, signal?: AbortSignal) {
  const q = query.q.trim().slice(0, HOSPITAL_SEARCH_MAX);
  const page = readPage(
    await apiClient.get(
      '/platform/admins',
      {
        page: query.page,
        pageSize: HOSPITALS_PAGE_SIZE,
        status: query.status,
        ...(q === '' ? {} : { q }),
      },
      signal === undefined ? {} : { signal },
    ),
    'platform admins',
  );
  return { ...page, items: page.items.map(toPlatformAdmin) };
}

export const platformAdminKeys = {
  list: ({ page, status, q }: PlatformAdminQuery) =>
    ['admin', 'platform-admins', status, q, page] as const,
};
