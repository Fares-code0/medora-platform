import { apiClient } from '@/api/client';
import {
  asRecord,
  fetchAllPages,
  notConnected,
  readBoolean,
  readData,
  readOptionalString,
  readPage,
  readString,
} from '@/api/http';
import { selectService } from '@/api/seam';
import { formatLocale, isUsableTimeZone, translate, type MessageKey } from '@/i18n';
import { isApiError } from '@/types/api';

import { adminRefusal } from '../refusal';

/**
 * Platform hospital governance over HTTP (#121).
 *
 * | Port method    | Endpoint                                             | Capability · tier                     |
 * | -------------- | ---------------------------------------------------- | ------------------------------------- |
 * | `list`         | `GET /hospitals`                                     | `settings.manageSystem` · hospital    |
 * | `get`          | `GET /hospitals/:hospitalId`                         | `settings.manageSystem` · hospital    |
 * | `create`       | `POST /hospitals`                                    | `settings.manageSystem` · platform    |
 * | `update`       | `PATCH /hospitals/:hospitalId`                       | `settings.manageSystem` · platform    |
 * | `changeStatus` | `POST /hospitals/:hospitalId/status`                 | `settings.manageSystem` · platform    |
 * | `listAdmins`   | `GET /hospitals/:hospitalId/admins`                  | `roles.manage` · platform             |
 * | `assignAdmin`  | `POST /hospitals/:hospitalId/admins`                 | `roles.manage` · platform             |
 * | `revokeAdmin`  | `POST /hospitals/:hospitalId/admins/:userId/revoke`  | `roles.manage` · platform             |
 * | `adminAccounts`| `GET /admin/users?role=admin&active=true`            | `roles.manage`                        |
 *
 * Sources: `backend/src/modules/hospitals/controllers/hospital-admin.controller.ts`,
 * `hospital-staffing.controller.ts`, `dto/hospital-admin.schema.ts`,
 * `dto/hospital-staffing.schema.ts`, and `users/controllers/platform-user.controller.ts`.
 *
 * This screen is on the platform tier only. The server is the boundary: a
 * Hospital Admin is refused the platform-tier routes (403) whatever this
 * client shows. Nothing is deleted — a hospital is deactivated by its status,
 * an administrator's scope is revoked, and every such change states a reason
 * (12–500 characters, trimmed). No change is shown before the server confirms.
 *
 * Organisation configuration and an administrator roster only — names,
 * contact lines, status, dates — no patient data (the controllers' `@NotPhi`).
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

/* ── Writes: hospital profile and status ───────────────────────── */

/** Field limits of `createHospitalSchema`. */
export const HOSPITAL_LIMITS = {
  nameMin: 2,
  name: 160,
  legalName: 200,
  timezone: 64,
  phone: 30,
  email: 254,
} as const;

/** `reason` on every status change, assignment and revocation: trimmed, 12–500. */
export const REASON_MIN = 12;
export const REASON_MAX = 500;

/**
 * Whether a failed write may still have been applied, so the dialog must not
 * say "nothing was changed". The outcome is known only for an answer the
 * Medora API itself gave:
 * - a refusal (4xx kinds: validation, auth, forbidden, not found, conflict,
 *   rate limited), which the API answers before it writes;
 * - a `server` error carrying the API's own correlation ref. Every 5xx the
 *   API sends carries one (`all-exceptions.filter.ts`), so a bare
 *   `HTTP-<status>` ref means the answer came from a proxy or the platform,
 *   possibly after the API committed.
 * Everything else is unknown: a lost connection (`network`), a 2xx whose body
 * could not be read (`malformed_response`: the server did commit), a bare
 * gateway status, and any non-API failure (a body read that broke mid-way).
 * Retrying any of these blind can repeat the change (a second hospital:
 * names are not unique), so they are worded as unknown and re-read.
 */
export function writeOutcomeUnknown(error: unknown): boolean {
  if (!isApiError(error)) return true;
  switch (error.kind) {
    case 'validation':
    case 'auth':
    case 'forbidden':
    case 'not_found':
    case 'conflict':
    case 'rate_limited':
      return false;
    case 'server':
      return error.code === 'malformed_response' || error.ref.startsWith('HTTP-');
    case 'network':
      return true;
  }
}

/** The title over a failed write. */
export function failureTitle(error: unknown): MessageKey {
  return writeOutcomeUnknown(error) ? 'admin.hospitals.outcomeUnknown' : 'admin.hospitals.notSaved';
}

/**
 * The body under a failed write: the refusal in words for a real refusal,
 * and for an unknown outcome what is known — never "nothing was changed".
 */
export function failureMessage(error: unknown): string {
  if (!writeOutcomeUnknown(error)) return adminRefusal(error);
  return translate(
    formatLocale(),
    isApiError(error) && error.kind === 'network'
      ? 'admin.hospitals.outcomeUnknownNetwork'
      : 'admin.hospitals.outcomeUnknownBody',
  );
}

export function reasonError(reason: string): MessageKey | undefined {
  const length = reason.trim().length;
  if (length === 0) return 'admin.hospitals.reason.required';
  if (length < REASON_MIN) return 'admin.hospitals.reason.tooShort';
  if (length > REASON_MAX) return 'admin.hospitals.reason.tooLong';
  return undefined;
}

/** The editable profile, as the form holds it: every field a string. */
export interface HospitalForm {
  readonly name: string;
  readonly legalName: string;
  readonly timezone: string;
  readonly phone: string;
  readonly email: string;
}

export type HospitalField = keyof HospitalForm;
export const HOSPITAL_FIELDS: readonly HospitalField[] = [
  'name',
  'legalName',
  'timezone',
  'phone',
  'email',
];

export const EMPTY_HOSPITAL_FORM: HospitalForm = {
  name: '',
  legalName: '',
  timezone: '',
  phone: '',
  email: '',
};

export function hospitalToForm(hospital: Hospital): HospitalForm {
  return {
    name: hospital.name,
    legalName: hospital.legalName ?? '',
    timezone: hospital.timezone,
    phone: hospital.phone ?? '',
    email: hospital.email ?? '',
  };
}

/** The request body `POST /hospitals` and `PATCH /hospitals/:id` accept. */
export interface HospitalChanges {
  readonly name?: string;
  readonly legalName?: string | null;
  readonly timezone?: string;
  readonly phone?: string | null;
  readonly email?: string | null;
}

/** A deliberately loose shape check; the server's `email()` is the authority. */
const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * The checks the API will make, made first so the common mistakes are named
 * on the field. The server re-validates everything and its 422 still wins.
 * `timezoneRequired`: an existing hospital always has a zone, and the API
 * cannot clear it, so an edit may not blank it; a new one may leave it to
 * the server's default.
 */
export function validateHospitalForm(
  form: HospitalForm,
  { timezoneRequired }: { timezoneRequired: boolean },
): Partial<Record<HospitalField, MessageKey>> {
  const errors: Partial<Record<HospitalField, MessageKey>> = {};
  const name = form.name.trim();
  if (name.length < HOSPITAL_LIMITS.nameMin) errors.name = 'admin.hospitals.form.error.nameShort';
  else if (name.length > HOSPITAL_LIMITS.name) errors.name = 'admin.hospitals.form.error.tooLong';
  if (form.legalName.trim().length > HOSPITAL_LIMITS.legalName) {
    errors.legalName = 'admin.hospitals.form.error.tooLong';
  }
  const timezone = form.timezone.trim();
  if (timezone.length === 0) {
    if (timezoneRequired) errors.timezone = 'admin.hospitals.form.error.timezoneRequired';
  } else if (timezone.length > HOSPITAL_LIMITS.timezone || !isUsableTimeZone(timezone)) {
    errors.timezone = 'admin.hospitals.form.error.timezone';
  }
  if (form.phone.trim().length > HOSPITAL_LIMITS.phone) {
    errors.phone = 'admin.hospitals.form.error.tooLong';
  }
  const email = form.email.trim();
  if (email.length > HOSPITAL_LIMITS.email) errors.email = 'admin.hospitals.form.error.tooLong';
  else if (email.length > 0 && !EMAIL_SHAPE.test(email)) {
    errors.email = 'admin.hospitals.form.error.email';
  }
  return errors;
}

/** A blank optional field is left out of a create: the server stores no value. */
export function hospitalCreateBody(form: HospitalForm): HospitalChanges {
  const text = (value: string) => value.trim();
  return {
    name: text(form.name),
    ...(text(form.legalName) ? { legalName: text(form.legalName) } : {}),
    ...(text(form.timezone) ? { timezone: text(form.timezone) } : {}),
    ...(text(form.phone) ? { phone: text(form.phone) } : {}),
    ...(text(form.email) ? { email: text(form.email).toLowerCase() } : {}),
  };
}

/**
 * Only what changed, so an edit cannot overwrite a field someone else just
 * set. A cleared optional field is sent as `null` — the API refuses `""`
 * (`optionalText` has a minimum of 1). An empty object means "nothing to
 * save": the API refuses `{}` with a 422, so the caller must not send it.
 */
export function hospitalUpdateBody(original: Hospital, form: HospitalForm): HospitalChanges {
  const changes: { -readonly [K in keyof HospitalChanges]: HospitalChanges[K] } = {};
  const name = form.name.trim();
  if (name !== original.name) changes.name = name;
  const timezone = form.timezone.trim();
  if (timezone.length > 0 && timezone !== original.timezone) changes.timezone = timezone;
  const optional = (value: string, current: string | null): string | null | undefined => {
    const next = value.trim();
    if (next.length === 0) return current === null ? undefined : null;
    return next === current ? undefined : next;
  };
  const legalName = optional(form.legalName, original.legalName);
  if (legalName !== undefined) changes.legalName = legalName;
  const phone = optional(form.phone, original.phone);
  if (phone !== undefined) changes.phone = phone;
  const email = optional(form.email.toLowerCase(), original.email);
  if (email !== undefined) changes.email = email;
  return changes;
}

/* ── Hospital administrators (#200 roster, assign, revoke) ─────── */

export const ADMIN_ROSTER_STATUSES = ['active', 'revoked', 'all'] as const;
export type AdminRosterStatus = (typeof ADMIN_ROSTER_STATUSES)[number];

export interface HospitalAdmin {
  /** The `usr_…` handle the revoke route takes. */
  readonly userId: string;
  readonly displayName: string;
  readonly startedAt: string;
  readonly revokedAt: string | null;
  readonly active: boolean;
}

export interface HospitalAdminPage {
  readonly items: readonly HospitalAdmin[];
  readonly page: number;
  readonly pageSize: number;
  readonly totalItems: number;
  readonly totalPages: number;
}

export function toHospitalAdmin(value: unknown): HospitalAdmin {
  const what = 'hospital admin';
  const record = asRecord(value, what);
  return {
    userId: readString(record, 'userId', what),
    displayName: readString(record, 'displayName', what),
    startedAt: readString(record, 'startedAt', what),
    revokedAt: readOptionalString(record, 'revokedAt', what),
    active: readBoolean(record, 'active', what),
  };
}

/** An administrator account that could be given a hospital's scope. */
export interface AdminAccount {
  /** The `usr_…` handle — the `userId` the assign route takes. */
  readonly id: string;
  readonly name: string;
  readonly email: string;
}

export function toAdminAccount(value: unknown): AdminAccount {
  const what = 'platform user';
  const record = asRecord(value, what);
  return {
    id: readString(record, 'id', what),
    name: readString(record, 'name', what),
    email: readString(record, 'email', what),
  };
}

/** How many candidate accounts one search shows; narrow by typing. */
export const ADMIN_ACCOUNTS_PAGE_SIZE = 20;

export interface HospitalsService {
  /** False in the demo build: no control that writes is offered there. */
  readonly writable: boolean;
  list(query: HospitalListQuery): Promise<HospitalPage>;
  get(hospitalId: string): Promise<Hospital>;
  create(body: HospitalChanges): Promise<Hospital>;
  update(hospitalId: string, changes: HospitalChanges): Promise<Hospital>;
  changeStatus(hospitalId: string, status: HospitalStatus, reason: string): Promise<Hospital>;
  listAdmins(
    hospitalId: string,
    query: { page: number; status: AdminRosterStatus },
  ): Promise<HospitalAdminPage>;
  assignAdmin(hospitalId: string, userId: string, reason: string): Promise<void>;
  revokeAdmin(hospitalId: string, userId: string, reason: string): Promise<void>;
  adminAccounts(search: string): Promise<readonly AdminAccount[]>;
}

const hospitalPath = (hospitalId: string) => `/hospitals/${encodeURIComponent(hospitalId)}`;

export const httpHospitalsService: HospitalsService = {
  writable: true,
  list: async (query) => {
    const page = readPage(
      await apiClient.get('/hospitals', hospitalListParams(query)),
      'hospitals',
    );
    return { ...page, items: page.items.map(toHospital) };
  },
  get: async (hospitalId) =>
    toHospital(readData(await apiClient.get(hospitalPath(hospitalId)), 'hospital')),
  create: async (body) => toHospital(readData(await apiClient.post('/hospitals', body), 'hospital')),
  update: async (hospitalId, changes) =>
    toHospital(readData(await apiClient.patch(hospitalPath(hospitalId), changes), 'hospital')),
  changeStatus: async (hospitalId, status, reason) =>
    toHospital(
      readData(
        await apiClient.post(`${hospitalPath(hospitalId)}/status`, {
          status,
          reason: reason.trim(),
        }),
        'hospital',
      ),
    ),
  listAdmins: async (hospitalId, query) => {
    const page = readPage(
      await apiClient.get(`${hospitalPath(hospitalId)}/admins`, {
        page: query.page,
        pageSize: HOSPITALS_PAGE_SIZE,
        status: query.status,
      }),
      'hospital admins',
    );
    return { ...page, items: page.items.map(toHospitalAdmin) };
  },
  assignAdmin: async (hospitalId, userId, reason) => {
    await apiClient.post(`${hospitalPath(hospitalId)}/admins`, { userId, reason: reason.trim() });
  },
  revokeAdmin: async (hospitalId, userId, reason) => {
    await apiClient.post(
      `${hospitalPath(hospitalId)}/admins/${encodeURIComponent(userId)}/revoke`,
      { reason: reason.trim() },
    );
  },
  adminAccounts: async (search) => {
    const q = search.trim().slice(0, HOSPITAL_SEARCH_MAX);
    const page = readPage(
      await apiClient.get('/admin/users', {
        role: 'admin',
        active: 'true',
        page: 1,
        pageSize: ADMIN_ACCOUNTS_PAGE_SIZE,
        ...(q.length > 0 ? { q } : {}),
      }),
      'platform users',
    );
    return page.items.map(toAdminAccount);
  },
};

/**
 * The demo build has no hospital registry, and inventing one would put
 * fictional organisations next to a real screen: it says "Not connected yet"
 * instead (FE-10 §18), as the background-jobs section does.
 */
const notConnectedHospitals = () => Promise.reject(notConnected('hospitals'));

export const demoHospitalsService: HospitalsService = {
  writable: false,
  list: notConnectedHospitals,
  get: notConnectedHospitals,
  create: notConnectedHospitals,
  update: notConnectedHospitals,
  changeStatus: notConnectedHospitals,
  listAdmins: notConnectedHospitals,
  assignAdmin: notConnectedHospitals,
  revokeAdmin: notConnectedHospitals,
  adminAccounts: notConnectedHospitals,
};

/** A hospital as a filter offers it: id and name only. */
export interface HospitalOption {
  readonly id: string;
  readonly name: string;
}

/**
 * Every hospital, for a platform-tier filter (`GET /hospitals`, all pages,
 * `settings.manageSystem`). Live only: the screens that use it are mounted in
 * the live build.
 */
export async function listHospitalOptions(): Promise<readonly HospitalOption[]> {
  const items = await fetchAllPages(
    (page, pageSize) => apiClient.get('/hospitals', { page, pageSize }),
    'hospitals',
  );
  return items.map((item) => {
    const hospital = toHospital(item);
    return { id: hospital.id, name: hospital.name };
  });
}

export const hospitalsKeys = {
  root: ['admin', 'hospitals'] as const,
  list: (query: HospitalListQuery) =>
    ['admin', 'hospitals', 'list', query.page, query.q ?? '', query.status ?? 'all'] as const,
  detail: (hospitalId: string) => ['admin', 'hospitals', 'detail', hospitalId] as const,
  admins: (hospitalId: string) => ['admin', 'hospitals', 'admins', hospitalId] as const,
  adminRoster: (hospitalId: string, status: AdminRosterStatus, page: number) =>
    ['admin', 'hospitals', 'admins', hospitalId, status, page] as const,
  adminAccounts: (search: string) => ['admin', 'hospitals', 'admin-accounts', search] as const,
  options: ['admin', 'hospitals', 'options'] as const,
};

export const hospitalsService: HospitalsService = selectService({
  mock: demoHospitalsService,
  http: httpHospitalsService,
});
