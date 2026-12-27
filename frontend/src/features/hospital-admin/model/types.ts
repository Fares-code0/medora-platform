import type { Paginated } from '@/types/api';

/**
 * The Hospital Admin workspace's view of the hospital administration API
 * (#120; backend `hospitals/controllers/hospital-admin.controller.ts`,
 * `services/hospital-admin.service.ts`). Field for field what the server
 * serializes — nothing here is derived or invented.
 *
 * `status` stays the server's string: the hospital vocabulary is
 * `ACTIVE | SUSPENDED | INACTIVE` and the clinic/location/department one
 * `ACTIVE | INACTIVE`, and a value this client does not know is shown as
 * sent rather than coerced into one it does.
 */

export const ACTIVE_STATUSES = ['ACTIVE', 'INACTIVE'] as const;
export type ActiveStatus = (typeof ACTIVE_STATUSES)[number];

export interface HospitalProfile {
  readonly id: string;
  readonly publicId: string;
  readonly name: string;
  readonly legalName: string | null;
  readonly status: string;
  readonly timezone: string;
  readonly phone: string | null;
  readonly email: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface Clinic {
  readonly id: string;
  readonly publicId: string;
  readonly hospitalId: string;
  readonly name: string;
  readonly status: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface HospitalLocation {
  readonly id: string;
  readonly hospitalId: string;
  readonly name: string;
  readonly addressLine1: string;
  readonly addressLine2: string | null;
  readonly city: string;
  readonly region: string | null;
  readonly postalCode: string | null;
  readonly countryCode: string;
  readonly latitude: number | null;
  readonly longitude: number | null;
  readonly status: string;
  readonly timezone: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface Department {
  readonly id: string;
  readonly hospitalId: string;
  readonly name: string;
  readonly description: string;
  readonly status: string;
  readonly catalogueDepartmentId: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/** The list query every hospital-tier collection accepts (`page` 1+, `pageSize` 1–100). */
export interface ListQuery {
  readonly page: number;
  readonly pageSize: number;
  readonly q?: string | undefined;
  readonly status?: ActiveStatus | undefined;
}

export type Page<T> = Paginated<T>;

export interface ClinicInput {
  readonly name: string;
}

export interface LocationInput {
  readonly name: string;
  readonly addressLine1: string;
  readonly addressLine2: string | null;
  readonly city: string;
  readonly region: string | null;
  readonly postalCode: string | null;
  readonly countryCode: string;
  readonly latitude: number | null;
  readonly longitude: number | null;
  readonly timezone: string | null;
}

export interface DepartmentInput {
  readonly name: string;
  readonly description: string;
  /**
   * The catalogue department it stands for, or `null` for none. Its rooms take
   * their catalogue department from it, so without one it can hold no room
   * (#287). Left out of an edit that does not change it.
   */
  readonly catalogueDepartmentId?: string | null;
}

/** An active entry of the platform's department catalogue. */
export interface CatalogueDepartment {
  readonly id: string;
  readonly name: string;
}

/** The three collections a Hospital Admin manages in this workspace. */
export type EntityKind = 'clinics' | 'locations' | 'departments';

export interface EntityOf {
  readonly clinics: Clinic;
  readonly locations: HospitalLocation;
  readonly departments: Department;
}

export interface InputOf {
  readonly clinics: ClinicInput;
  readonly locations: LocationInput;
  readonly departments: DepartmentInput;
}
