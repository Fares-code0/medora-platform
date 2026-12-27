import { apiClient } from '@/api/client';
import { malformedResponse, readData, readPage } from '@/api/http';

import type {
  ActiveStatus,
  CatalogueDepartment,
  Clinic,
  ClinicInput,
  Department,
  DepartmentInput,
  EntityKind,
  HospitalLocation,
  HospitalProfile,
  ListQuery,
  LocationInput,
  Page,
} from '../model/types';

/**
 * The hospital administration API, for the Hospital Admin workspace (#120).
 *
 * Live only. There is no mock adapter: the demo backend has no hospital
 * assignments, so no demo account is ever routed here (`useAdminScope`), and
 * a seeded stand-in would be fabricated hospital data presented as real.
 *
 * Every route takes the hospital in its path, and that id always comes from
 * the session's `adminScope` — never from the URL or a form. The server
 * confines a Hospital Admin to its own hospital (403 for any other) and
 * requires `settings.manageSystem`; this module only carries the request.
 *
 * Responses are read strictly: a body that is not the documented shape is a
 * `malformed_response` error, never a partially rendered row.
 */

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function str(record: Record<string, unknown>, key: string, what: string): string {
  const value = record[key];
  if (typeof value !== 'string') throw malformedResponse(what);
  return value;
}

function strOrNull(record: Record<string, unknown>, key: string, what: string): string | null {
  const value = record[key];
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string') throw malformedResponse(what);
  return value;
}

function numOrNull(record: Record<string, unknown>, key: string, what: string): number | null {
  const value = record[key];
  if (value === null || value === undefined) return null;
  if (typeof value !== 'number' || !Number.isFinite(value)) throw malformedResponse(what);
  return value;
}

function asRecord(value: unknown, what: string): Record<string, unknown> {
  if (!isRecord(value)) throw malformedResponse(what);
  return value;
}

export function parseHospital(value: unknown): HospitalProfile {
  const what = 'hospital';
  const r = asRecord(value, what);
  return {
    id: str(r, 'id', what),
    publicId: str(r, 'publicId', what),
    name: str(r, 'name', what),
    legalName: strOrNull(r, 'legalName', what),
    status: str(r, 'status', what),
    timezone: str(r, 'timezone', what),
    phone: strOrNull(r, 'phone', what),
    email: strOrNull(r, 'email', what),
    createdAt: str(r, 'createdAt', what),
    updatedAt: str(r, 'updatedAt', what),
  };
}

export function parseClinic(value: unknown): Clinic {
  const what = 'clinic';
  const r = asRecord(value, what);
  return {
    id: str(r, 'id', what),
    publicId: str(r, 'publicId', what),
    hospitalId: str(r, 'hospitalId', what),
    name: str(r, 'name', what),
    status: str(r, 'status', what),
    createdAt: str(r, 'createdAt', what),
    updatedAt: str(r, 'updatedAt', what),
  };
}

export function parseLocation(value: unknown): HospitalLocation {
  const what = 'location';
  const r = asRecord(value, what);
  return {
    id: str(r, 'id', what),
    hospitalId: str(r, 'hospitalId', what),
    name: str(r, 'name', what),
    addressLine1: str(r, 'addressLine1', what),
    addressLine2: strOrNull(r, 'addressLine2', what),
    city: str(r, 'city', what),
    region: strOrNull(r, 'region', what),
    postalCode: strOrNull(r, 'postalCode', what),
    countryCode: str(r, 'countryCode', what),
    latitude: numOrNull(r, 'latitude', what),
    longitude: numOrNull(r, 'longitude', what),
    status: str(r, 'status', what),
    timezone: strOrNull(r, 'timezone', what),
    createdAt: str(r, 'createdAt', what),
    updatedAt: str(r, 'updatedAt', what),
  };
}

export function parseDepartment(value: unknown): Department {
  const what = 'department';
  const r = asRecord(value, what);
  return {
    id: str(r, 'id', what),
    hospitalId: str(r, 'hospitalId', what),
    name: str(r, 'name', what),
    // The service serializes the column as-is; an absent description is ''.
    description: strOrNull(r, 'description', what) ?? '',
    status: str(r, 'status', what),
    catalogueDepartmentId: strOrNull(r, 'catalogueDepartmentId', what),
    createdAt: str(r, 'createdAt', what),
    updatedAt: str(r, 'updatedAt', what),
  };
}

function base(hospitalId: string): string {
  return `/hospitals/${encodeURIComponent(hospitalId)}`;
}

function listParams(query: ListQuery): Record<string, unknown> {
  const q = query.q?.trim();
  return {
    page: query.page,
    pageSize: query.pageSize,
    ...(q === undefined || q === '' ? {} : { q }),
    ...(query.status === undefined ? {} : { status: query.status }),
  };
}

interface EntityApi<T, Input> {
  list(hospitalId: string, query: ListQuery, signal?: AbortSignal): Promise<Page<T>>;
  get(hospitalId: string, id: string, signal?: AbortSignal): Promise<T>;
  create(hospitalId: string, input: Input): Promise<T>;
  update(hospitalId: string, id: string, input: Partial<Input>): Promise<T>;
  setStatus(hospitalId: string, id: string, status: ActiveStatus): Promise<T>;
}

function entityApi<T, Input>(kind: EntityKind, parse: (value: unknown) => T): EntityApi<T, Input> {
  const path = (hospitalId: string) => `${base(hospitalId)}/${kind}`;
  const one = (hospitalId: string, id: string) => `${path(hospitalId)}/${encodeURIComponent(id)}`;
  const opts = (signal?: AbortSignal) => (signal === undefined ? {} : { signal });

  return {
    async list(hospitalId, query, signal) {
      const body = await apiClient.get<unknown>(path(hospitalId), listParams(query), opts(signal));
      const page = readPage(body, kind);
      return { ...page, items: page.items.map(parse) };
    },
    async get(hospitalId, id, signal) {
      const body = await apiClient.get<unknown>(one(hospitalId, id), undefined, opts(signal));
      return parse(readData(body, kind));
    },
    async create(hospitalId, input) {
      const body = await apiClient.post<unknown>(path(hospitalId), input);
      return parse(readData(body, kind));
    },
    async update(hospitalId, id, input) {
      const body = await apiClient.patch<unknown>(one(hospitalId, id), input);
      return parse(readData(body, kind));
    },
    // Nothing is deleted on this API: a row is deactivated by its status.
    async setStatus(hospitalId, id, status) {
      const body = await apiClient.patch<unknown>(one(hospitalId, id), { status });
      return parse(readData(body, kind));
    },
  };
}

export const hospitalAdminService = {
  /** `GET /hospitals/:id` — read-only here: editing the profile is platform-tier. */
  async getHospital(hospitalId: string, signal?: AbortSignal): Promise<HospitalProfile> {
    const body = await apiClient.get<unknown>(
      base(hospitalId),
      undefined,
      signal === undefined ? {} : { signal },
    );
    return parseHospital(readData(body, 'hospital'));
  },
  clinics: entityApi<Clinic, ClinicInput>('clinics', parseClinic),
  locations: entityApi<HospitalLocation, LocationInput>('locations', parseLocation),
  departments: entityApi<Department, DepartmentInput>('departments', parseDepartment),
  /**
   * `GET /patient/departments`: the active catalogue, by name. Any signed-in
   * user may read it (#430); `GET /administration/departments` is platform-tier.
   */
  async catalogueDepartments(signal?: AbortSignal): Promise<readonly CatalogueDepartment[]> {
    const what = 'catalogue departments';
    const rows = readData(
      await apiClient.get<unknown>(
        '/patient/departments',
        undefined,
        signal === undefined ? {} : { signal },
      ),
      what,
    );
    if (!Array.isArray(rows)) throw malformedResponse(what);
    return (rows as readonly unknown[]).map((row) => {
      const r = asRecord(row, what);
      return { id: str(r, 'id', what), name: str(r, 'name', what) };
    });
  },
};

export type HospitalAdminService = typeof hospitalAdminService;
