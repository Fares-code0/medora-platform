import { describe, expect, it, vi } from 'vitest';

import { endCareAt } from './hospital-staffing.repository';

/** The former doctor would keep the patient, and the critical results would still go to them. */
describe('the care of a doctor who leaves a hospital', () => {
  const employment = { id: 'e', doctorId: 'd', userId: 'u', hospitalId: 'h' };
  const database = (left: number) => ({
    $executeRaw: vi.fn(() => Promise.resolve(0)),
    $executeRawUnsafe: vi.fn(() => Promise.resolve(0)),
    $queryRaw: vi.fn(() => Promise.resolve([])),
    patientDoctorAssignment: {
      updateMany: vi.fn(() => Promise.resolve({ count: 2 })),
      count: vi.fn(() => Promise.resolve(left)),
    },
    conversationParticipant: { updateMany: vi.fn(() => Promise.resolve({ count: 0 })) },
  });

  it('ends, and says how many assignments ended', async () => {
    await expect(endCareAt(database(0) as never, employment, new Date())).resolves.toBe(2);
  });

  it('undoes the whole change when an assignment stayed open without an error', async () => {
    await expect(endCareAt(database(1) as never, employment, new Date())).rejects.toThrow('stayed open');
  });
});
