import { apiClient } from '@/api/client';
import {
  asRecord,
  fetchAllPages,
  readArray,
  readData,
  readEnum,
  readPage,
  readString,
} from '@/api/http';
import type { MessageKey } from '@/i18n';

/**
 * Staff over HTTP: API section 18 (M23.2),
 * `backend/src/modules/administration/controllers/administration.controller.ts`
 * (class `@Roles('admin')`, no `@HospitalScope`: the roster is one platform
 * table with no `hospital_id`, so a Platform Admin reads and writes it
 * without a hospital context).
 *
 * | Port method | Endpoint                                               |
 * | ----------- | ------------------------------------------------------ |
 * | `list`      | `GET /administration/staff?page&pageSize` (paged)      |
 * | `listAll`   | the same route, every page (pickers and name lookups)  |
 * | `create`    | `POST /administration/staff` (201)                     |
 * | `update`    | `PATCH /administration/staff/:id`                      |
 * | `remove`    | `DELETE /administration/staff/:id` (204, soft delete)  |
 *
 * The route offers paging only: no search, role, department or status
 * parameter exists, so those filters apply to the page in view.
 * `permissions` is returned and is never written from this screen.
 */

export const STAFF_ROLES = ['doctor', 'nurse', 'receptionist', 'laboratory', 'pharmacy'] as const;
export type LiveStaffRole = (typeof STAFF_ROLES)[number];

export const PRESENCE_STATUSES = ['on-duty', 'on-break', 'off-duty', 'on-leave'] as const;
export type LivePresence = (typeof PRESENCE_STATUSES)[number];

export const STAFF_ROLE_KEY: Record<LiveStaffRole, MessageKey> = {
  doctor: 'admin.staff.role.doctor',
  nurse: 'admin.staff.role.nurse',
  receptionist: 'admin.staff.role.receptionist',
  laboratory: 'admin.staff.role.laboratory',
  pharmacy: 'admin.staff.role.pharmacy',
};

export const PRESENCE_KEY: Record<LivePresence, MessageKey> = {
  'on-duty': 'admin.staff.presence.onDuty',
  'on-break': 'admin.staff.presence.onBreak',
  'off-duty': 'admin.staff.presence.offDuty',
  'on-leave': 'admin.staff.presence.onLeave',
};

export const STAFF_PAGE_SIZE = 20;

export const STAFF_LIMITS = {
  name: 120,
  title: 80,
  phone: 30,
  email: 254,
  workingHours: 80,
} as const;

export interface LiveStaff {
  readonly id: string;
  readonly name: string;
  readonly role: LiveStaffRole;
  readonly title: string;
  readonly departmentId: string;
  readonly department: string;
  readonly status: LivePresence;
  readonly phone: string;
  readonly email: string;
  readonly workingHours: string;
  readonly permissions: readonly string[];
}

export interface NewStaff {
  readonly name: string;
  readonly role: LiveStaffRole;
  readonly title: string;
  readonly departmentId: string;
  readonly status: LivePresence;
  readonly phone: string;
  readonly email: string;
  readonly workingHours: string;
}

/** Only the fields to change; `PATCH` leaves the rest alone. */
export type StaffChanges = Partial<NewStaff>;

export interface StaffPage {
  readonly items: readonly LiveStaff[];
  readonly page: number;
  readonly pageSize: number;
  readonly totalItems: number;
  readonly totalPages: number;
}

export interface StaffService {
  list(page: number, pageSize?: number): Promise<StaffPage>;
  listAll(): Promise<readonly LiveStaff[]>;
  create(draft: NewStaff): Promise<LiveStaff>;
  update(id: string, changes: StaffChanges): Promise<LiveStaff>;
  remove(id: string): Promise<void>;
}

function toStaff(value: unknown): LiveStaff {
  const what = 'staff[]';
  const record = asRecord(value, what);
  return {
    id: readString(record, 'id', what),
    name: readString(record, 'name', what),
    role: readEnum(record, 'role', STAFF_ROLES, what),
    title: readString(record, 'title', what),
    departmentId: readString(record, 'departmentId', what),
    department: readString(record, 'department', what),
    status: readEnum(record, 'status', PRESENCE_STATUSES, what),
    phone: readString(record, 'phone', what),
    email: readString(record, 'email', what),
    workingHours: readString(record, 'workingHours', what),
    permissions: readArray(record, 'permissions', what).filter(
      (entry): entry is string => typeof entry === 'string',
    ),
  };
}

export function toStaffPage(body: unknown): StaffPage {
  const page = readPage(body, 'staff');
  return { ...page, items: page.items.map(toStaff) };
}

export function toStaffRow(body: unknown): LiveStaff {
  return toStaff(readData(body, 'staff member'));
}

const PATH = '/administration/staff';

export const httpStaffService: StaffService = {
  list: async (page, pageSize = STAFF_PAGE_SIZE) =>
    toStaffPage(await apiClient.get(PATH, { page, pageSize })),
  listAll: async () =>
    (await fetchAllPages((page, pageSize) => apiClient.get(PATH, { page, pageSize }), 'staff')).map(
      toStaff,
    ),
  create: async (draft) => toStaffRow(await apiClient.post(PATH, draft)),
  update: async (id, changes) =>
    toStaffRow(await apiClient.patch(`${PATH}/${encodeURIComponent(id)}`, changes)),
  remove: async (id) => {
    await apiClient.delete<unknown>(`${PATH}/${encodeURIComponent(id)}`);
  },
};

export const staffKeys = {
  root: ['admin', 'staff', 'live'] as const,
  page: (page: number) => ['admin', 'staff', 'live', 'page', page] as const,
  all: ['admin', 'staff', 'live', 'all'] as const,
};
