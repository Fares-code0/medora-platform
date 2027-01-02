import { randomUUID } from 'node:crypto';

import request from 'supertest';
import { Secret, TOTP } from 'otpauth';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  type AuthHarness,
  createAuthHarness,
  dataOf,
  fixtureHospital,
  grantPlatformAdmin,
  markVerified,
  registrationBody,
  testEmail,
} from './support/auth-app';
import { nextCode } from './support/totp';

/**
 * #280 — the Administration Center's soft-deleted rows answer 404 to an
 * edit or a second removal, and the hidden row is left exactly as it was.
 *
 * Each repository wrote `updateMany({ where: { id } })`, which the
 * soft-delete extension does not filter, so a removed staff member, room,
 * announcement and so on could be edited (200) or "removed" again (204,
 * overwriting `deleted_at`). Every case also proves the live row still
 * behaves as before.
 */
let harness: AuthHarness;

const REGISTER = '/api/v1/auth/register';
const LOGIN = '/api/v1/auth/login';
const ADMIN = '/api/v1/administration';
const PASSWORD = 'Medora123!';

let adminToken = '';
let hospitalAdminToken = '';
let hospitalId = '';
let departmentId = '';

function currentCode(secret: string): string {
  return new TOTP({
    algorithm: 'SHA1',
    digits: 6,
    period: 30,
    secret: Secret.fromBase32(secret),
  }).generate();
}

/** ADR-035 §7's bootstrap: enrol a factor, take the role, step up. */
async function signUpAdmin(local: string, hospitalId?: string): Promise<string> {
  const email = testEmail(local);
  await request(harness.server).post(REGISTER).send(registrationBody({ email }));
  await markVerified(harness.prisma, email);

  const bootstrap = dataOf<{ accessToken: string }>(
    await request(harness.server)
      .post(LOGIN)
      .send({ email, password: PASSWORD, rememberMe: false }),
  ).accessToken;

  const secret = dataOf<{ secret: string }>(
    await request(harness.server)
      .post('/api/v1/me/2fa/setup')
      .set('Authorization', `Bearer ${bootstrap}`)
      .send({ password: PASSWORD }),
  ).secret;

  await request(harness.server)
    .post('/api/v1/me/2fa/enable')
    .set('Authorization', `Bearer ${bootstrap}`)
    .send({ code: currentCode(secret) });

  const adminRole = await harness.prisma.role.findUniqueOrThrow({ where: { code: 'admin' } });
  const admin = await harness.prisma.user.update({
    where: { email },
    data: { roleId: adminRole.id },
    select: { id: true },
  });
  if (hospitalId === undefined) {
    await grantPlatformAdmin(harness.prisma, email);
  } else {
    // A Hospital Admin (OD-07): one assignment, no platform grant.
    await harness.prisma.hospitalRoleAssignment.create({
      data: { userId: admin.id, hospitalId, roleId: adminRole.id },
    });
  }

  const otpToken = dataOf<{ otpToken: string }>(
    await request(harness.server).post(LOGIN).send({ email, password: PASSWORD }),
  ).otpToken;

  return dataOf<{ accessToken: string }>(
    await request(harness.server)
      .post('/api/v1/auth/otp/verify')
      .send({ otpToken, code: nextCode(secret) }),
  ).accessToken;
}


const as = (token: string) => ({ Authorization: `Bearer ${token}` });

interface Delegate {
  update(args: { where: { id: string }; data: { deletedAt: Date } }): Promise<unknown>;
  findUniqueOrThrow(args: { where: { id: string } }): Promise<Record<string, unknown>>;
}

beforeAll(async () => {
  harness = await createAuthHarness('sd-writes-admin');
  adminToken = await signUpAdmin('sd-admin');
  hospitalId = await fixtureHospital(harness.prisma, 'sdwrites');
  hospitalAdminToken = await signUpAdmin('sd-admin-hospital', hospitalId);

  // Its own catalogue department, hard-deleted in afterAll: schema-reference
  // asserts the seeded names off the base client, which sees removed rows.
  departmentId = (
    await harness.prisma.db.department.create({
      data: { name: `E2E SD Writes ${randomUUID().slice(0, 8)}` },
      select: { id: true },
    })
  ).id;
}, 90_000);

afterAll(async () => {
  if (harness === undefined) return;

  await harness.prisma.queueEntry.deleteMany({ where: { hospitalId } });
  await harness.prisma.waitingRoomEntry.deleteMany({ where: { hospitalId } });
  await harness.prisma.resource.deleteMany({ where: { hospitalId } });
  await harness.prisma.room.deleteMany({ where: { departmentId } });
  await harness.prisma.staffShiftAssignment.deleteMany({ where: { staff: { departmentId } } });
  await harness.prisma.hospitalStaffAffiliation.deleteMany({ where: { staff: { departmentId } } });
  await harness.prisma.staffMember.deleteMany({ where: { departmentId } });
  await harness.prisma.department.deleteMany({ where: { name: { startsWith: 'E2E SD Writes ' } } });
  await harness.prisma.holiday.deleteMany({ where: { name: { startsWith: 'SD Writes ' } } });
  await harness.prisma.announcement.deleteMany({ where: { title: { startsWith: 'SD Writes ' } } });
  await harness.prisma.policy.deleteMany({ where: { title: { startsWith: 'SD Writes ' } } });
  await harness.prisma.documentTemplate.deleteMany({ where: { name: { startsWith: 'SD Writes ' } } });
  await harness.reset();
  await harness.close();
});

interface Subject {
  readonly label: string;
  readonly path: string;
  readonly token: () => string;
  readonly delegate: () => Delegate;
  readonly create: () => Promise<string>;
  /** A body the PATCH route accepts, and the column it changes; absent when the route has no PATCH. */
  readonly edit?: { readonly body: Record<string, unknown>; readonly column: string };
}

const create = async (path: string, body: object, token: string): Promise<string> => {
  const response = await request(harness.server).post(`${ADMIN}${path}`).set(as(token)).send(body);
  expect(response.status, `${path}: ${JSON.stringify(response.body)}`).toBe(201);

  return dataOf<{ id: string }>(response).id;
};

let holidayDay = 0;
const nextHolidayDate = (): string =>
  new Date(Date.UTC(2031, 0, 1 + holidayDay++)).toISOString().slice(0, 10);

const unique = (prefix: string) => `${prefix} ${randomUUID().slice(0, 8)}`;

const SUBJECTS: readonly Subject[] = [
  {
    label: 'staff member',
    path: '/staff',
    token: () => adminToken,
    delegate: () => harness.prisma.staffMember,
    create: () =>
      create(
        '/staff',
        {
          name: 'Synthetic Nurse',
          role: 'nurse',
          title: 'Nurse',
          departmentId,
          status: 'on-duty',
          phone: '+20 100 000 0000',
          email: `${randomUUID().slice(0, 8)}@medora.test`,
          workingHours: '08:00-16:00',
          permissions: ['patients.view'],
        },
        adminToken,
      ),
    edit: { body: { name: 'Renamed Nurse' }, column: 'name' },
  },
  {
    label: 'department',
    path: '/departments',
    token: () => adminToken,
    delegate: () => harness.prisma.department,
    create: () => create('/departments', { name: unique('E2E SD Writes') }, adminToken),
    edit: { body: { name: unique('E2E SD Writes') }, column: 'name' },
  },
  {
    label: 'room',
    path: '/rooms',
    token: () => hospitalAdminToken,
    delegate: () => harness.prisma.room,
    create: () =>
      create(
        '/rooms',
        { name: unique('SD Room'), kind: 'consultation', capacity: 2, departmentId },
        hospitalAdminToken,
      ),
    edit: { body: { capacity: 5 }, column: 'capacity' },
  },
  {
    label: 'resource',
    path: '/resources',
    token: () => hospitalAdminToken,
    delegate: () => harness.prisma.resource,
    create: () =>
      create(
        '/resources',
        { name: unique('SD Gloves'), category: 'Consumables', location: 'Store A', quantity: 10, reorderLevel: 2 },
        hospitalAdminToken,
      ),
    edit: { body: { quantity: 99 }, column: 'quantity' },
  },
  {
    label: 'holiday',
    path: '/holidays',
    // #261 (D-02): a holiday is its hospital's own (ADR-062 §8a).
    token: () => hospitalAdminToken,
    delegate: () => harness.prisma.holiday,
    create: () =>
      create(
        '/holidays',
        { name: unique('SD Writes'), date: nextHolidayDate(), kind: 'public' },
        hospitalAdminToken,
      ),
  },
  {
    label: 'shift',
    path: '/shifts',
    // #261 (D-02): a shift is its hospital's own, for staff affiliated there.
    token: () => hospitalAdminToken,
    delegate: () => harness.prisma.staffShiftAssignment,
    create: async () => {
      const staffId = await SUBJECTS[0]!.create();
      await harness.prisma.hospitalStaffAffiliation.create({ data: { staffId, hospitalId } });
      return create(
        '/shifts',
        { staffId, kind: 'morning', days: [true, true, true, true, true, false, false] },
        hospitalAdminToken,
      );
    },
  },
  {
    label: 'announcement',
    path: '/announcements',
    // #261, D-261-01: an announcement is its hospital's own.
    token: () => hospitalAdminToken,
    delegate: () => harness.prisma.announcement,
    create: () => create('/announcements', { title: unique('SD Writes'), body: 'Original' }, hospitalAdminToken),
    edit: { body: { body: 'Edited' }, column: 'body' },
  },
  {
    label: 'policy',
    path: '/policies',
    // #261, D-261-02: a policy is its hospital's own.
    token: () => hospitalAdminToken,
    delegate: () => harness.prisma.policy,
    create: () =>
      create('/policies', { title: unique('SD Writes'), category: 'Clinical', summary: 'Original' }, hospitalAdminToken),
    edit: { body: { summary: 'Edited' }, column: 'summary' },
  },
  {
    label: 'document template',
    path: '/document-templates',
    token: () => adminToken,
    delegate: () => harness.prisma.documentTemplate,
    create: () =>
      create(
        '/document-templates',
        { name: unique('SD Writes'), kind: 'certificate', description: 'Original' },
        adminToken,
      ),
    edit: { body: { description: 'Edited' }, column: 'description' },
  },
];

describe.each(SUBJECTS)('$label', (subject) => {
  it('answers 404 to an edit or a removal once it is removed, and leaves the hidden row unchanged', async () => {
    const id = await subject.create();
    const url = `${ADMIN}${subject.path}/${id}`;
    const delegate = subject.delegate();

    if (subject.edit !== undefined) {
      const live = await request(harness.server).patch(url).set(as(subject.token())).send(subject.edit.body);
      expect(live.status).toBe(200);
    }

    const removedAt = new Date(Date.now() - 60_000);
    await delegate.update({ where: { id }, data: { deletedAt: removedAt } });
    const before = await delegate.findUniqueOrThrow({ where: { id } });

    if (subject.edit !== undefined) {
      const edit = await request(harness.server)
        .patch(url)
        .set(as(subject.token()))
        .send(afterRemoval(subject));
      expect(edit.status).toBe(404);
    }

    const remove = await request(harness.server).delete(url).set(as(subject.token()));
    expect(remove.status).toBe(404);

    const after = await delegate.findUniqueOrThrow({ where: { id } });
    expect(after['deletedAt']).toEqual(removedAt);
    expect(after).toEqual(before);
  });

  it('still removes a live row once (204) and then answers 404', async () => {
    const id = await subject.create();
    const url = `${ADMIN}${subject.path}/${id}`;

    expect((await request(harness.server).delete(url).set(as(subject.token()))).status).toBe(204);
    expect((await request(harness.server).delete(url).set(as(subject.token()))).status).toBe(404);
  });
});

/** A different value for the edited column, so a write that lands is visible. */
function afterRemoval(subject: Subject): Record<string, unknown> {
  switch (subject.path) {
    case '/staff':
      return { name: 'Renamed After Removal' };
    case '/departments':
      return { name: unique('E2E SD Writes') };
    case '/rooms':
      return { capacity: 7 };
    case '/resources':
      return { quantity: 77 };
    case '/announcements':
      return { body: 'After removal' };
    case '/policies':
      return { summary: 'After removal' };
    case '/document-templates':
      return { description: 'After removal' };
    default:
      return {};
  }
}

describe('queue entry and waiting-room entry', () => {
  const hospitalPost = (path: string, body: object = {}) =>
    request(harness.server).post(`${ADMIN}${path}`).set(as(hospitalAdminToken)).send(body);

  it('answers 404 to removing, assigning a room to or calling a removed entry', async () => {
    const roomId = await create(
      '/rooms',
      { name: unique('SD Room'), kind: 'consultation', capacity: 2, departmentId },
      hospitalAdminToken,
    );
    const removedAt = new Date(Date.now() - 60_000);

    const queue = await harness.prisma.queueEntry.create({
      data: {
        hospitalId,
        ticket: 'S-001',
        patientName: 'Synthetic Person',
        reason: 'Follow-up',
        estimatedMinutes: 10,
        enqueuedAt: new Date(),
        deletedAt: removedAt,
      },
      select: { id: true },
    });
    const waiting = await harness.prisma.waitingRoomEntry.create({
      data: {
        hospitalId,
        patientName: 'Synthetic Person',
        area: 'Main',
        status: 'WAITING',
        checkedInAt: new Date(),
        deletedAt: removedAt,
      },
      select: { id: true },
    });

    expect((await hospitalPost(`/queue/${queue.id}/remove`)).status).toBe(404);
    expect((await hospitalPost(`/queue/${queue.id}/assign-room`, { roomId })).status).toBe(404);
    expect((await hospitalPost(`/waiting-room/${waiting.id}/call`)).status).toBe(404);

    const queueRow = await harness.prisma.queueEntry.findUniqueOrThrow({ where: { id: queue.id } });
    expect(queueRow.deletedAt).toEqual(removedAt);
    expect(queueRow.roomId).toBeNull();
    const waitingRow = await harness.prisma.waitingRoomEntry.findUniqueOrThrow({
      where: { id: waiting.id },
    });
    expect(waitingRow.status).toBe('WAITING');
  });

  it('still removes a live queue entry (204) and answers 404 the second time', async () => {
    const live = await harness.prisma.queueEntry.create({
      data: {
        hospitalId,
        ticket: 'S-002',
        patientName: 'Synthetic Person',
        reason: 'Follow-up',
        estimatedMinutes: 10,
        enqueuedAt: new Date(),
      },
      select: { id: true },
    });

    expect((await hospitalPost(`/queue/${live.id}/remove`)).status).toBe(204);
    expect((await hospitalPost(`/queue/${live.id}/remove`)).status).toBe(404);
  });
});
