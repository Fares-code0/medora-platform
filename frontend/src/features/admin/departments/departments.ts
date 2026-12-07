import { apiClient } from '@/api/client';
import {
  asRecord,
  malformedResponse,
  readData,
  readEnum,
  readNumber,
  readOptionalString,
  readString,
} from '@/api/http';

/**
 * Departments over HTTP: API section 18 (M23.2),
 * `backend/src/modules/administration/controllers/administration.controller.ts`
 * (class `@Roles('admin')`, no `@HospitalScope`; one platform table).
 *
 * | Port method | Endpoint                                          |
 * | ----------- | ------------------------------------------------- |
 * | `list`      | `GET /administration/departments` (bare array)    |
 * | `create`    | `POST /administration/departments` (201)          |
 * | `update`    | `PATCH /administration/departments/:id`           |
 * | `remove`    | `DELETE /administration/departments/:id` (204)    |
 *
 * `staffCount` is computed by the server and never sent. Deleting a
 * department that still has staff answers 409 with the count in its detail.
 * `headStaffId: null` clears the head; `description: ''` clears the text.
 */

export const DEPARTMENT_STATUSES = ['active', 'inactive'] as const;
export type LiveDepartmentStatus = (typeof DEPARTMENT_STATUSES)[number];

export const DEPARTMENT_LIMITS = { name: 120, description: 300 } as const;

export interface LiveDepartment {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly status: LiveDepartmentStatus;
  readonly headStaffId: string | null;
  readonly staffCount: number;
}

export interface NewDepartment {
  readonly name: string;
  readonly description: string;
  readonly status: LiveDepartmentStatus;
  readonly headStaffId: string | null;
}

/** Only the fields to change; `PATCH` leaves the rest alone. */
export type DepartmentChanges = Partial<NewDepartment>;

export interface DepartmentsService {
  list(): Promise<readonly LiveDepartment[]>;
  create(draft: NewDepartment): Promise<LiveDepartment>;
  update(id: string, changes: DepartmentChanges): Promise<LiveDepartment>;
  remove(id: string): Promise<void>;
}

function toDepartment(value: unknown): LiveDepartment {
  const what = 'departments[]';
  const record = asRecord(value, what);
  return {
    id: readString(record, 'id', what),
    name: readString(record, 'name', what),
    description: readOptionalString(record, 'description', what) ?? '',
    status: readEnum(record, 'status', DEPARTMENT_STATUSES, what),
    headStaffId: readOptionalString(record, 'headStaffId', what),
    staffCount: readNumber(record, 'staffCount', what),
  };
}

export function toDepartments(body: unknown): readonly LiveDepartment[] {
  const data = readData(body, 'departments');
  if (!Array.isArray(data)) throw malformedResponse('departments');
  return (data as readonly unknown[]).map(toDepartment);
}

export function toDepartmentRow(body: unknown): LiveDepartment {
  return toDepartment(readData(body, 'department'));
}

const PATH = '/administration/departments';

export const httpDepartmentsService: DepartmentsService = {
  list: async () => toDepartments(await apiClient.get(PATH)),
  create: async (draft) => toDepartmentRow(await apiClient.post(PATH, draft)),
  update: async (id, changes) =>
    toDepartmentRow(await apiClient.patch(`${PATH}/${encodeURIComponent(id)}`, changes)),
  remove: async (id) => {
    await apiClient.delete<unknown>(`${PATH}/${encodeURIComponent(id)}`);
  },
};

export const departmentKeys = {
  list: ['admin', 'departments', 'live'] as const,
};
