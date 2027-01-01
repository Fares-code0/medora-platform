/**
 * Staff-mediated patient account linking (ADR-048, contract §1).
 *
 * The patient issues a code; Hospital Admin staff, after an in-person
 * identity document check, enter it against a record their hospital holds.
 * Covers: code issue / expiry / reuse / invalidation, the happy path,
 * every refusal the contract names, hospital reach (404 across hospitals),
 * and unlink revoking the account's sessions.
 */

import { randomBytes } from 'node:crypto';

import { Secret, TOTP } from 'otpauth';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import {
  type AuthHarness,
  createAuthHarness,
  dataOf,
  errorBody,
  fixtureHospital,
  grantPlatformAdmin,
  clinicalStampFor,
  makeClinicalDoctor,
  markVerified,
  recordPatientAt,
  registrationBody,
  testEmail,
  tokenFromLink,
} from './support/auth-app';
import {
  createPatientRecords,
  destroyPatientRecords,
  type PatientRecord,
} from './support/patient-fixture';
import { body as mailBody } from './support/smtp-sink';
import { nextCode } from './support/totp';
import { ConfigService } from '../src/config';
import { Prisma } from '../src/generated/prisma/client';
import { PatientAccountLinkRepository } from '../src/modules/patients/repositories/patient-account-link.repository';
import { deriveLinkCodeKey, hashLinkCode } from '../src/modules/patients/services/link-code';
import { runAsSystem, runWithTenantContext } from '../src/shared/database';
import { JobRegistry } from '../src/shared/jobs';

// Test seam for #87: the real generator unless a test queues forced codes.
const forcedCodes = vi.hoisted(() => ({ queue: [] as string[] }));
vi.mock('../src/modules/patients/services/link-code', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/modules/patients/services/link-code')>();
  return { ...actual, generateLinkCode: () => forcedCodes.queue.shift() ?? actual.generateLinkCode() };
});

const PREFIX = '/api/v1';
const PASSWORD = 'Medora123!';
const TAG = 'lnk';
const CODE_RE = /^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{8}$/;
const VERIFICATION = { method: 'in_person_id_document', documentType: 'national_id' } as const;

let harness: AuthHarness;
let records: PatientRecord[];
let hospitalA: string;
let hospitalB: string;
let adminA: string;
let adminB: string;
let platformAdmin: string;
let doctor: string;
let doctorAId: string;
let doctorBId: string;

const as = (token: string) => ({ Authorization: `Bearer ${token}` });
/** The stored digest, computed exactly as the service does (R-18: HMAC under the server key). */
const LINK_KEY = deriveLinkCodeKey(
  process.env['LINK_CODE_HMAC_SECRET'],
  process.env['JWT_SECRET'] ?? '',
);
const sha256 = (value: string): string => hashLinkCode(value, LINK_KEY);

function currentCode(secret: string): string {
  return new TOTP({
    algorithm: 'SHA1',
    digits: 6,
    period: 30,
    secret: Secret.fromBase32(secret),
  }).generate();
}

async function login(email: string): Promise<string> {
  const response = await request(harness.server)
    .post(`${PREFIX}/auth/login`)
    .send({ email, password: PASSWORD, rememberMe: false });
  return dataOf<{ accessToken: string }>(response).accessToken;
}

async function patientAccount(local: string): Promise<{ token: string; userId: string }> {
  const email = testEmail(local);
  await request(harness.server)
    .post(`${PREFIX}/auth/register`)
    .send(registrationBody({ email, role: 'patient' }))
    .expect(201);
  await request(harness.server)
    .post(`${PREFIX}/auth/verify-email`)
    .send({ token: tokenFromLink(mailBody(harness.sink.lastTo(email)!)) })
    .expect(204);
  const user = await harness.prisma.user.findUniqueOrThrow({
    where: { email },
    select: { id: true },
  });
  return { token: await login(email), userId: user.id };
}

async function admin(
  local: string,
  scope: { platform: true } | { hospitalId: string },
): Promise<string> {
  const email = testEmail(local);
  await request(harness.server)
    .post(`${PREFIX}/auth/register`)
    .send(registrationBody({ email }))
    .expect(201);
  await markVerified(harness.prisma, email);
  const bootstrap = await login(email);
  const secret = dataOf<{ secret: string }>(
    await request(harness.server)
      .post(`${PREFIX}/me/2fa/setup`)
      .set(as(bootstrap))
      .send({ password: PASSWORD }),
  ).secret;
  await request(harness.server)
    .post(`${PREFIX}/me/2fa/enable`)
    .set(as(bootstrap))
    .send({ code: currentCode(secret) });
  const role = await harness.prisma.role.findUniqueOrThrow({ where: { code: 'admin' } });
  const user = await harness.prisma.user.update({
    where: { email },
    data: { roleId: role.id },
    select: { id: true },
  });
  if ('platform' in scope) await grantPlatformAdmin(harness.prisma, email);
  else {
    await harness.prisma.hospitalRoleAssignment.create({
      data: { userId: user.id, hospitalId: scope.hospitalId, roleId: role.id },
    });
  }
  const otp = dataOf<{ otpToken: string }>(
    await request(harness.server).post(`${PREFIX}/auth/login`).send({ email, password: PASSWORD }),
  ).otpToken;
  return dataOf<{ accessToken: string }>(
    await request(harness.server)
      .post(`${PREFIX}/auth/otp/verify`)
      .send({ otpToken: otp, code: nextCode(secret) }),
  ).accessToken;
}

async function issue(token: string): Promise<{ code: string; expiresAt: string }> {
  const response = await request(harness.server)
    .post(`${PREFIX}/me/patient-link/code`)
    .set(as(token));
  expect(response.status).toBe(201);
  return dataOf<{ code: string; expiresAt: string }>(response);
}

function link(
  token: string,
  patientPublicId: string,
  code: string,
  verification: object = VERIFICATION,
) {
  return request(harness.server)
    .post(`${PREFIX}/patients/${patientPublicId}/account-link`)
    .set(as(token))
    .send({ code, verification });
}

async function unlinkAll(): Promise<void> {
  await harness.prisma.patient.updateMany({
    where: { id: { in: records.map((record) => record.id) } },
    data: { userId: null },
  });
}

beforeAll(async () => {
  harness = await createAuthHarness('patient-account-link');
  records = await createPatientRecords(harness.prisma, TAG, 7);
  hospitalA = await fixtureHospital(harness.prisma, 'lnka');
  hospitalB = await fixtureHospital(harness.prisma, 'lnkb');
  for (const index of [0, 1, 4, 5, 6]) await recordPatientAt(harness.prisma, records[index]!.id, hospitalA);
  for (const index of [2, 3]) await recordPatientAt(harness.prisma, records[index]!.id, hospitalB);

  adminA = await admin('admin-a', { hospitalId: hospitalA });
  adminB = await admin('admin-b', { hospitalId: hospitalB });
  platformAdmin = await admin('admin-p', { platform: true });

  const doctorEmail = testEmail('doctor');
  await request(harness.server)
    .post(`${PREFIX}/auth/register`)
    .send(registrationBody({ email: doctorEmail }));
  await markVerified(harness.prisma, doctorEmail);
  doctorAId = (await makeClinicalDoctor(harness.prisma, doctorEmail, hospitalA)).doctorId;
  doctor = await login(doctorEmail);

  const doctorBEmail = testEmail('doctor-b');
  await request(harness.server)
    .post(`${PREFIX}/auth/register`)
    .send(registrationBody({ email: doctorBEmail }));
  await markVerified(harness.prisma, doctorBEmail);
  doctorBId = (await makeClinicalDoctor(harness.prisma, doctorBEmail, hospitalB)).doctorId;

  // D4: the records the happy-path tests link need a GENUINE clinical
  // relationship, not just the Hospital Medical Record a booking creates.
  //   0, 1  primary doctor assignment at A (what staff registration writes)
  //   2     primary doctor assignment at B
  //   3     booking-only Hospital Medical Record at B  (no relationship)
  //   4     COMPLETED appointment at A
  //   5     encounter (medical record) at A
  //   6     PENDING appointment only at A              (no relationship)
  for (const [index, doctorId] of [[0, doctorAId], [1, doctorAId], [2, doctorBId]] as const) {
    await harness.prisma.patientDoctorAssignment.create({
      data: {
        ...(await clinicalStampFor(harness.prisma, doctorId, records[index]!.id)),
        patientId: records[index]!.id,
        doctorId,
        role: 'primary',
      },
    });
  }
  await appointmentAt(records[4]!.id, 'COMPLETED');
  await appointmentAt(records[6]!.id, 'PENDING');
  await harness.prisma.medicalRecord.create({
    data: {
      ...(await clinicalStampFor(harness.prisma, doctorAId, records[5]!.id)),
      publicId: `MR-T${TAG}5`,
      patientId: records[5]!.id,
      doctorId: doctorAId,
      visitDate: new Date(),
      visitType: 'Consultation',
      chiefComplaint: 'Fixture',
      historyOfPresentIllness: 'n/a',
      physicalExamination: 'n/a',
    },
  });
}, 120_000);

async function appointmentAt(patientId: string, status: 'COMPLETED' | 'PENDING'): Promise<void> {
  const doctorRow = await harness.prisma.doctor.findUniqueOrThrow({
    where: { id: doctorAId },
    select: { id: true, departmentId: true },
  });
  const visitType = await harness.prisma.visitType.findUniqueOrThrow({
    where: { name: 'Consultation' },
    select: { id: true },
  });
  const sequence = await harness.prisma.$queryRaw<Array<{ value: bigint }>>`
    SELECT nextval('appointment_reference_seq') AS value
  `;
  await harness.prisma.appointment.create({
    data: {
      ...(await clinicalStampFor(harness.prisma, doctorAId, patientId)),
      publicId: `APT-${String(sequence[0]?.value ?? 0n)}`,
      patientId,
      doctorId: doctorRow.id,
      departmentId: doctorRow.departmentId,
      visitTypeId: visitType.id,
      startsAt: new Date(Date.now() - 86_400_000),
      durationMin: 30,
      status,
      reason: 'Fixture',
    },
  });
}

afterAll(async () => {
  const owned = { patientId: { in: records.map((record) => record.id) } };
  await harness.prisma.appointment.deleteMany({ where: owned });
  await harness.prisma.medicalRecord.deleteMany({ where: owned });
  await harness.prisma.patientDoctorAssignment.deleteMany({ where: owned });
  await unlinkAll();
  await harness.prisma.patientAccountLinkCode.deleteMany({
    where: { user: { is: { email: { endsWith: `@${harness.domain}` } } } },
  });
  await harness.reset();
  await destroyPatientRecords(harness.prisma, TAG);
  await harness.close();
});

describe('GET /me/patient-link', () => {
  it('answers 403 patient_only to a non-patient', async () => {
    const response = await request(harness.server).get(`${PREFIX}/me/patient-link`).set(as(doctor));
    expect(response.status).toBe(403);
    expect(errorBody(response).code).toBe('patient_only');
  });

  it('answers linked: false for a fresh patient account', async () => {
    const alice = await patientAccount('status-alice');
    const response = await request(harness.server)
      .get(`${PREFIX}/me/patient-link`)
      .set(as(alice.token));
    expect(response.status).toBe(200);
    expect(dataOf(response)).toEqual({ linked: false, patient: null });
  });
});

describe('POST /me/patient-link/code', () => {
  it('refuses a non-patient with 403 patient_only', async () => {
    const response = await request(harness.server)
      .post(`${PREFIX}/me/patient-link/code`)
      .set(as(doctor));
    expect(response.status).toBe(403);
    expect(errorBody(response).code).toBe('patient_only');
  });

  it('issues an 8-character code valid for 15 minutes and stores only its digest', async () => {
    const pat = await patientAccount('issue');
    const before = Date.now();
    const { code, expiresAt } = await issue(pat.token);
    expect(code).toMatch(CODE_RE);
    const ttl = new Date(expiresAt).getTime() - before;
    expect(ttl).toBeGreaterThan(14 * 60_000);
    expect(ttl).toBeLessThanOrEqual(15 * 60_000 + 5_000);

    const rows = await harness.prisma.patientAccountLinkCode.findMany({
      where: { userId: pat.userId },
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.codeHash).toBe(sha256(code));
    expect(JSON.stringify(rows)).not.toContain(code);
  });

  it('invalidates the previous code when a new one is issued', async () => {
    await unlinkAll();
    const pat = await patientAccount('reissue');
    const first = await issue(pat.token);
    const second = await issue(pat.token);
    expect(second.code).not.toBe(first.code);
    expect(
      await harness.prisma.patientAccountLinkCode.count({ where: { userId: pat.userId } }),
    ).toBe(1);

    const stale = await link(adminA, records[0]!.publicId, first.code);
    expect(stale.status).toBe(422);
    expect(errorBody(stale).code).toBe('link_code_invalid');

    const fresh = await link(adminA, records[0]!.publicId, second.code);
    expect(fresh.status).toBe(200);
  });

  it('draws a fresh code when the first one collides with a spent row (#87)', async () => {
    await unlinkAll();
    const spentOwner = await patientAccount('collide-spent');
    const pat = await patientAccount('collide-issue');
    // The first generated code is forced to 'AAAAAAAA' (vi.mock seam above); a spent row (kept by
    // design) already holds its digest, so the first insert trips the global
    // unique code_hash index.
    const collidingHash = sha256('AAAAAAAA');
    await harness.prisma.patientAccountLinkCode.create({
      data: {
        userId: spentOwner.userId,
        codeHash: collidingHash,
        expiresAt: new Date(Date.now() + 60_000),
        usedAt: new Date(Date.now() + 5_000),
      },
    });
    forcedCodes.queue.push('AAAAAAAA');
    try {
      const { code } = await issue(pat.token);
      expect(forcedCodes.queue).toHaveLength(0);
      expect(code).not.toBe('AAAAAAAA');
      expect(code).toMatch(CODE_RE);
      const rows = await harness.prisma.patientAccountLinkCode.findMany({
        where: { userId: pat.userId },
      });
      expect(rows).toHaveLength(1);
      expect(rows[0]!.codeHash).toBe(sha256(code));
    } finally {
      forcedCodes.queue.length = 0;
    }
  });
});

async function expectConsumed(code: string): Promise<void> {
  const row = await harness.prisma.patientAccountLinkCode.findFirstOrThrow({
    where: { codeHash: sha256(code) },
  });
  expect(row.usedAt).not.toBeNull();
}

async function expectRefusalAudit(patientPublicId: string, outcome: string): Promise<void> {
  const rows = await harness.prisma.auditEvent.findMany({
    where: { eventType: 'patient.account.link_failed', target: `patient:${patientPublicId}` },
    orderBy: { occurredAt: 'desc' },
  });
  expect(rows.some((row) => JSON.stringify(row.payload).includes(outcome))).toBe(true);
}

describe('staff link (POST /patients/:patientId/account-link)', () => {
  it('links after an in-person check, audits method and document type only, and the code is single-use', async () => {
    await unlinkAll();
    const pat = await patientAccount('happy');
    const { code } = await issue(pat.token);
    const grouped = `${code.slice(0, 4)}-${code.slice(4)}`.toLowerCase();

    const response = await link(adminA, records[0]!.publicId, grouped, {
      method: 'in_person_id_document',
      documentType: 'passport',
    });
    expect(response.status).toBe(200);
    const body = dataOf<{ patient: { id: string }; linkedAt: string }>(response);
    expect(body.patient).toEqual({ id: records[0]!.publicId });
    expect(Number.isNaN(Date.parse(body.linkedAt))).toBe(false);

    const status = await request(harness.server)
      .get(`${PREFIX}/me/patient-link`)
      .set(as(pat.token));
    expect(dataOf(status)).toEqual({
      linked: true,
      patient: { id: records[0]!.publicId, fullName: 'Test Patient 1' },
    });

    const audit = await harness.prisma.auditEvent.findFirst({
      where: { eventType: 'patient.account.link', target: `patient:${records[0]!.publicId}` },
      orderBy: { occurredAt: 'desc' },
    });
    expect(audit).not.toBeNull();
    expect(audit!.hospitalId).toBe(hospitalA);
    const payload = JSON.stringify(audit!.payload);
    expect(payload).toContain('in_person_id_document');
    expect(payload).toContain('passport');
    expect(payload).not.toContain(code);

    // Linked: the patient cannot issue another code.
    const again = await request(harness.server)
      .post(`${PREFIX}/me/patient-link/code`)
      .set(as(pat.token));
    expect(again.status).toBe(409);
    expect(errorBody(again).code).toBe('already_linked');

    // Used: the same code cannot link a second record.
    const reuse = await link(adminA, records[1]!.publicId, code);
    expect(reuse.status).toBe(422);
    expect(errorBody(reuse).code).toBe('link_code_invalid');
  });

  it('refuses an expired code with 422 link_code_invalid', async () => {
    await unlinkAll();
    const pat = await patientAccount('expired');
    const { code } = await issue(pat.token);
    await harness.prisma.patientAccountLinkCode.updateMany({
      where: { userId: pat.userId },
      data: {
        createdAt: new Date(Date.now() - 20 * 60_000),
        expiresAt: new Date(Date.now() - 5 * 60_000),
      },
    });
    const response = await link(adminA, records[0]!.publicId, code);
    expect(response.status).toBe(422);
    expect(errorBody(response).code).toBe('link_code_invalid');
    expect(
      (await harness.prisma.patient.findUniqueOrThrow({ where: { id: records[0]!.id } })).userId,
    ).toBeNull();
  });

  it('refuses unknown and malformed codes alike', async () => {
    for (const code of ['ABCDEFGH', 'nope', '0000-0000']) {
      const response = await link(adminA, records[0]!.publicId, code);
      expect(response.status).toBe(422);
      expect(errorBody(response).code).toBe('link_code_invalid');
    }
  });

  it('refuses a document number or an unknown verification method', async () => {
    const pat = await patientAccount('docnum');
    const { code } = await issue(pat.token);
    const withNumber = await link(adminA, records[0]!.publicId, code, {
      ...VERIFICATION,
      documentNumber: '29001011234567',
    });
    expect(withNumber.status).toBe(422);
    const remote = await link(adminA, records[0]!.publicId, code, {
      method: 'email',
      documentType: 'passport',
    });
    expect(remote.status).toBe(422);
  });

  it('answers the same 422 link_code_invalid for a record that already has an account', async () => {
    await unlinkAll();
    const first = await patientAccount('owner');
    await link(adminA, records[0]!.publicId, (await issue(first.token)).code).expect(200);

    const second = await patientAccount('claimant');
    const claimantCode = (await issue(second.token)).code;
    const response = await link(adminA, records[0]!.publicId, claimantCode);
    expect(response.status).toBe(422);
    expect(errorBody(response).code).toBe('link_code_invalid');
    await expectConsumed(claimantCode);
    await expectRefusalAudit(records[0]!.publicId, 'patient_already_linked');
  });

  it('answers the same 422 link_code_invalid for an account linked to another record', async () => {
    await unlinkAll();
    const pat = await patientAccount('twice');
    await link(adminA, records[0]!.publicId, (await issue(pat.token)).code).expect(200);
    // A linked account cannot issue a code through the API; plant one to
    // prove the server's own check.
    await harness.prisma.patientAccountLinkCode.create({
      data: {
        userId: pat.userId,
        codeHash: sha256('QRSTUVWX'),
        expiresAt: new Date(Date.now() + 600_000),
      },
    });
    const response = await link(adminA, records[1]!.publicId, 'QRSTUVWX');
    expect(response.status).toBe(422);
    expect(errorBody(response).code).toBe('link_code_invalid');
    await expectConsumed('QRSTUVWX');
    await expectRefusalAudit(records[1]!.publicId, 'account_already_linked');
  });

  it('answers the same 422 link_code_invalid for a code held by a non-patient account', async () => {
    await unlinkAll();
    const doctorRow = await harness.prisma.user.findUniqueOrThrow({
      where: { email: testEmail('doctor') },
    });
    await harness.prisma.patientAccountLinkCode.create({
      data: {
        userId: doctorRow.id,
        codeHash: sha256('MNPQRSTU'),
        expiresAt: new Date(Date.now() + 600_000),
      },
    });
    const response = await link(adminA, records[0]!.publicId, 'MNPQRSTU');
    expect(response.status).toBe(422);
    expect(errorBody(response).code).toBe('link_code_invalid');
    await expectConsumed('MNPQRSTU');
    await expectRefusalAudit(records[0]!.publicId, 'account_not_patient');
  });

  it('answers 404 to staff of another hospital, and to a Platform Admin', async () => {
    await unlinkAll();
    const pat = await patientAccount('reach');
    const { code } = await issue(pat.token);

    const other = await link(adminB, records[0]!.publicId, code);
    expect(other.status).toBe(404);
    const platform = await link(platformAdmin, records[0]!.publicId, code);
    expect(platform.status).toBe(404);
    const unknown = await link(adminA, 'PT-TNOSUCH', code);
    expect(unknown.status).toBe(404);

    // Nothing was consumed: the right hospital can still use the code.
    await link(adminB, records[2]!.publicId, code).expect(200);
  });

  it('answers the same generic refusal when the account is linked to a record this hospital cannot see (unique-violation path)', async () => {
    await unlinkAll();
    const pat = await patientAccount('crosshosp');
    const { code } = await issue(pat.token);
    // The account is already linked at hospital B; hospital A's admin tries it on A's record.
    await harness.prisma.patient.update({
      where: { id: records[2]!.id },
      data: { userId: pat.userId },
    });

    const response = await link(adminA, records[0]!.publicId, code);
    expect(response.status).toBe(422);
    expect(errorBody(response).code).toBe('link_code_invalid');
    expect(
      (await harness.prisma.patient.findUniqueOrThrow({ where: { id: records[0]!.id } })).userId,
    ).toBeNull();
    await expectConsumed(code);
    await expectRefusalAudit(records[0]!.publicId, 'account_already_linked');

    // Consumed: a retry is now the ordinary invalid-code answer.
    const retry = await link(adminA, records[0]!.publicId, code);
    expect(errorBody(retry).code).toBe('link_code_invalid');
  });

  it('still refuses and audits when consuming the refused code fails (unique-violation path, review L1)', async () => {
    await unlinkAll();
    const pat = await patientAccount('crossfail');
    const { code } = await issue(pat.token);
    await harness.prisma.patient.update({
      where: { id: records[2]!.id },
      data: { userId: pat.userId },
    });
    const auditCount = () =>
      harness.prisma.auditEvent.count({
        where: {
          eventType: 'patient.account.link_failed',
          target: `patient:${records[0]!.publicId}`,
        },
      });
    const before = await auditCount();
    const repository = harness.app.get(PatientAccountLinkRepository);
    // Force the unique-violation branch: the e2e role sees every record, so
    // the in-transaction lookup would otherwise catch the link first.
    const linkSpy = vi.spyOn(repository, 'link').mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
        code: 'P2002',
        clientVersion: 'test',
        meta: { target: ['user_id'] },
      }),
    );
    const consume = vi
      .spyOn(repository, 'consumeCode')
      .mockRejectedValueOnce(new Error('transient'));
    try {
      const response = await link(adminA, records[0]!.publicId, code);
      expect(response.status).toBe(422);
      expect(errorBody(response).code).toBe('link_code_invalid');
      expect(consume).toHaveBeenCalledTimes(1);
      // A new refusal row was written despite the failed consume.
      expect(await auditCount()).toBe(before + 1);
      await expectRefusalAudit(records[0]!.publicId, 'account_already_linked');
    } finally {
      linkSpy.mockRestore();
      consume.mockRestore();
    }
  });

  it('answers 403 to a role without patients.manageAccounts', async () => {
    const response = await link(doctor, records[0]!.publicId, 'ABCDEFGH');
    expect(response.status).toBe(403);
  });
});

describe('staff unlink (DELETE /patients/:patientId/account-link)', () => {
  it('unlinks, audits, and revokes the account sessions so the old token is refused', async () => {
    await unlinkAll();
    const pat = await patientAccount('unlink');
    await link(adminA, records[1]!.publicId, (await issue(pat.token)).code).expect(200);
    await request(harness.server).get(`${PREFIX}/me/patient-link`).set(as(pat.token)).expect(200);

    const other = await request(harness.server)
      .delete(`${PREFIX}/patients/${records[1]!.publicId}/account-link`)
      .set(as(adminB));
    expect(other.status).toBe(404);

    const response = await request(harness.server)
      .delete(`${PREFIX}/patients/${records[1]!.publicId}/account-link`)
      .set(as(adminA));
    expect(response.status).toBe(200);
    const body = dataOf<{ patient: { id: string }; sessionsRevoked: number }>(response);
    expect(body.patient).toEqual({ id: records[1]!.publicId });
    expect(body.sessionsRevoked).toBeGreaterThanOrEqual(1);

    const stale = await request(harness.server).get(`${PREFIX}/me/patient-link`).set(as(pat.token));
    expect(stale.status).toBe(401);
    expect(
      await harness.prisma.session.count({ where: { userId: pat.userId, revokedAt: null } }),
    ).toBe(0);
    expect(
      (await harness.prisma.patient.findUniqueOrThrow({ where: { id: records[1]!.id } })).userId,
    ).toBeNull();
    expect(
      await harness.prisma.auditEvent.count({
        where: { eventType: 'patient.account.unlink', target: `patient:${records[1]!.publicId}` },
      }),
    ).toBeGreaterThanOrEqual(1);

    const again = await request(harness.server)
      .delete(`${PREFIX}/patients/${records[1]!.publicId}/account-link`)
      .set(as(adminA));
    expect(again.status).toBe(409);
  });
});

describe('failed link attempts are audited (#80)', () => {
  const failures = (publicId: string, outcome: string) =>
    harness.prisma.auditEvent
      .findMany({
        where: { eventType: 'patient.account.link_failed', target: `patient:${publicId}` },
        orderBy: { occurredAt: 'desc' },
      })
      .then((rows) => rows.filter((row) => JSON.stringify(row.payload).includes(outcome)));

  it('writes an audit row with the outcome and never the code, for wrong, used and unreachable attempts', async () => {
    await unlinkAll();
    const pat = await patientAccount('failaudit');
    const { code } = await issue(pat.token);

    // Unknown code.
    const wrong = 'ZZZZZZZZ';
    expect((await link(adminA, records[0]!.publicId, wrong)).status).toBe(422);
    expect((await failures(records[0]!.publicId, 'code_invalid')).length).toBeGreaterThanOrEqual(1);

    // Spent code.
    await link(adminA, records[0]!.publicId, code).expect(200);
    expect((await link(adminA, records[1]!.publicId, code)).status).toBe(422);
    const spent = await failures(records[1]!.publicId, 'code_invalid');
    expect(spent.length).toBeGreaterThanOrEqual(1);

    // Record this hospital does not hold: same 404, still audited.
    expect((await link(adminA, records[2]!.publicId, code)).status).toBe(404);
    expect(
      (await failures(records[2]!.publicId, 'patient_not_reachable')).length,
    ).toBeGreaterThanOrEqual(1);

    const all = await harness.prisma.auditEvent.findMany({
      where: { eventType: 'patient.account.link_failed' },
    });
    for (const row of all) {
      const text = JSON.stringify(row);
      expect(text).not.toContain(code);
      expect(text).not.toContain(sha256(code));
      expect(text).not.toContain(wrong);
    }
    expect(spent[0]!.actorId).not.toBeNull();
  });
});

describe('a refused code is indistinguishable from an unknown one (D3)', () => {
  it('has no link_refused answer left: every refusal after reachability is 422 link_code_invalid with one body', async () => {
    await unlinkAll();
    const unknown = await link(adminA, records[0]!.publicId, 'ABCDEFGH');
    expect(unknown.status).toBe(422);

    const owner = await patientAccount('d3-owner');
    await link(adminA, records[0]!.publicId, (await issue(owner.token)).code).expect(200);
    const claimant = await patientAccount('d3-claimant');
    const refused = await link(adminA, records[0]!.publicId, (await issue(claimant.token)).code);

    expect(refused.status).toBe(unknown.status);
    expect(refused.body).toEqual(unknown.body);
    // The precise reason stays in the audit row.
    await expectRefusalAudit(records[0]!.publicId, 'patient_already_linked');
  });

  it('consumes the code when the record vanishes under the lock (patient_gone) instead of leaving it live', async () => {
    const pat = await patientAccount('d3-gone');
    const { code } = await issue(pat.token);
    const repository = harness.app.get(PatientAccountLinkRepository);
    // As production calls it: reception's own hospital context (D-02: the
    // link-code definer functions refuse anything but a hospital user).
    const reception = await harness.prisma.user.findUniqueOrThrow({
      where: { email: testEmail('admin-a') },
      select: { id: true },
    });

    const outcome = await runWithTenantContext({ scope: 'hospital', hospitalId: hospitalA, userId: reception.id }, () =>
      repository.link({
        codeHash: sha256(code),
        patientId: '00000000-0000-4000-8000-000000000000',
        hospitalId: '00000000-0000-4000-8000-000000000000',
        actorId: reception.id,
        now: new Date(),
        audit: () => Promise.resolve(),
      }),
    );

    expect(outcome).toEqual({ kind: 'patient_gone' });
    await expectConsumed(code);
  });

  it('answers 422 link_code_invalid, not 404, when the service meets patient_gone', async () => {
    const pat = await patientAccount('d3-gone-http');
    const { code } = await issue(pat.token);
    const repository = harness.app.get(PatientAccountLinkRepository);
    const spy = vi.spyOn(repository, 'link').mockResolvedValueOnce({ kind: 'patient_gone' });
    try {
      const response = await link(adminA, records[0]!.publicId, code);
      expect(response.status).toBe(422);
      expect(errorBody(response).code).toBe('link_code_invalid');
      await expectRefusalAudit(records[0]!.publicId, 'patient_gone');
    } finally {
      spy.mockRestore();
    }
  });
});

describe('genuine clinical relationship required to link and unlink (D4)', () => {
  const unlinkRequest = (token: string, publicId: string) =>
    request(harness.server).delete(`${PREFIX}/patients/${publicId}/account-link`).set(as(token));

  it.each([
    ['a registration doctor assignment', 0],
    ['a completed appointment', 4],
    ['an encounter', 5],
  ] as const)('links and unlinks on the strength of %s', async (_what, index) => {
    await unlinkAll();
    const pat = await patientAccount(`d4-pos-${String(index)}`);
    const { code } = await issue(pat.token);
    await link(adminA, records[index]!.publicId, code).expect(200);
    await unlinkRequest(adminA, records[index]!.publicId).expect(200);
  });

  it('answers 404 for a booking-only Hospital Medical Record, on link and on unlink, and consumes nothing', async () => {
    await unlinkAll();
    const pat = await patientAccount('d4-bookingonly');
    const { code } = await issue(pat.token);

    const attempt = await link(adminB, records[3]!.publicId, code);
    expect(attempt.status).toBe(404);
    expect(errorBody(attempt).code).toBe('not_found');
    expect((await unlinkRequest(adminB, records[3]!.publicId)).status).toBe(404);

    // Even if it were linked some other way, hospital B's admin cannot unlink it.
    await harness.prisma.patient.update({ where: { id: records[3]!.id }, data: { userId: pat.userId } });
    expect((await unlinkRequest(adminB, records[3]!.publicId)).status).toBe(404);
    expect(
      (await harness.prisma.patient.findUniqueOrThrow({ where: { id: records[3]!.id } })).userId,
    ).toBe(pat.userId);
    await harness.prisma.patient.update({ where: { id: records[3]!.id }, data: { userId: null } });

    // The code was never touched by the unreachable attempts.
    await link(adminB, records[2]!.publicId, code).expect(200);
  });

  it('answers 404 when the relationship is an additional doctor whom the same administrator assigned (ADR-065)', async () => {
    await unlinkAll();
    const pat = await patientAccount('d4-assigned');
    const { code } = await issue(pat.token);
    const publicId = records[3]!.publicId;
    const team = `${PREFIX}/patients/${publicId}/treating-doctors`;
    const reason = 'Covers for a colleague';
    const refused = async (when: string) => {
      expect((await link(adminB, publicId, code)).status, when).toBe(404);
      await harness.prisma.patient.update({ where: { id: records[3]!.id }, data: { userId: pat.userId } });
      expect((await unlinkRequest(adminB, publicId)).status, when).toBe(404);
      const { userId } = await harness.prisma.patient.findUniqueOrThrow({ where: { id: records[3]!.id } });
      expect(userId, when).toBe(pat.userId);
      await harness.prisma.patient.update({ where: { id: records[3]!.id }, data: { userId: null } });
    };
    try {
      const assigned = await request(harness.server).post(team).set(as(adminB)).send({ doctorId: doctorBId, reason });
      expect(assigned.status, JSON.stringify(assigned.body)).toBe(201);
      await refused('while the doctor treats the patient');
      const { id } = dataOf<{ id: string }>(assigned);
      expect((await request(harness.server).post(`${team}/${id}/end`).set(as(adminB)).send({ reason })).status).toBe(200);
      await refused('after it ended');
    } finally {
      await harness.prisma.patientDoctorAssignment.deleteMany({ where: { patientId: records[3]!.id } });
    }
  });

  it('refuses, consumes and audits when the relationship is removed between reachable() and the transaction (TOCTOU)', async () => {
    await unlinkAll();
    const pat = await patientAccount('d4-toctou');
    const { code } = await issue(pat.token);
    const repository = harness.app.get(PatientAccountLinkRepository);
    // records[1]'s only relationship with hospital A is its doctor assignment.
    const assignment = await harness.prisma.patientDoctorAssignment.findFirstOrThrow({
      where: { patientId: records[1]!.id },
    });
    const original = repository.findAtHospital.bind(repository);
    const spy = vi.spyOn(repository, 'findAtHospital').mockImplementation(async (publicId, hospitalId) => {
      const found = await original(publicId, hospitalId);
      // The desk's reach check has passed; the relationship goes before the link transaction.
      await harness.prisma.patientDoctorAssignment.delete({ where: { id: assignment.id } });
      return found;
    });
    try {
      const response = await link(adminA, records[1]!.publicId, code);
      expect(response.status).toBe(422);
      expect(errorBody(response).code).toBe('link_code_invalid');
      await expectConsumed(code);
      await expectRefusalAudit(records[1]!.publicId, 'no_clinical_relationship');
      expect(
        (await harness.prisma.patient.findUniqueOrThrow({ where: { id: records[1]!.id } })).userId,
      ).toBeNull();
    } finally {
      spy.mockRestore();
      const { id: _id, ...data } = assignment;
      await harness.prisma.patientDoctorAssignment.create({ data });
    }
  });

  it('answers 404 for a pending appointment alone', async () => {
    await unlinkAll();
    const pat = await patientAccount('d4-pending');
    const { code } = await issue(pat.token);
    expect((await link(adminA, records[6]!.publicId, code)).status).toBe(404);
    expect((await unlinkRequest(adminA, records[6]!.publicId)).status).toBe(404);
  });

  it('answers 404 for another hospital’s relationship', async () => {
    await unlinkAll();
    const pat = await patientAccount('d4-otherhosp');
    const { code } = await issue(pat.token);
    // records[0] is related to hospital A only.
    expect((await link(adminB, records[0]!.publicId, code)).status).toBe(404);
    expect((await unlinkRequest(adminB, records[0]!.publicId)).status).toBe(404);
  });
});

describe('link-code purge (#87, patients.link-code-purge)', () => {
  const MIN = 60_000;
  const DAY = 24 * 60 * MIN;

  /** Plants a row with a self-consistent history (the table's CHECKs order the columns). */
  async function plant(
    userId: string,
    createdAgoMs: number,
    kind: 'unused' | 'spent',
    codeHash: string = randomBytes(32).toString('hex'),
  ): Promise<string> {
    const createdAt = new Date(Date.now() - createdAgoMs);
    const row = await harness.prisma.patientAccountLinkCode.create({
      data: {
        userId,
        codeHash,
        createdAt,
        expiresAt: new Date(createdAt.getTime() + 15 * MIN),
        usedAt: kind === 'spent' ? new Date(createdAt.getTime() + 5 * MIN) : null,
      },
      select: { id: true },
    });
    return row.id;
  }

  async function present(ids: Record<string, string>): Promise<string[]> {
    const rows = await harness.prisma.patientAccountLinkCode.findMany({
      where: { id: { in: Object.values(ids) } },
      select: { id: true },
    });
    const found = new Set(rows.map((row) => row.id));
    return Object.keys(ids)
      .filter((name) => found.has(ids[name]!))
      .sort();
  }

  /** Runs the registered job as the runner does (system scope), with the retention under test. */
  async function runJob(retentionDays: number | null): Promise<unknown> {
    const spy = vi
      .spyOn(harness.app.get(ConfigService), 'linkCodeSpentRetentionDays', 'get')
      .mockReturnValue(retentionDays);
    try {
      const job = harness.app.get(JobRegistry).findRunnable('patients.link-code-purge');
      expect(job).not.toBeNull();
      return await runAsSystem(
        async () =>
          await job!.handler({ now: new Date(), attempt: 1, trigger: 'schedule', correlationId: 'purge-test' }),
      );
    } finally {
      spy.mockRestore();
    }
  }

  it('purges by rule, keeps what is live or inside its window, and leaves linking intact', async () => {
    await unlinkAll();
    const [a, b, c, d] = await Promise.all(['purge-a', 'purge-b', 'purge-c', 'purge-d'].map(patientAccount));
    const liveCode = 'PURGEABC';
    const ids = {
      expiredOld: await plant(a!.userId, 3 * 60 * MIN, 'unused'), // expired 2h45m ago
      live: await plant(b!.userId, 1 * MIN, 'unused', sha256(liveCode)), // valid 14 more minutes
      justExpired: await plant(c!.userId, 45 * MIN, 'unused'), // expired 30 min ago, inside the grace
      spentOld: await plant(d!.userId, 45 * DAY, 'spent'),
      spentRecent: await plant(d!.userId, 5 * DAY, 'spent'),
    };

    // Retention unset: only the expired unused row goes; spent rows are kept.
    expect(await runJob(null)).toMatchObject({ spent: 0 });
    expect(await present(ids)).toEqual(['justExpired', 'live', 'spentOld', 'spentRecent']);

    // Retention 30 days: the old spent row goes, the recent one stays.
    expect(await runJob(30)).toEqual({ expired: 0, spent: 1 });
    expect(await present(ids)).toEqual(['justExpired', 'live', 'spentRecent']);

    // Idempotent: the second run finds nothing.
    expect(await runJob(30)).toEqual({ expired: 0, spent: 0 });
    expect(await present(ids)).toEqual(['justExpired', 'live', 'spentRecent']);

    // The surviving live code still links; the purge never touched it.
    await link(adminA, records[0]!.publicId, liveCode).expect(200);
    expect((await harness.prisma.patientAccountLinkCode.findUniqueOrThrow({ where: { id: ids.live } })).usedAt).not.toBeNull();

    // Unlinking, and issuing a fresh code, work after a purge.
    await request(harness.server)
      .delete(`${PREFIX}/patients/${records[0]!.publicId}/account-link`)
      .set(as(adminA))
      .expect(200);
    const fresh = await patientAccount('purge-e');
    const { code } = await issue(fresh.token);
    await link(adminA, records[1]!.publicId, code).expect(200);
    await runJob(30);
    expect(await harness.prisma.patientAccountLinkCode.count({ where: { userId: fresh.userId } })).toBe(1);
  });
});
