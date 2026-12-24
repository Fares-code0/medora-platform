import { apiClient } from '@/api/client';
import {
  asRecord,
  fetchAllPages,
  malformedResponse,
  readBoolean,
  readData,
  readOptionalString,
  readPage,
  readString,
} from '@/api/http';
import type { Paginated } from '@/types/api';

import {
  COVERAGE_PAGE_SIZE,
  type Coverage,
  type CoverageChanges,
  type CoverageInput,
  type CoverageQuery,
  type InsurerOption,
} from '../model/insurance';

/**
 * Insurance configuration for the Hospital Admin workspace (#120, OD-14).
 *
 * | Method     | Endpoint                                                    |
 * | ---------- | ----------------------------------------------------------- |
 * | `insurers` | `GET /insurance-providers` (every page)                     |
 * | `list`     | `GET /hospitals/:hospitalId/insurance-coverage`             |
 * | `add`      | `POST /hospitals/:hospitalId/insurance-coverage`            |
 * | `update`   | `PATCH /hospitals/:hospitalId/insurance-coverage/:id`       |
 * | `remove`   | `DELETE /hospitals/:hospitalId/insurance-coverage/:id` (204)|
 *
 * All `settings.manageSystem`. The hospital id is the session's. Live only,
 * like the rest of this feature.
 */

function calendarDate(record: Record<string, unknown>, key: string, what: string): string | null {
  const value = readOptionalString(record, key, what);
  if (value !== null && !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw malformedResponse(`${what}.${key}`);
  }
  return value;
}

export function parseCoverage(value: unknown): Coverage {
  const what = 'insurance coverage';
  const record = asRecord(value, what);
  return {
    id: readString(record, 'id', what),
    hospitalId: readString(record, 'hospitalId', what),
    providerId: readString(record, 'providerId', what),
    planCode: readString(record, 'planCode', what),
    planName: readString(record, 'planName', what),
    active: readBoolean(record, 'active', what),
    startsOn: calendarDate(record, 'startsOn', what),
    endsOn: calendarDate(record, 'endsOn', what),
    createdAt: readString(record, 'createdAt', what),
  };
}

function parseInsurer(value: unknown): InsurerOption {
  const what = 'insurance provider';
  const record = asRecord(value, what);
  return {
    id: readString(record, 'id', what),
    name: readString(record, 'name', what),
    active: readBoolean(record, 'active', what),
  };
}

const path = (hospitalId: string) =>
  `/hospitals/${encodeURIComponent(hospitalId)}/insurance-coverage`;
const one = (hospitalId: string, id: string) => `${path(hospitalId)}/${encodeURIComponent(id)}`;
const opts = (signal?: AbortSignal) => (signal === undefined ? {} : { signal });

export const hospitalInsuranceService = {
  async insurers(signal?: AbortSignal): Promise<readonly InsurerOption[]> {
    const items = await fetchAllPages(
      (page, pageSize) =>
        apiClient.get<unknown>('/insurance-providers', { page, pageSize }, opts(signal)),
      'insurance providers',
    );
    return items.map(parseInsurer);
  },
  async list(
    hospitalId: string,
    query: CoverageQuery,
    signal?: AbortSignal,
  ): Promise<Paginated<Coverage>> {
    const body = await apiClient.get<unknown>(
      path(hospitalId),
      {
        page: query.page,
        pageSize: COVERAGE_PAGE_SIZE,
        ...(query.active === undefined ? {} : { active: String(query.active) }),
        ...(query.providerId === undefined ? {} : { providerId: query.providerId }),
      },
      opts(signal),
    );
    const page = readPage(body, 'insurance coverage');
    return { ...page, items: page.items.map(parseCoverage) };
  },
  async add(hospitalId: string, input: CoverageInput): Promise<Coverage> {
    const body = await apiClient.post<unknown>(path(hospitalId), input);
    return parseCoverage(readData(body, 'insurance coverage'));
  },
  async update(hospitalId: string, id: string, changes: CoverageChanges): Promise<Coverage> {
    const body = await apiClient.patch<unknown>(one(hospitalId, id), changes);
    return parseCoverage(readData(body, 'insurance coverage'));
  },
  async remove(hospitalId: string, id: string): Promise<void> {
    await apiClient.delete<unknown>(one(hospitalId, id));
  },
};

export type HospitalInsuranceService = typeof hospitalInsuranceService;
