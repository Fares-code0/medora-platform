import { fixtureHospitalService } from '@/features/hospitals/fixtures/hospital-fixtures';

import { HOSPITAL_DEPARTMENTS, MEDORA_HOSPITAL, fixtureDoctorService } from './doctor-fixtures';

/**
 * The development doctor filter follows the server's rule for a
 * hospital's own department (#199, #300), so mock mode shows what a live
 * build shows: that department's doctors at that hospital, and an empty
 * page — not an error, not the whole roster — for anything else.
 */
describe('the fixture doctor search by hospital department', () => {
  async function names(params: Parameters<typeof fixtureDoctorService.search>[0]) {
    return (await fixtureDoctorService.search(params)).items.map((doctor) => doctor.departmentName);
  }

  it("lists only that department's doctors at that hospital", async () => {
    const found = await names({ hospitalDepartmentId: 'DEP-1', hospitalId: MEDORA_HOSPITAL.id });

    expect(found.length).toBeGreaterThan(0);
    expect(new Set(found)).toEqual(new Set(['Cardiology']));
  });

  it("answers an empty page for another hospital's department", async () => {
    expect(await names({ hospitalDepartmentId: 'DEP-3', hospitalId: MEDORA_HOSPITAL.id })).toEqual(
      [],
    );
  });

  it('answers an empty page for an unknown department, rather than every doctor', async () => {
    expect(await names({ hospitalDepartmentId: 'DEP-404' })).toEqual([]);
  });

  it('keeps the catalogue filter separate: a hospital department id there matches nobody', async () => {
    expect(await names({ departmentId: 'DEP-1' })).toEqual([]);
    expect(await names({ departmentId: 'DP-01' })).toEqual(['Cardiology']);
  });

  it("builds each hospital page's departments from the same table", async () => {
    for (const hospitalId of new Set(HOSPITAL_DEPARTMENTS.map((item) => item.hospitalId))) {
      const detail = await fixtureHospitalService.getById(hospitalId);
      expect(detail.departments.map((item) => item.id)).toEqual(
        HOSPITAL_DEPARTMENTS.filter((item) => item.hospitalId === hospitalId).map(
          (item) => item.id,
        ),
      );
    }
  });
});
