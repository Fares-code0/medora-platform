import { apiClient } from '@/api/client';
import { asRecord, ifVersion, malformedResponse, readData, readString } from '@/api/http';

import type { OperationalListQuery } from '../rooms/rooms';

/**
 * Policies over HTTP: API section 18 (M23.5),
 * `backend/src/modules/administration/controllers/administration.controller.ts`
 * (class `@Roles('admin')`, `@HospitalScope()`).
 *
 * Policies are hospital-owned (#261, D-02): a Hospital Admin manages their
 * own hospital's; a Platform Admin may only read them (`?hospitalId=` narrows
 * the list to one hospital), and every write answers 403.
 *
 * | Port method | Endpoint                                |
 * | ----------- | --------------------------------------- |
 * | `list`      | `GET /administration/policies`          |
 * | `create`    | `POST /administration/policies` (201)   |
 * | `update`    | `PATCH /administration/policies/:id`    |
 * | `remove`    | `DELETE /administration/policies/:id` (204) |
 *
 * The server owns `version` (starts at "1", bumped on every edit) and
 * `updatedAt`; neither is ever sent as a field. An edit carries `updatedAt` as
 * `If-Match` (#534), so one made on an older text is refused (412).
 */

export const POLICY_LIMITS = { title: 200, category: 80, summary: 20_000 } as const;

export interface LivePolicy {
  readonly id: string;
  readonly title: string;
  readonly category: string;
  readonly summary: string;
  readonly version: string;
  /** ISO instant. */
  readonly updatedAt: string;
}

export interface NewPolicy {
  readonly title: string;
  readonly category: string;
  readonly summary: string;
}

/** Only the fields to change; `PATCH` leaves the rest alone. */
export type PolicyChanges = Partial<NewPolicy>;

export interface PoliciesService {
  list(query?: OperationalListQuery): Promise<readonly LivePolicy[]>;
  create(draft: NewPolicy): Promise<LivePolicy>;
  update(id: string, changes: PolicyChanges, updatedAt: string): Promise<LivePolicy>;
  remove(id: string): Promise<void>;
}

function toPolicy(value: unknown): LivePolicy {
  const what = 'policies[]';
  const record = asRecord(value, what);
  return {
    id: readString(record, 'id', what),
    title: readString(record, 'title', what),
    category: readString(record, 'category', what),
    summary: readString(record, 'summary', what),
    version: readString(record, 'version', what),
    updatedAt: readString(record, 'updatedAt', what),
  };
}

export function toPolicies(body: unknown): readonly LivePolicy[] {
  const data = readData(body, 'policies');
  if (!Array.isArray(data)) throw malformedResponse('policies');
  return (data as readonly unknown[]).map(toPolicy);
}

export function toPolicyRow(body: unknown): LivePolicy {
  return toPolicy(readData(body, 'policy'));
}

const PATH = '/administration/policies';

export const httpPoliciesService: PoliciesService = {
  list: async (query = {}) =>
    toPolicies(
      await apiClient.get(
        PATH,
        query.hospitalId === undefined ? undefined : { hospitalId: query.hospitalId },
      ),
    ),
  create: async (draft) => toPolicyRow(await apiClient.post(PATH, draft)),
  update: async (id, changes, updatedAt) =>
    toPolicyRow(
      await apiClient.patch(`${PATH}/${encodeURIComponent(id)}`, changes, ifVersion(updatedAt)),
    ),
  remove: async (id) => {
    await apiClient.delete<unknown>(`${PATH}/${encodeURIComponent(id)}`);
  },
};

export const policyKeys = {
  /** Prefix of every policies list; invalidating it refreshes each filter. */
  list: ['admin', 'policies', 'live'] as const,
  filtered: (hospitalId: string | null) =>
    ['admin', 'policies', 'live', hospitalId ?? 'all'] as const,
};
