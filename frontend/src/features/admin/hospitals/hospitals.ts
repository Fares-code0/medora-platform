import { apiClient } from '@/api/client';
import {
  asRecord,
  notConnected,
  readData,
  readOptionalString,
  readPage,
  readString,
} from '@/api/http';
import { selectService } from '@/api/seam';

/**
 * The hospital inventory over HTTP (#121), read-only: `GET /hospitals` and
 * `GET /hospitals/:hospitalId`
 * (`backend/src/modules/hospitals/controllers/hospital-admin.controller.ts`).
 *
 * Both are `settings.manageSystem` and `@HospitalScope()`: a Platform Admin
 * reads every hospital, a Hospital Admin only its own. This screen is on the
 * platform tier. Creation, edits and status changes exist on the API
 * (`@PlatformScope()`) but are not offered here: this slice reads.
 *
 * Organisation configuration only — names, contact lines and status, no
 * patient data (the controller's `@NotPhi`).
 */

/** The statuses the API declares (`HOSPITAL_STATUSES`). */
export const HOSPITAL_STATUSES = ['ACTIVE', 'SUSPENDED', 'INACTIVE'] as const;
export type HospitalStatus = (typeof HOSPITAL_STATUSES)[number];

export interface Hospital {
  readonly id: string;
  readonly publicId: string;
  readonly name: string;
  readonly legalName: string | null;
  /**
   * `null` when the server sent a status this client does not know. The
   * API types the field as a string, so a new status is shown as unknown
   * rather than failing the whole list.
   */
  readonly status: HospitalStatus | null;
  readonly timezone: string;
  readonly phone: string | null;
  readonly email: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface HospitalPage {
  readonly items: readonly Hospital[];
  readonly page: number;
  readonly pageSize: number;
  readonly totalItems: number;
  readonly totalPages: number;
}

export interface HospitalListQuery {
  readonly page: number;
  /** Trimmed by the caller; sent only when 1–120 characters (the API's rule). */
  readonly q?: string;
  readonly status?: HospitalStatus;
}

/** Rows a page asks for: the API's default page size. */
export const HOSPITALS_PAGE_SIZE = 20;
/** The API's limit on `q` (`listHospitalsQuerySchema`). */
export const HOSPITAL_SEARCH_MAX = 120;

function isHospitalStatus(value: string): value is HospitalStatus {
  return (HOSPITAL_STATUSES as readonly string[]).includes(value);
}

export function toHospital(value: unknown): Hospital {
  const what = 'hospital';
  const record = asRecord(value, what);
  const status = readString(record, 'status', what);
  return {
    id: readString(record, 'id', what),
    publicId: readString(record, 'publicId', what),
    name: readString(record, 'name', what),
    legalName: readOptionalString(record, 'legalName', what),
    status: isHospitalStatus(status) ? status : null,
    timezone: readString(record, 'timezone', what),
    phone: readOptionalString(record, 'phone', what),
    email: readOptionalString(record, 'email', what),
    createdAt: readString(record, 'createdAt', what),
    updatedAt: readString(record, 'updatedAt', what),
  };
}

/** The query string the API accepts: blank search and "all" are left out. */
export function hospitalListParams(query: HospitalListQuery): Record<string, unknown> {
  const q = query.q?.trim() ?? '';
  return {
    page: query.page,
    pageSize: HOSPITALS_PAGE_SIZE,
    ...(q.length > 0 ? { q: q.slice(0, HOSPITAL_SEARCH_MAX) } : {}),
    ...(query.status === undefined ? {} : { status: query.status }),
  };
}

export interface HospitalsService {
  list(query: HospitalListQuery): Promise<HospitalPage>;
  get(hospitalId: string): Promise<Hospital>;
}

export const httpHospitalsService: HospitalsService = {
  list: async (query) => {
    const page = readPage(
      await apiClient.get('/hospitals', hospitalListParams(query)),
      'hospitals',
    );
    return { ...page, items: page.items.map(toHospital) };
  },
  get: async (hospitalId) =>
    toHospital(
      readData(await apiClient.get(`/hospitals/${encodeURIComponent(hospitalId)}`), 'hospital'),
    ),
};

/**
 * The demo build has no hospital registry, and inventing one would put
 * fictional organisations next to a real screen: it says "Not connected yet"
 * instead (FE-10 §18), as the background-jobs section does.
 */
export const demoHospitalsService: HospitalsService = {
  list: () => Promise.reject(notConnected('hospitals')),
  get: () => Promise.reject(notConnected('hospitals')),
};

export const hospitalsKeys = {
  root: ['admin', 'hospitals'] as const,
  list: (query: HospitalListQuery) =>
    ['admin', 'hospitals', 'list', query.page, query.q ?? '', query.status ?? 'all'] as const,
  detail: (hospitalId: string) => ['admin', 'hospitals', 'detail', hospitalId] as const,
};

export const hospitalsService: HospitalsService = selectService({
  mock: demoHospitalsService,
  http: httpHospitalsService,
});
