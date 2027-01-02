/**
 * The one notice reception gets when a doctor leaves a hospital (owner
 * decision, 2 January 2027): how many appointments still have that doctor, and
 * each of them by its reference, its time and its status. Not one notice per
 * appointment.
 *
 * ## Why none is missed
 *
 * The event commits with the end of the employment (`HospitalStaffingRepository`),
 * and the list is read when the notice is written. Every booking locks the
 * employment and is refused once it has ended, so none can be added after that.
 * Every appointment that is not finished is listed, also one whose time has
 * passed, and also one without an employment on it. The list is never cut; only
 * a push message is, which opens the notice.
 *
 * It names no patient: the notice goes out by email too.
 *
 * It goes to the reception that can assign another doctor and, when there is
 * none, to the Hospital Admins. When nobody can act the event fails, is tried
 * again and ends as a dead letter that operations are alerted to.
 */

import { Injectable } from '@nestjs/common';

import type { AppointmentStatus } from '../../../generated/prisma/enums';
import { TransactionalAuditWriter } from '../../../shared/audit';
import { PermissionResolver } from '../../../shared/authz';
import { CriticalLabRecipientRepository } from '../repositories/critical-lab-recipient.repository';
import { NotificationRecipientRepository } from '../repositories/notification-recipient.repository';
import { usableTimeZone } from './channel-selection';
import { localMinute } from './local-minute';
import { NOBODY_TO_TELL, type Routing } from './routing';

export interface LeftAppointment {
  readonly publicId: string;
  readonly startsAt: Date;
  readonly endsAt: Date | null;
  readonly status: AppointmentStatus;
}

@Injectable()
export class DoctorDepartureService {
  constructor(
    private readonly recipients: NotificationRecipientRepository,
    private readonly hospitals: CriticalLabRecipientRepository,
    private readonly permissions: PermissionResolver,
    private readonly audit: TransactionalAuditWriter,
  ) {}

  async route(employmentId: string | null, now: Date = new Date()): Promise<Routing> {
    const left = employmentId === null ? null : await this.recipients.endedEmployment(employmentId);
    const hospital = left === null ? null : await this.hospitals.hospital(left.hospitalId);
    if (left === null || hospital === null) throw new Error('The event names no employment that has ended');

    const appointments = await this.recipients.appointmentsLeftBy(left);
    if (appointments.length === 0) return NOBODY_TO_TELL;
    const desk = await this.deskAt(hospital.id);
    if (desk.length === 0) throw new Error('A doctor has left appointments, and nobody can assign another doctor');

    const body = departureBody(left.doctorName, appointments, usableTimeZone(hospital.timeZone), now);
    return {
      targets: desk.map((userId) => ({
        userId,
        patientId: null,
        labOrderId: null,
        appointmentId: null,
        hospitalId: hospital.id,
        notice: { body },
      })),
      record: (tx) =>
        this.audit.recordWithin(tx, {
          action: 'hospital.doctor_departure_notified',
          actor: { userId: null, role: null },
          entityType: 'hospital',
          entityId: hospital.publicId,
          hospitalId: hospital.id,
          metadata: { doctorId: left.doctorId, appointments: appointments.length, recipients: desk.join(',') },
        }),
    };
  }

  /** As the audience `handover-desk`, for a hospital instead of one appointment. */
  private async deskAt(hospitalId: string): Promise<readonly string[]> {
    const reception: string[] = [];
    for (const userId of await this.recipients.receptionAt(hospitalId)) {
      if (await this.permissions.can({ userId, roleCode: 'reception' }, 'appointments.reassign')) reception.push(userId);
    }
    return reception.length > 0
      ? reception
      : ((await this.hospitals.hospitalAdministrators([hospitalId])).get(hospitalId) ?? []);
  }
}

export function departureBody(
  doctorName: string,
  appointments: readonly LeftAppointment[],
  timeZone: string,
  now: Date,
): string {
  const isPast = ({ startsAt, endsAt }: LeftAppointment) => (endsAt ?? startsAt) <= now;
  const list = (rows: readonly LeftAppointment[]) =>
    rows.map(
      ({ publicId, startsAt, status }, index) =>
        `${String(index + 1)}. ${publicId} · ${localMinute(startsAt, timeZone)} · ${status.toLowerCase().replaceAll('_', ' ')}`,
    );
  const ahead = appointments.filter((row) => !isPast(row));
  const past = appointments.filter(isPast);
  const total = appointments.length;

  return [
    `${doctorName} no longer works at your hospital. ${String(total)} ${total === 1 ? 'appointment still has' : 'appointments still have'} this doctor.`,
    ...(ahead.length === 0
      ? []
      : [`To come (${String(ahead.length)}): assign another doctor to each, or cancel it.`, ...list(ahead)]),
    ...(past.length === 0 ? [] : [`Time passed, never closed (${String(past.length)}): check each.`, ...list(past)]),
    `Times are in ${timeZone}. Search the appointments for a reference to open it.`,
  ].join('\n');
}
