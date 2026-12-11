import { apiClient } from '@/api/client';
import {
  asRecord,
  malformedResponse,
  readData,
  readEnum,
  readNumber,
  readString,
} from '@/api/http';
import type { MessageKey } from '@/i18n';

import type { OperationalListQuery } from '../rooms/rooms';

/**
 * Resources over HTTP: API section 18 (M23.2),
 * `backend/src/modules/administration/controllers/administration.controller.ts`.
 *
 * Resources are hospital-owned (D-02, ADR-061 §10 item 40; backend #260),
 * with the same rule as rooms (`../rooms/rooms.ts`): a Hospital Admin manages
 * its own hospital's; a Platform Admin only lists, across hospitals or
 * narrowed by `?hospitalId=`, and every write answers 403. Rows carry no
 * hospital id.
 *
 * | Port method | Endpoint                                       |
 * | ----------- | ---------------------------------------------- |
 * | `list`      | `GET /administration/resources[?hospitalId=]`  |
 * | `create`    | `POST /administration/resources` (201)         |
 * | `update`    | `PATCH /administration/resources/:id`          |
 * | `remove`    | `DELETE /administration/resources/:id` (204)   |
 *
 * `status` is derived by the server from `quantity` and `reorderLevel` and is
 * never sent. Both counts are non-negative integers up to the PostgreSQL
 * `integer` maximum.
 */

export const RESOURCE_STATUSES = ['in-stock', 'low', 'out'] as const;
export type LiveResourceStatus = (typeof RESOURCE_STATUSES)[number];

export const RESOURCE_STATUS_KEY: Record<LiveResourceStatus, MessageKey> = {
  'in-stock': 'admin.resources.status.inStock',
  low: 'admin.resources.status.low',
  out: 'admin.resources.status.out',
};

export const RESOURCE_LIMITS = {
  name: 120,
  category: 80,
  location: 120,
  count: 2_147_483_647,
} as const;

export interface LiveResource {
  readonly id: string;
  readonly name: string;
  readonly category: string;
  readonly location: string;
  readonly quantity: number;
  readonly reorderLevel: number;
  readonly status: LiveResourceStatus;
}

export interface NewResource {
  readonly name: string;
  readonly category: string;
  readonly location: string;
  readonly quantity: number;
  readonly reorderLevel: number;
}

/** Only the fields to change; `PATCH` leaves the rest alone. */
export type ResourceChanges = Partial<NewResource>;

export interface ResourcesService {
  list(query?: OperationalListQuery): Promise<readonly LiveResource[]>;
  create(draft: NewResource): Promise<LiveResource>;
  update(id: string, changes: ResourceChanges): Promise<LiveResource>;
  remove(id: string): Promise<void>;
}

function toResource(value: unknown): LiveResource {
  const what = 'resources[]';
  const record = asRecord(value, what);
  return {
    id: readString(record, 'id', what),
    name: readString(record, 'name', what),
    category: readString(record, 'category', what),
    location: readString(record, 'location', what),
    quantity: readNumber(record, 'quantity', what),
    reorderLevel: readNumber(record, 'reorderLevel', what),
    status: readEnum(record, 'status', RESOURCE_STATUSES, what),
  };
}

export function toResources(body: unknown): readonly LiveResource[] {
  const data = readData(body, 'resources');
  if (!Array.isArray(data)) throw malformedResponse('resources');
  return (data as readonly unknown[]).map(toResource);
}

export function toResourceRow(body: unknown): LiveResource {
  return toResource(readData(body, 'resource'));
}

/** True for a whole number the server's `integer` columns accept. */
export function isCount(value: number): boolean {
  return Number.isInteger(value) && value >= 0 && value <= RESOURCE_LIMITS.count;
}

const PATH = '/administration/resources';

export const httpResourcesService: ResourcesService = {
  list: async (query = {}) =>
    toResources(
      await apiClient.get(
        PATH,
        query.hospitalId === undefined ? undefined : { hospitalId: query.hospitalId },
      ),
    ),
  create: async (draft) => toResourceRow(await apiClient.post(PATH, draft)),
  update: async (id, changes) =>
    toResourceRow(await apiClient.patch(`${PATH}/${encodeURIComponent(id)}`, changes)),
  remove: async (id) => {
    await apiClient.delete<unknown>(`${PATH}/${encodeURIComponent(id)}`);
  },
};

export const resourceKeys = {
  /** Prefix of every resources list; invalidating it refreshes each filter. */
  list: ['admin', 'resources', 'live'] as const,
  filtered: (hospitalId: string | null) =>
    ['admin', 'resources', 'live', hospitalId ?? 'all'] as const,
};
