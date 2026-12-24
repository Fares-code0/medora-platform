import { apiClient } from '@/api/client';
import {
  asRecord,
  fetchAllPages,
  malformedResponse,
  notConnected,
  readBoolean,
  readData,
  readOptionalString,
  readPage,
  readString,
} from '@/api/http';
import { selectService } from '@/api/seam';
import type { MessageKey } from '@/i18n';
import type { Paginated } from '@/types/api';

/**
 * Insurance configuration on the platform tier (#129, ADR-062 D-261-04).
 *
 * | Port method      | Endpoint                                      | Capability · tier                  |
 * | ---------------- | --------------------------------------------- | ---------------------------------- |
 * | `listProviders`  | `GET /insurance-providers`                    | `settings.manageSystem` · hospital |
 * | `createProvider` | `POST /insurance-providers`                   | `settings.manageSystem` · platform |
 * | `updateProvider` | `PATCH /insurance-providers/:providerId`      | `settings.manageSystem` · platform |
 * | `providerNames`  | `GET /insurance-providers` (every page)       | as `listProviders`                 |
 * | `listCoverage`   | `GET /hospitals/:hospitalId/insurance-coverage` | `settings.manageSystem` · hospital |
 *
 * Sources: `backend/src/modules/hospitals/controllers/insurance-admin.controller.ts`,
 * `dto/insurance-admin.schema.ts`. An insurer is never deleted, only
 * deactivated. A hospital's coverage is read-only here: the server refuses a
 * Platform Admin's create or update of it (403, ADR-062 §8a).
 */

export interface InsuranceProvider {
  readonly id: string;
  readonly code: string | null;
  readonly name: string;
  readonly phone: string | null;
  readonly website: string | null;
  readonly active: boolean;
}

export interface HospitalCoverage {
  readonly id: string;
  readonly providerId: string;
  readonly planCode: string;
  readonly planName: string;
  readonly active: boolean;
  /** `YYYY-MM-DD` */
  readonly startsOn: string | null;
  /** `YYYY-MM-DD` */
  readonly endsOn: string | null;
}

export interface ProviderQuery {
  readonly page: number;
  readonly q?: string;
  readonly active?: boolean;
}

export const INSURANCE_PAGE_SIZE = 20;
/** The API's limit on `q`; it searches the name only. */
export const PROVIDER_SEARCH_MAX = 200;
export const PROVIDER_LIMITS = { nameMin: 2, name: 200, code: 30, phone: 30, website: 500 } as const;

export function toProvider(value: unknown): InsuranceProvider {
  const what = 'insurance provider';
  const record = asRecord(value, what);
  return {
    id: readString(record, 'id', what),
    code: readOptionalString(record, 'code', what),
    name: readString(record, 'name', what),
    phone: readOptionalString(record, 'phone', what),
    website: readOptionalString(record, 'website', what),
    active: readBoolean(record, 'active', what),
  };
}

export function toHospitalCoverage(value: unknown): HospitalCoverage {
  const what = 'insurance coverage';
  const record = asRecord(value, what);
  const day = (key: string): string | null => {
    const date = readOptionalString(record, key, what);
    if (date !== null && !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      throw malformedResponse(`${what}.${key}`);
    }
    return date;
  };
  return {
    id: readString(record, 'id', what),
    providerId: readString(record, 'providerId', what),
    planCode: readString(record, 'planCode', what),
    planName: readString(record, 'planName', what),
    active: readBoolean(record, 'active', what),
    startsOn: day('startsOn'),
    endsOn: day('endsOn'),
  };
}

/* ── Provider form ─────────────────────────────────────────────── */

export interface ProviderForm {
  readonly name: string;
  readonly code: string;
  readonly phone: string;
  readonly website: string;
}

export type ProviderField = keyof ProviderForm;
export const PROVIDER_FIELDS: readonly ProviderField[] = ['name', 'code', 'phone', 'website'];
export const EMPTY_PROVIDER_FORM: ProviderForm = { name: '', code: '', phone: '', website: '' };

export function providerToForm(provider: InsuranceProvider): ProviderForm {
  return {
    name: provider.name,
    code: provider.code ?? '',
    phone: provider.phone ?? '',
    website: provider.website ?? '',
  };
}

export interface ProviderChanges {
  readonly name?: string;
  readonly code?: string | null;
  readonly phone?: string | null;
  readonly website?: string | null;
  readonly active?: boolean;
}

function isUrl(value: string): boolean {
  try {
    return new URL(value).href !== '';
  } catch {
    return false;
  }
}

/** The API's own checks, made first; its 422 still wins. */
export function validateProviderForm(
  form: ProviderForm,
): Partial<Record<ProviderField, MessageKey>> {
  const errors: Partial<Record<ProviderField, MessageKey>> = {};
  if (form.name.trim().length < PROVIDER_LIMITS.nameMin) {
    errors.name = 'admin.insurance.form.error.nameShort';
  }
  for (const field of PROVIDER_FIELDS) {
    if (form[field].trim().length > PROVIDER_LIMITS[field]) {
      errors[field] = 'admin.insurance.form.error.tooLong';
    }
  }
  const website = form.website.trim();
  if (errors.website === undefined && website !== '' && !isUrl(website)) {
    errors.website = 'admin.insurance.form.error.website';
  }
  return errors;
}

/** A blank optional field is left out: the server stores no value. */
export function providerCreateBody(form: ProviderForm): ProviderChanges {
  const code = form.code.trim();
  const phone = form.phone.trim();
  const website = form.website.trim();
  return {
    name: form.name.trim(),
    ...(code === '' ? {} : { code }),
    ...(phone === '' ? {} : { phone }),
    ...(website === '' ? {} : { website }),
  };
}

/** Only what changed; a cleared optional field is `null`. The API refuses `{}`. */
export function providerUpdateBody(
  original: InsuranceProvider,
  form: ProviderForm,
): ProviderChanges {
  const changes: { -readonly [K in keyof ProviderChanges]: ProviderChanges[K] } = {};
  const name = form.name.trim();
  if (name !== original.name) changes.name = name;
  for (const field of ['code', 'phone', 'website'] as const) {
    const text = form[field].trim();
    const next = text === '' ? null : text;
    if (next !== original[field]) changes[field] = next;
  }
  return changes;
}

/* ── Port ──────────────────────────────────────────────────────── */

export interface InsuranceService {
  /** False in the demo build: no control that writes is offered there. */
  readonly writable: boolean;
  listProviders(query: ProviderQuery): Promise<Paginated<InsuranceProvider>>;
  createProvider(body: ProviderChanges): Promise<InsuranceProvider>;
  updateProvider(providerId: string, changes: ProviderChanges): Promise<InsuranceProvider>;
  /** Insurer names by id, active or not: coverage rows carry the id only. */
  providerNames(): Promise<ReadonlyMap<string, string>>;
  listCoverage(hospitalId: string, page: number): Promise<Paginated<HospitalCoverage>>;
}

export const httpInsuranceService: InsuranceService = {
  writable: true,
  listProviders: async (query) => {
    const q = (query.q ?? '').trim().slice(0, PROVIDER_SEARCH_MAX);
    const page = readPage(
      await apiClient.get('/insurance-providers', {
        page: query.page,
        pageSize: INSURANCE_PAGE_SIZE,
        ...(q === '' ? {} : { q }),
        ...(query.active === undefined ? {} : { active: String(query.active) }),
      }),
      'insurance providers',
    );
    return { ...page, items: page.items.map(toProvider) };
  },
  createProvider: async (body) =>
    toProvider(
      readData(await apiClient.post('/insurance-providers', body), 'insurance provider'),
    ),
  updateProvider: async (providerId, changes) =>
    toProvider(
      readData(
        await apiClient.patch(`/insurance-providers/${encodeURIComponent(providerId)}`, changes),
        'insurance provider',
      ),
    ),
  providerNames: async () => {
    const items = await fetchAllPages(
      (page, pageSize) => apiClient.get('/insurance-providers', { page, pageSize }),
      'insurance providers',
    );
    return new Map(
      items.map((item) => {
        const provider = toProvider(item);
        return [provider.id, provider.name];
      }),
    );
  },
  listCoverage: async (hospitalId, pageNumber) => {
    const page = readPage(
      await apiClient.get(`/hospitals/${encodeURIComponent(hospitalId)}/insurance-coverage`, {
        page: pageNumber,
        pageSize: INSURANCE_PAGE_SIZE,
      }),
      'insurance coverage',
    );
    return { ...page, items: page.items.map(toHospitalCoverage) };
  },
};

/** The demo build has no insurer list, and none is invented (FE-10 §18). */
const notConnectedInsurance = () => Promise.reject(notConnected('insurance'));

export const demoInsuranceService: InsuranceService = {
  writable: false,
  listProviders: notConnectedInsurance,
  createProvider: notConnectedInsurance,
  updateProvider: notConnectedInsurance,
  providerNames: notConnectedInsurance,
  listCoverage: notConnectedInsurance,
};

export const insuranceKeys = {
  root: ['admin', 'insurance'] as const,
  providers: (query: ProviderQuery) =>
    ['admin', 'insurance', 'providers', query.page, query.q ?? '', query.active ?? 'all'] as const,
  names: ['admin', 'insurance', 'names'] as const,
  coverage: (hospitalId: string, page: number) =>
    ['admin', 'insurance', 'coverage', hospitalId, page] as const,
};

export const insuranceService: InsuranceService = selectService({
  mock: demoInsuranceService,
  http: httpInsuranceService,
});
