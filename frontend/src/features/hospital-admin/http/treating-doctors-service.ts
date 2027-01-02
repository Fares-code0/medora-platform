import { apiClient } from '@/api/client';
import { asRecord, malformedResponse, readData, readEnum, readString } from '@/api/http';

import {
  type AssignDoctorInput,
  CARE_ROLES,
  DOCTOR_AVAILABILITIES,
  type EndAssignmentInput,
  type TreatingDoctor,
} from '../model/treating-doctors';

/**
 * The doctors who treat a patient at this hospital (ADR-065, D-065-05).
 *
 * | Method   | Endpoint                                                     |
 * | -------- | ------------------------------------------------------------ |
 * | `list`   | `GET /patients/:patientId/treating-doctors`                  |
 * | `assign` | `POST /patients/:patientId/treating-doctors`                 |
 * | `end`    | `POST /patients/:patientId/treating-doctors/:assignmentId/end` |
 *
 * The server takes the hospital from the session and answers 404 for a patient
 * whom the hospital does not have. Live only, like the rest of this feature.
 */

const pathOf = (patientId: string) => `/patients/${encodeURIComponent(patientId)}/treating-doctors`;

export function parseTreatingDoctor(value: unknown): TreatingDoctor {
  const what = 'treating doctor';
  const r = asRecord(value, what);
  return {
    id: readString(r, 'id', what),
    doctorId: readString(r, 'doctorId', what),
    fullName: readString(r, 'fullName', what),
    specialty: readString(r, 'specialty', what),
    role: readEnum(r, 'role', CARE_ROLES, what),
    assignedAt: readString(r, 'assignedAt', what),
    availability: readEnum(r, 'availability', DOCTOR_AVAILABILITIES, what),
  };
}

export const hospitalTreatingDoctorsService = {
  async list(patientId: string, signal?: AbortSignal): Promise<readonly TreatingDoctor[]> {
    const body = await apiClient.get<unknown>(
      pathOf(patientId),
      undefined,
      signal === undefined ? {} : { signal },
    );
    const data = readData(body, 'treating doctors');
    if (!Array.isArray(data)) throw malformedResponse('treating doctors');
    return data.map(parseTreatingDoctor);
  },
  async assign(patientId: string, input: AssignDoctorInput): Promise<TreatingDoctor> {
    const body = await apiClient.post<unknown>(pathOf(patientId), input);
    return parseTreatingDoctor(readData(body, 'treating doctor'));
  },
  async end(patientId: string, { assignmentId, reason }: EndAssignmentInput): Promise<void> {
    await apiClient.post<unknown>(
      `${pathOf(patientId)}/${encodeURIComponent(assignmentId)}/end`,
      { reason },
    );
  },
};

export type HospitalTreatingDoctorsService = typeof hospitalTreatingDoctorsService;
