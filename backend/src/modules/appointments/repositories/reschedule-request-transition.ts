/**
 * pending → superseded, with the patient's notice (ADR-061 §2 item 4, #75).
 *
 * Every write that retires a PENDING reschedule request without an answer —
 * the 48-hour expiry (D7) and every supersession — goes through here, so the
 * patient is told exactly once per request:
 *
 *  - the candidate rows are locked (`FOR UPDATE`) while still `pending`, and
 *    only those are updated and announced, so a row another writer already
 *    moved (approve, reject, withdraw, a concurrent sweep) is neither
 *    overwritten nor announced;
 *  - the event is written in the same transaction as the update, and its
 *    `dedupeKey` is per request and topic, so a repeated run adds nothing;
 *  - the payload is built from the rows just locked — the appointment's and
 *    patient's public ids — and carries no request note, reason or any
 *    other free text.
 *
 * A request whose appointment is **cancelled** is recorded under its own
 * topic, which notifies nobody (#265 Q3/Q4, owner decision 2026-12-23): the
 * patient either cancelled it themselves or receives the cancellation notice.
 * The status is read here, in the caller's transaction, so every cancellation
 * path is covered, and so is a request that was filed while one committed.
 *
 * In-app only. The push channel has no adapter yet (#82); when it does, the
 * same rule routes there with no change here.
 */

import type { Prisma } from '../../../generated/prisma/client';
import type { OutboxPort } from '../../../shared/outbox';

export type RescheduleRequestTransitionTopic =
  | 'appointment.reschedule_request.expired'
  | 'appointment.reschedule_request.superseded';

const CLOSED_BY_CANCELLATION = 'appointment.reschedule_request.closed_by_cancellation';

export async function transitionPendingRequests(
  tx: Prisma.TransactionClient,
  outbox: OutboxPort,
  where: Prisma.AppointmentRescheduleRequestWhereInput,
  data: Prisma.AppointmentRescheduleRequestUpdateManyMutationInput,
  topic: RescheduleRequestTransitionTopic,
): Promise<number> {
  const candidates = await tx.appointmentRescheduleRequest.findMany({
    where: { AND: [where, { status: 'pending' }] },
    select: { id: true },
  });
  if (candidates.length === 0) return 0;

  const locked = await tx.$queryRaw<{ id: string }[]>`
    SELECT id::text AS id FROM appointment_reschedule_requests
     WHERE id = ANY(${candidates.map((row) => row.id)}::uuid[]) AND status = 'pending'
     ORDER BY id FOR UPDATE`;
  if (locked.length === 0) return 0;
  const ids = locked.map((row) => row.id);

  const updated = await tx.appointmentRescheduleRequest.updateMany({
    where: { id: { in: ids }, status: 'pending' },
    data,
  });

  const rows = await tx.appointmentRescheduleRequest.findMany({
    where: { id: { in: ids } },
    select: { id: true, appointment: { select: { publicId: true, status: true, patient: { select: { publicId: true } } } } },
  });
  for (const row of rows) {
    const published = row.appointment.status === 'CANCELLED' ? CLOSED_BY_CANCELLATION : topic;
    await outbox.publishWithin(tx, {
      topic: published,
      payload: {
        appointmentId: row.appointment.publicId,
        patientId: row.appointment.patient.publicId,
        requestId: row.id,
      },
      dedupeKey: `${published}:${row.id}`,
    });
  }
  return updated.count;
}
