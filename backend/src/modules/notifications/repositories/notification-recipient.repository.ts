/**
 * Turning an event's identifiers into the accounts that receive it
 * (RM M19.2).
 *
 * ## Public ids in, user ids out
 *
 * Outbox payloads carry the identifiers a *reader* would recognise —
 * `patients.public_id`, `lab_orders.public_id` — because a payload is a
 * message between modules and MG §11.6 keeps internal keys and clinical
 * content out of it. `notifications.recipient_id` is a `users.id`, so
 * every audience has to be resolved against the database here.
 *
 * ## Resolving to nobody is an ordinary outcome
 *
 * A patient record need not have an account: ADR-030 *links* the two
 * where a link exists, it does not require one. So a patient audience
 * that resolves to no user produces no notification, not an error — the
 * appointment was still confirmed and the transition is still correct.
 */

import { Injectable } from '@nestjs/common';

import { UserStatus } from '../../../generated/prisma/enums';
import { PrismaService } from '../../../shared/database';
import { usableTimeZone } from '../services/channel-selection';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** What those who can assign another doctor read when an appointment's doctor has left. */
export const NEEDS_A_DOCTOR_TITLE = 'Appointment needs another doctor';

@Injectable()
export class NotificationRecipientRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** `patients.public_id` → the linked account, if the patient has one. */
  async patientUser(publicId: string): Promise<string | null> {
    const row = await this.prisma.db.patient.findUnique({
      where: { publicId },
      select: { userId: true },
    });

    return row?.userId ?? null;
  }

  /** `patients.public_id` → `patients.id`, for the deep link on the row. */
  async patientRowId(publicId: string): Promise<string | null> {
    const row = await this.prisma.db.patient.findUnique({
      where: { publicId },
      select: { id: true },
    });

    return row?.id ?? null;
  }

  /**
   * The doctor an appointment has now, and whether they can still answer for it:
   * employed at the appointment's hospital today, with an account that is not
   * closed or suspended (a locked one still belongs to its person). From the appointment's own row: an event names the doctor of the
   * moment it was written, who may have handed it over or left since.
   */
  async appointmentDoctor(publicId: string): Promise<{
    readonly doctorId: string;
    readonly userId: string;
    readonly inOffice: boolean;
  } | null> {
    const row = await this.prisma.db.appointment.findUnique({
      where: { publicId },
      select: {
        doctorId: true,
        hospitalId: true,
        doctor: {
          select: {
            userId: true,
            deletedAt: true,
            user: { select: { status: true, deletedAt: true } },
            employments: { where: { endedAt: null }, select: { hospitalId: true } },
          },
        },
      },
    });
    if (row === null) return null;
    const { userId, user, deletedAt, employments } = row.doctor;

    return {
      doctorId: row.doctorId,
      userId,
      inOffice:
        deletedAt === null &&
        user.deletedAt === null &&
        user.status !== UserStatus.INACTIVE &&
        user.status !== UserStatus.SUSPENDED &&
        // An appointment from before the hospitals belongs to none.
        (row.hospitalId === null || employments.some(({ hospitalId }) => hospitalId === row.hospitalId)),
    };
  }

  /** `doctors.id` → `doctors.user_id`. */
  async doctorUser(doctorId: string): Promise<string | null> {
    if (!UUID.test(doctorId)) return null;

    const row = await this.prisma.db.doctor.findUnique({
      where: { id: doctorId },
      select: { userId: true },
    });

    return row?.userId ?? null;
  }

  /**
   * `lab_orders.public_id` → the patient's account and the row ids the
   * notification deep-links to. A critical result's doctors are found in
   * `critical-lab-recipient.repository.ts` (ADR-065).
   *
   * `patientUserId` is the account linked to the order's own patient
   * (ADR-048) — read from the order, never from the event payload — and is
   * `null` for an unlinked record or an order with no owning hospital (the
   * patient-facing layer hides those, ADR-050, so it must not announce them).
   */
  async labOrderTarget(publicId: string): Promise<{
    readonly labOrderId: string;
    readonly patientId: string;
    readonly patientUserId: string | null;
  } | null> {
    const row = await this.prisma.db.labOrder.findUnique({
      where: { publicId },
      select: {
        id: true,
        patientId: true,
        hospitalId: true,
        deletedAt: true,
        patient: { select: { userId: true } },
      },
    });

    if (row === null) return null;

    return {
      labOrderId: row.id,
      patientId: row.patientId,
      patientUserId: row.hospitalId === null || row.deletedAt !== null ? null : row.patient.userId,
    };
  }

  /**
   * The zone quiet hours are read in (#480): that of the hospital the
   * notification is stamped with: its order's, its appointment's or its own.
   * A notice of no hospital uses the platform's zone, else UTC, as the
   * appointments do (`hospital-timezone.ts`).
   */
  async quietHoursZone(target: {
    readonly labOrderId: string | null;
    readonly appointmentId: string | null;
    readonly hospitalId?: string;
  }): Promise<string> {
    const row =
      target.labOrderId !== null
        ? await this.prisma.db.labOrder.findUnique({
            where: { id: target.labOrderId },
            select: { hospitalId: true },
          })
        : target.appointmentId !== null
          ? await this.prisma.db.appointment.findUnique({
              where: { id: target.appointmentId },
              select: { hospitalId: true },
            })
          : { hospitalId: target.hospitalId };
    const hospitalId = row?.hospitalId ?? null;

    return (await this.quietHoursZones([hospitalId])).get(hospitalId) ?? 'UTC';
  }

  /** The same for several hospitals at once; `null` is "no hospital". */
  async quietHoursZones(
    hospitalIds: readonly (string | null)[],
  ): Promise<ReadonlyMap<string | null, string>> {
    const wanted = [...new Set(hospitalIds)];
    const hospitals = await this.prisma.db.hospital.findMany({
      where: { id: { in: wanted.filter((id): id is string => id !== null) } },
      select: { id: true, timezone: true },
    });
    const setting = await this.prisma.db.platformSetting.findUnique({
      where: { key: 'localization' },
      select: { value: true },
    });
    const value: unknown = setting?.value;
    const platform =
      typeof value === 'object' && value !== null
        ? (value as Record<string, unknown>)['timezone']
        : undefined;
    const byId = new Map(hospitals.map((row) => [row.id, row.timezone]));

    return new Map(
      wanted.map((id) => [id, usableTimeZone(id === null ? undefined : byId.get(id), platform)]),
    );
  }

  /** `appointments.public_id` → `appointments.id`, for the deep link. */
  async appointmentRowId(publicId: string): Promise<string | null> {
    const row = await this.prisma.db.appointment.findUnique({
      where: { publicId },
      select: { id: true },
    });

    return row?.id ?? null;
  }

  /**
   * Every active administrator.
   *
   * The role code is **`admin`**, not `administrator` — that is what
   * `prisma/seed/permissions.ts` seeds and what every other lookup in
   * the codebase uses. The longer spelling is the *label* the UI shows,
   * and a query written against it silently returns nobody: the fan-out
   * would then drop every administrator notification without failing.
   *
   * Active only: a suspended or locked account cannot sign in to read
   * the feed, and filling it would leave unread counts nobody can clear.
   */
  async administrators(): Promise<readonly string[]> {
    const rows = await this.prisma.db.user.findMany({
      where: { status: 'ACTIVE', role: { code: 'admin' } },
      select: { id: true },
    });

    return rows.map((row) => row.id);
  }

  /**
   * The administrators who may act on something that belongs to one
   * hospital: that hospital's Hospital Admin(s) and the Platform Admins
   * (OD-07: a Hospital Admin is confined to their own hospital). A Hospital
   * Admin of another hospital is not told about a row they cannot open.
   * With no hospital (a legacy, unattributed row — #17) only Platform Admins.
   */
  async administratorsFor(hospitalId: string | null): Promise<readonly string[]> {
    const rows = await this.prisma.db.user.findMany({
      where: {
        status: 'ACTIVE',
        role: { code: 'admin' },
        OR: [
          { platformAdminGrants: { some: { revokedAt: null } } },
          ...(hospitalId === null
            ? []
            : [
                {
                  hospitalRoleAssignments: {
                    some: { hospitalId, revokedAt: null, role: { is: { code: 'admin' } } },
                  },
                },
              ]),
        ],
      },
      select: { id: true },
    });

    return rows.map((row) => row.id);
  }

  /**
   * D7: the reception accounts who may answer a reschedule request about
   * this appointment — active affiliation at the appointment's hospital,
   * and only while the appointment's doctor is currently employed there
   * (the same scope the clinic's queue applies, D6). Resolved from the
   * appointment row, never from the event payload. Role and capability are
   * the caller's to confirm (`appointments.manageOwn`, effective).
   *
   * With `doctorLeft` also once the doctor is not employed there any more: for
   * those who assign another one, which the clinic's oversight allows then.
   */
  async receptionCandidatesFor(
    appointmentPublicId: string,
    { doctorLeft = false }: { readonly doctorLeft?: boolean } = {},
  ): Promise<readonly string[]> {
    const appointment = await this.prisma.db.appointment.findFirst({
      where: { publicId: appointmentPublicId, deletedAt: null },
      select: { hospitalId: true, doctorEmploymentId: true },
    });
    if (appointment?.hospitalId == null) return [];

    if (!doctorLeft) {
      if (appointment.doctorEmploymentId === null) return [];
      const employment = await this.prisma.db.doctorEmployment.findFirst({
        where: { id: appointment.doctorEmploymentId, hospitalId: appointment.hospitalId, endedAt: null },
        select: { id: true },
      });
      if (employment === null) return [];
    }

    return this.receptionAt(appointment.hospitalId);
  }

  /** The active reception accounts of a hospital in service. */
  async receptionAt(hospitalId: string): Promise<readonly string[]> {
    const rows = await this.prisma.db.hospitalStaffAffiliation.findMany({
      where: {
        hospitalId,
        endedAt: null,
        hospital: { is: { status: 'ACTIVE', deletedAt: null } },
        staff: {
          is: {
            deletedAt: null,
            user: { is: { status: 'ACTIVE', role: { code: 'reception' } } },
          },
        },
      },
      select: { staff: { select: { userId: true } } },
    });

    return rows.flatMap((row) => (row.staff.userId === null ? [] : [row.staff.userId]));
  }

  /** An employment that has ended. Null for one that has not: nobody left. */
  async endedEmployment(id: string): Promise<{
    readonly id: string;
    readonly doctorId: string;
    readonly hospitalId: string;
    readonly doctorName: string;
  } | null> {
    const row = await this.prisma.db.doctorEmployment.findFirst({
      where: { id, endedAt: { not: null } },
      select: { id: true, doctorId: true, hospitalId: true, doctor: { select: { user: { select: { displayName: true } } } } },
    });
    return row === null
      ? null
      : { id: row.id, doctorId: row.doctorId, hospitalId: row.hospitalId, doctorName: row.doctor.user.displayName };
  }

  /**
   * Every unfinished appointment still with a doctor under an employment that
   * ended, earliest first. One without an employment on it is the doctor's at
   * that hospital; one under a later employment there is not left behind.
   */
  appointmentsLeftBy(employment: { readonly id: string; readonly doctorId: string; readonly hospitalId: string }) {
    return this.prisma.db.appointment.findMany({
      where: {
        hospitalId: employment.hospitalId,
        doctorId: employment.doctorId,
        OR: [{ doctorEmploymentId: employment.id }, { doctorEmploymentId: null }],
        deletedAt: null,
        status: { notIn: ['COMPLETED', 'CANCELLED', 'NO_SHOW'] },
      },
      orderBy: [{ startsAt: 'asc' }, { publicId: 'asc' }],
      select: { publicId: true, startsAt: true, endsAt: true, status: true },
    });
  }

  /**
   * The active Hospital Admins of the appointment's own hospital (#449, N1).
   * No Platform Admin: a Platform Admin cannot open a hospital's appointments.
   */
  async hospitalAdministratorsFor(appointmentPublicId: string): Promise<readonly string[]> {
    const appointment = await this.prisma.db.appointment.findFirst({
      where: { publicId: appointmentPublicId, deletedAt: null },
      select: { hospitalId: true },
    });
    if (appointment?.hospitalId == null) return [];

    const rows = await this.prisma.db.user.findMany({
      where: {
        status: 'ACTIVE',
        role: { code: 'admin' },
        hospitalRoleAssignments: {
          some: {
            hospitalId: appointment.hospitalId,
            hospital: { is: { status: 'ACTIVE', deletedAt: null } },
            revokedAt: null,
            role: { is: { code: 'admin' } },
          },
        },
      },
      select: { id: true },
    });

    return rows.map((row) => row.id);
  }

  /** The hospital a medical record belongs to (`null` if none, or no such record). */
  async recordHospital(publicId: string): Promise<string | null> {
    const row = await this.prisma.db.medicalRecord.findFirst({
      where: { publicId },
      select: { hospitalId: true },
    });

    return row?.hospitalId ?? null;
  }
}
