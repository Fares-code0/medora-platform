import { Logger } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { AuthenticatedUser } from '../../../common/auth/authenticated-user';
import { CRITICAL_LAB_RERAISE_JOB } from '../../../shared/jobs';

import { RAISE_WAIT_MS, TreatingDoctorService } from './treating-doctor.service';

/**
 * The job that looks for open critical results is asked for after the change is
 * committed (ADR-065 §5), so the queue may not hold the answer. BullMQ's `add`
 * never settles while Redis is away, which no real broker can be made to do on
 * cue, so this is a unit test. What an assignment does is in
 * `treating-doctors.e2e-spec.ts`.
 */
const USER = { id: 'admin-1', role: 'hospital_admin', sessionId: 'session-1' } as unknown as AuthenticatedUser;
const CHART = { patientId: 'patient-1', publicId: 'PT-1', hospitalId: 'hospital-1', hospitalMedicalRecordId: 'record-1' };
const ROW = {
  id: 'assignment-1',
  role: 'consulting',
  assignedAt: new Date('2027-01-01T08:00:00.000Z'),
  doctor: { id: 'doctor-1', userId: 'user-1', fullName: 'Dr Test', specialty: 'Cardiology', practiceStatus: 'ACTIVE' },
};

function serviceWith(enqueue: () => Promise<void>) {
  const jobs = { enqueue: vi.fn(enqueue) };
  const doctors = {
    chartAt: () => Promise.resolve(CHART),
    eligible: () => Promise.resolve([{ doctorId: 'doctor-1', employmentId: 'e-1', userId: 'user-1', authzVersion: 1 }]),
    assign: () => Promise.resolve({ kind: 'assigned', row: ROW }),
    one: () => Promise.resolve(ROW),
    end: () => Promise.resolve(true),
    hasCriticalResult: () => Promise.resolve(true),
  };
  type Parts = ConstructorParameters<typeof TreatingDoctorService>;
  const service = new TreatingDoctorService(
    doctors as unknown as Parts[0],
    { scopeOf: () => Promise.resolve({ kind: 'hospital', hospitalId: 'hospital-1' }) } as unknown as Parts[1],
    { canAll: () => Promise.resolve(true) } as unknown as Parts[2],
    { recordWithin: () => Promise.resolve() } as unknown as Parts[3],
    { invalidate: () => Promise.resolve() } as unknown as Parts[4],
    { record: () => Promise.resolve() },
    jobs as unknown as Parts[6],
  );
  return { service, jobs };
}

const CHANGES = [
  [
    'assign',
    (service: TreatingDoctorService) => service.assign(USER, 'PT-1', { doctorId: 'doctor-1', reason: 'Covers the ward' }),
    { id: 'assignment-1', doctorId: 'doctor-1' },
  ],
  [
    'end',
    (service: TreatingDoctorService) => service.end(USER, 'PT-1', 'assignment-1', { reason: 'Back from leave' }),
    { id: 'assignment-1' },
  ],
] as const;

describe.each(CHANGES)('TreatingDoctorService.%s and the job queue', (_name, change, answer) => {
  let warned: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    vi.useFakeTimers();
    warned = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('answers after a bounded wait when the queue never settles', async () => {
    const { service, jobs } = serviceWith(() => new Promise<void>(() => undefined));
    const settled = vi.fn();
    void change(service).then(settled, settled);

    await vi.advanceTimersByTimeAsync(RAISE_WAIT_MS - 1);
    expect(jobs.enqueue).toHaveBeenCalledExactlyOnceWith(CRITICAL_LAB_RERAISE_JOB, 'manual');
    expect(settled).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    expect(settled).toHaveBeenCalledExactlyOnceWith(expect.objectContaining(answer));
    expect(warned).toHaveBeenCalledOnce();
  });

  it('does not fail later when the queue refuses after the wait', async () => {
    let refuse: (reason: Error) => void = () => undefined;
    const { service } = serviceWith(
      () =>
        new Promise<void>((_resolve, reject) => {
          refuse = reject;
        }),
    );
    const answered = change(service);
    await vi.advanceTimersByTimeAsync(RAISE_WAIT_MS);
    await expect(answered).resolves.toMatchObject(answer);

    // An unhandled rejection fails the file.
    refuse(new Error('connection is closed'));
    await vi.advanceTimersByTimeAsync(0);
    expect(warned).toHaveBeenCalledOnce();
  });

  it('waits for nothing, and leaves no timer, when the queue takes the job', async () => {
    const { service } = serviceWith(() => Promise.resolve());
    await expect(change(service)).resolves.toMatchObject(answer);
    expect(vi.getTimerCount()).toBe(0);
    expect(warned).not.toHaveBeenCalled();
  });
});
