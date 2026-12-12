import {
  doctorEndpoints,
  type WireDoctorDetail,
  type WireDoctorSummary,
} from '@/api/endpoints/doctors';

import type {
  Department,
  DoctorSearchResult,
  DoctorService,
  PatientSafeDoctor,
  Specialty,
} from './model/types';

/**
 * The HTTP adapter for doctor discovery — checklist G-01…G-05, G-08.
 *
 * ── All four methods are live ────────────────────────────────────────
 *
 * `search`, `getById` and `listSpecialties` call routes that have been
 * live since BE-04; `listDepartments` calls `GET /patient/departments`
 * (backend PR #183), which serves active catalogue departments as
 * `{ id, name }`. The ids are the ones `search` filters on.
 *
 * The contract carries no description, so `Department.description` is
 * `null` here and nothing is invented to fill it.
 *
 * ── Fields the server does not project ───────────────────────────────
 *
 * `PatientSafeDoctor.hospital` is the server's `hospital` (the doctor's
 * active employment, contract §2), on both the summary and the detail
 * projection. Where the server sends none it is `null` — never derived
 * from `departmentName` or an office string, because a plausible value in
 * a field the server never sent is exactly the kind of invention §21 of
 * the working agreement forbids.
 *
 * Detail-only fields (`biography`, `education`, `officeLocation`) are
 * likewise `null`/`[]` on a search result rather than fetched per row:
 * the list projection does not carry them, and N round trips to fill a
 * list is not an acceptable substitute for a projection.
 */

function fromSummary(wire: WireDoctorSummary): PatientSafeDoctor {
  return {
    id: wire.id,
    fullName: wire.fullName,
    title: wire.title,
    specialty: wire.specialty,
    departmentName: wire.departmentName,
    photoUrl: wire.photoUrl,
    yearsOfExperience: wire.yearsOfExperience,
    languages: wire.languages,
    ratingAvg: wire.ratingAvg,
    // Not in the list projection.
    biography: null,
    education: [],
    officeLocation: null,
    // From the active employment (contract §2); null when the doctor has none.
    hospital: wire.hospital ?? null,
  };
}

function fromDetail(wire: WireDoctorDetail): PatientSafeDoctor {
  return {
    ...fromSummary(wire),
    biography: wire.biography,
    education: wire.education,
    officeLocation: wire.officeLocation,
  };
}

export const httpDoctorService: DoctorService = {
  /**
   * `hasMore` is derived from the server's own pagination rather than
   * from the length of the page: a page past the end is an empty page,
   * not an error (`patient-doctor.service.ts`), and comparing lengths
   * would call a full last page "has more" and ask for an empty one.
   */
  async search(params): Promise<DoctorSearchResult> {
    const page = params.page ?? 1;
    const response = await doctorEndpoints.search({
      q: params.q,
      specialtyId: params.specialtyId,
      departmentId: params.departmentId,
      hospitalId: params.hospitalId,
      hospitalDepartmentId: params.hospitalDepartmentId,
      page,
    });
    const { items, totalItems, totalPages } = response.data;
    return {
      items: items.map(fromSummary),
      totalItems,
      hasMore: response.data.page < totalPages,
    };
  },

  async getById(id): Promise<PatientSafeDoctor> {
    const response = await doctorEndpoints.byId(id);
    return fromDetail(response.data);
  },

  async listSpecialties(): Promise<readonly Specialty[]> {
    const response = await doctorEndpoints.specialties();
    return response.data.map((specialty) => ({ id: specialty.id, name: specialty.name }));
  },

  /**
   * `GET /patient/departments` (contract §3.4 P3.4). The server sends
   * `{ id, name }` only, so `description` is `null` at this seam — never
   * an invented one.
   */
  async listDepartments(): Promise<readonly Department[]> {
    const response = await doctorEndpoints.departments();
    return response.data.map((department) => ({
      id: department.id,
      name: department.name,
      description: null,
    }));
  },
};
