import { apiClient } from '@/api/client';
import {
  asRecord,
  fetchAllPages,
  malformedResponse,
  readBoolean,
  readData,
  readNumber,
  readOptionalString,
  readPage,
  readString,
} from '@/api/http';
import type { Paginated } from '@/types/api';

import {
  ROSTER_PAGE_SIZE,
  type EndAccessInput,
  type Employment,
  type RosterEntry,
  type RosterKind,
  type RosterQuery,
  type StaffingResult,
  type StartAffiliationInput,
  type StartEmploymentInput,
} from '../model/staffing';

/**
 * The hospital-tier staffing routes, for the Hospital Admin workspace (#120
 * Part B). Live only, for the reason `hospital-admin-service.ts` gives.
 *
 * Every write takes the hospital in its path, and that id is always the
 * session's `adminScope` hospital, passed in by the caller — never a URL
 * segment or a form field. The server re-checks it (`requireHospital`): a
 * Hospital Admin naming another hospital is refused, and another hospital's
 * employment or affiliation answers 404.
 *
 * `GET /doctors/{doctorId}/employments` has no hospital in its path: the
 * server confines it to the caller's hospital (`hospitalFilterFor`), and
 * answers 404 for a doctor that hospital never employed.
 *
 * Deliberately absent: `POST /doctors/{id}/transfer`, `POST /hospitals/{id}/admins`,
 * `POST /hospitals/{id}/admins/{userId}/revoke` and the `platform/admins`
 * routes. All are `@PlatformScope()` — a Hospital Admin is refused them.
 */

const opts = (signal?: AbortSignal) => (signal === undefined ? {} : { signal });

function hospitalPath(hospitalId: string): string {
  return `/hospitals/${encodeURIComponent(hospitalId)}`;
}

export function parseEmployment(value: unknown): Employment {
  const what = 'employment';
  const r = asRecord(value, what);
  const hospital = asRecord(r['hospital'], `${what}.hospital`);
  return {
    id: readString(r, 'id', what),
    doctorId: readString(r, 'doctorId', what),
    hospital: {
      id: readString(hospital, 'id', `${what}.hospital`),
      name: readString(hospital, 'name', `${what}.hospital`),
    },
    hospitalDepartmentId: readOptionalString(r, 'hospitalDepartmentId', what),
    startedAt: readString(r, 'startedAt', what),
    endedAt: readOptionalString(r, 'endedAt', what),
    active: readBoolean(r, 'active', what),
  };
}

/** One row of either roster; the subject id is `doctorId` or `staffId`. */
export function parseRosterEntry(value: unknown, kind: RosterKind): RosterEntry {
  const what = kind === 'employments' ? 'doctor employment' : 'staff affiliation';
  const r = asRecord(value, what);
  const department =
    r['department'] === null || r['department'] === undefined
      ? null
      : asRecord(r['department'], `${what}.department`);
  return {
    id: readString(r, 'id', what),
    subjectId: readString(r, kind === 'employments' ? 'doctorId' : 'staffId', what),
    displayName: readString(r, 'displayName', what),
    role: readString(r, 'role', what),
    department:
      department === null
        ? null
        : {
            id: readString(department, 'id', `${what}.department`),
            name: readString(department, 'name', `${what}.department`),
          },
    startedAt: readString(r, 'startedAt', what),
    endedAt: readOptionalString(r, 'endedAt', what),
    active: readBoolean(r, 'active', what),
  };
}

const ROSTER_PATH: Readonly<Record<RosterKind, string>> = {
  employments: 'doctor-employments',
  affiliations: 'staff-affiliations',
};

export function parseStaffingResult(value: unknown): StaffingResult {
  const what = 'staffing result';
  const r = asRecord(value, what);
  return {
    id: readString(r, 'id', what),
    hospitalId: readString(r, 'hospitalId', what),
    sessionsRevoked: readNumber(r, 'sessionsRevoked', what),
  };
}

/** A write answered for a hospital other than the one it was sent for is not trusted. */
function forHospital(result: StaffingResult, hospitalId: string): StaffingResult {
  if (result.hospitalId !== hospitalId) throw malformedResponse('staffing result.hospitalId');
  return result;
}

export const hospitalStaffingService = {
  /**
   * This hospital's doctor employments (`doctors.manage`) or staff
   * affiliations (`roles.manage`), newest first (#200). The hospital is the
   * session's; the server answers 403 for any other.
   */
  async listRoster(
    hospitalId: string,
    kind: RosterKind,
    query: RosterQuery,
    signal?: AbortSignal,
  ): Promise<Paginated<RosterEntry>> {
    const body = await apiClient.get<unknown>(
      `${hospitalPath(hospitalId)}/${ROSTER_PATH[kind]}`,
      {
        page: query.page,
        pageSize: ROSTER_PAGE_SIZE,
        status: query.status,
        ...(query.q === undefined ? {} : { q: query.q }),
      },
      opts(signal),
    );
    const page = readPage(body, ROSTER_PATH[kind]);
    return { ...page, items: page.items.map((item) => parseRosterEntry(item, kind)) };
  },

  /**
   * Every staff affiliation of this hospital, active and ended. It names the
   * people on the shift planner and offers the active ones for a new shift
   * (#261). A roster past the `fetchAllPages` ceiling is an error, never a
   * silently shortened list.
   */
  async listAllAffiliations(
    hospitalId: string,
    signal?: AbortSignal,
  ): Promise<readonly RosterEntry[]> {
    const rows = await fetchAllPages(
      (page, pageSize) =>
        apiClient.get<unknown>(
          `${hospitalPath(hospitalId)}/${ROSTER_PATH.affiliations}`,
          { page, pageSize, status: 'all' },
          opts(signal),
        ),
      ROSTER_PATH.affiliations,
    );
    return rows.map((row) => parseRosterEntry(row, 'affiliations'));
  },

  async listEmployments(doctorId: string, signal?: AbortSignal): Promise<readonly Employment[]> {
    const body = await apiClient.get<unknown>(
      `/doctors/${encodeURIComponent(doctorId)}/employments`,
      undefined,
      opts(signal),
    );
    const data = readData(body, 'employments');
    if (!Array.isArray(data)) throw malformedResponse('employments');
    return data.map(parseEmployment);
  },

  async startEmployment(hospitalId: string, input: StartEmploymentInput): Promise<StaffingResult> {
    const body = await apiClient.post<unknown>(
      `${hospitalPath(hospitalId)}/doctor-employments`,
      input,
    );
    return forHospital(parseStaffingResult(readData(body, 'staffing result')), hospitalId);
  },

  async endEmployment(
    hospitalId: string,
    employmentId: string,
    input: EndAccessInput,
  ): Promise<StaffingResult> {
    const body = await apiClient.post<unknown>(
      `${hospitalPath(hospitalId)}/doctor-employments/${encodeURIComponent(employmentId)}/end`,
      input,
    );
    return forHospital(parseStaffingResult(readData(body, 'staffing result')), hospitalId);
  },

  async startAffiliation(
    hospitalId: string,
    input: StartAffiliationInput,
  ): Promise<StaffingResult> {
    const body = await apiClient.post<unknown>(
      `${hospitalPath(hospitalId)}/staff-affiliations`,
      input,
    );
    return forHospital(parseStaffingResult(readData(body, 'staffing result')), hospitalId);
  },

  async endAffiliation(
    hospitalId: string,
    affiliationId: string,
    input: EndAccessInput,
  ): Promise<StaffingResult> {
    const body = await apiClient.post<unknown>(
      `${hospitalPath(hospitalId)}/staff-affiliations/${encodeURIComponent(affiliationId)}/end`,
      input,
    );
    return forHospital(parseStaffingResult(readData(body, 'staffing result')), hospitalId);
  },
};

export type HospitalStaffingService = typeof hospitalStaffingService;
