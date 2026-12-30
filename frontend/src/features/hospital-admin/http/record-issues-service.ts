import { apiClient } from '@/api/client';
import {
  asRecord,
  malformedResponse,
  readArray,
  readData,
  readDay,
  readEnum,
  readOptionalString,
  readPage,
  readString,
} from '@/api/http';
import type { Paginated } from '@/types/api';

import {
  RECORD_ISSUE_PAGE_SIZE,
  RECORD_ISSUE_STATUSES,
  type RecordIssue,
  type RecordIssueMove,
  type RecordIssueQuery,
  type RecordIssueStatus,
} from '../model/record-issues';

/**
 * The record issues doctors report, for the Hospital Admin workspace.
 *
 * | Method | Endpoint                               |
 * | ------ | -------------------------------------- |
 * | `list` | `GET /admin/record-issues`             |
 * | `move` | `PATCH /admin/record-issues/:issueId`  |
 *
 * `@Roles('admin')` + `@HospitalScope()`: the server takes the hospital from
 * the session, so none is sent. Live only, like the rest of this feature.
 */

const PATH = '/admin/record-issues';

function partyName(value: unknown, what: string): string | null {
  return value === null ? null : readString(asRecord(value, what), 'name', what);
}

export function parseRecordIssue(value: unknown): RecordIssue {
  const what = 'record issue';
  const dto = asRecord(value, what);
  const record = asRecord(dto.record, `${what}.record`);
  return {
    id: readString(dto, 'id', what),
    status: readEnum(dto, 'status', RECORD_ISSUE_STATUSES, what),
    description: readString(dto, 'description', what),
    record: {
      id: readString(record, 'id', `${what}.record`),
      visitDate: readDay(record, 'visitDate', `${what}.record`),
      department: readOptionalString(record, 'department', `${what}.record`),
    },
    patientId: readString(dto, 'patientId', what),
    reportedBy: partyName(dto.reportedBy, `${what}.reportedBy`),
    reportedAt: readString(dto, 'reportedAt', what),
    resolvedBy: partyName(dto.resolvedBy, `${what}.resolvedBy`),
    resolvedAt: readOptionalString(dto, 'resolvedAt', what),
    moves: readArray(dto, 'availableActions', what).flatMap((entry): RecordIssueMove[] => {
      const status = RECORD_ISSUE_STATUSES.find((known: RecordIssueStatus) => known === entry);
      if (status === undefined) throw malformedResponse(`${what}.availableActions`);
      return status === 'open' ? [] : [status];
    }),
  };
}

export const hospitalRecordIssuesService = {
  async list(query: RecordIssueQuery, signal?: AbortSignal): Promise<Paginated<RecordIssue>> {
    const body = await apiClient.get<unknown>(
      PATH,
      {
        page: query.page,
        pageSize: RECORD_ISSUE_PAGE_SIZE,
        ...(query.status === undefined ? {} : { status: query.status }),
      },
      signal === undefined ? {} : { signal },
    );
    const page = readPage(body, 'record issues');
    return { ...page, items: page.items.map(parseRecordIssue) };
  },
  async move(id: string, status: RecordIssueMove): Promise<RecordIssue> {
    const body = await apiClient.patch<unknown>(`${PATH}/${encodeURIComponent(id)}`, { status });
    return parseRecordIssue(readData(body, 'record issue'));
  },
};

export type HospitalRecordIssuesService = typeof hospitalRecordIssuesService;
