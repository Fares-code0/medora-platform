import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { NotificationRecipientRepository } from '../src/modules/notifications/repositories/notification-recipient.repository';
import { NotificationDispatchService } from '../src/modules/notifications/services/notification-dispatch.service';
import { asJob, type AuthHarness, createAuthHarness } from './support/auth-app';
import { cleanupAdmins, makeHospital, seedAdminToken } from './support/hospital-admin-fixture';

/**
 * #56 / OD-07 — an administrator notification about one hospital's record
 * reaches that hospital's Hospital Admin(s) and the Platform Admins, never
 * another hospital's Hospital Admin.
 *
 * Before the fix `medical_record.issue_reported` used the platform-wide
 * `administrators` audience: every active admin of every hospital was told
 * about a record (by its `MR-…` reference) they could not open.
 */
let harness: AuthHarness;
let recipients: NotificationRecipientRepository;
let dispatch: NotificationDispatchService;
let hospitalA = '';
let hospitalB = '';
let adminA = '';
let adminB = '';
let platform = '';

type Resolver = {
  forAudience(
    audience: 'administrators',
    payload: Record<string, unknown>,
  ): Promise<readonly { userId: string }[]>;
};

beforeAll(async () => {
  harness = await createAuthHarness('notification-admin-audience');
  recipients = asJob(harness.app.get(NotificationRecipientRepository));
  dispatch = asJob(harness.app.get(NotificationDispatchService));
  hospitalA = await makeHospital(harness, 'NAA A');
  hospitalB = await makeHospital(harness, 'NAA B');
  adminA = (await seedAdminToken(harness, 'naa-admin-a', { hospitalId: hospitalA })).userId;
  adminB = (await seedAdminToken(harness, 'naa-admin-b', { hospitalId: hospitalB })).userId;
  platform = (await seedAdminToken(harness, 'naa-platform', { platform: true })).userId;
}, 120_000);

afterAll(async () => {
  if (harness === undefined) return;
  vi.restoreAllMocks();
  await cleanupAdmins(harness);
  await harness.reset();
  await harness.close();
});

describe('administrators for one hospital (OD-07)', () => {
  it("are that hospital's Hospital Admin and the Platform Admins, not another hospital's", async () => {
    const ids = await recipients.administratorsFor(hospitalA);
    expect(ids).toContain(adminA);
    expect(ids).toContain(platform);
    expect(ids).not.toContain(adminB);
  });

  it('are the Platform Admins only for a row with no hospital (legacy, #17)', async () => {
    const ids = await recipients.administratorsFor(null);
    expect(ids).toContain(platform);
    expect(ids).not.toContain(adminA);
    expect(ids).not.toContain(adminB);
  });
});

describe('the record-issue notification audience', () => {
  it("follows the record's hospital", async () => {
    vi.spyOn(recipients, 'recordHospital').mockResolvedValueOnce(hospitalA);
    const targets = await (dispatch as unknown as Resolver).forAudience('administrators', {
      issueId: 'issue-1',
      recordId: 'MR-NAA1',
    });
    const users = targets.map((target) => target.userId);

    expect(users).toContain(adminA);
    expect(users).toContain(platform);
    expect(users).not.toContain(adminB);
  });

  it('keeps the platform-wide audience for an event with no hospital anchor', async () => {
    // e.g. `doctor.verification_reopened`: no record, no hospital — unchanged.
    const targets = await (dispatch as unknown as Resolver).forAudience('administrators', {
      doctorId: 'd-1',
    });
    const users = targets.map((target) => target.userId);

    expect(users).toEqual(expect.arrayContaining([adminA, adminB, platform]));
  });
});
