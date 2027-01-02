/**
 * Channel workers — RM M19.5.
 *
 * > ✅ Verify: mailhog receives an email for an email-enabled category;
 * > a delivery row records per-channel status.
 *
 * M19.2 decided *whether* each channel should carry a notification and
 * wrote one `notification_deliveries` row per channel — `pending` for
 * the channels that should go out, `skipped` with a reason for the ones
 * a preference or quiet hours suppressed. This is the other half: it
 * takes the `pending` rows and actually sends them.
 *
 * ## Only email has a provider, and the others say so
 *
 * Push has a port since M41.2 (`shared/push`, `deliverPush` below), bound
 * to an unconfigured provider until one is chosen; until then it behaves
 * as the stubs do.
 *
 * The milestone asks for "email (SMTP from platform slice), SMS stub,
 * push stub". A stub that marked its rows `sent` would be a lie an
 * administrator could not detect; one that marked them `failed` would
 * read as a relay problem to go and fix. So an unprovisioned channel is
 * `skipped` with the reason `no-provider` — the same status a deliberate
 * suppression uses, because it *is* one, distinguished by the reason
 * string rather than by a status the vocabulary does not have.
 *
 * `in-app` needs no provider at all: the notification row **is** the
 * in-app delivery, so it is marked `sent` the moment it is considered.
 *
 * ## Claiming, again, is the concurrency story
 *
 * Same shape as M19.2's event claim: rows are taken with `FOR UPDATE
 * SKIP LOCKED` and flipped out of `pending` in the same statement, so
 * two instances cannot both send one email. `notification_deliveries`
 * carries `@@unique([notificationId, channel])`, which is the backstop —
 * there can only ever be one row per channel to claim.
 *
 * One row at a time: claim, send, record, then the next. A claim spends one
 * of the row's five attempts, so a row the run never reaches must not be
 * claimed: a batch claimed at once lost an attempt from every email in it
 * when a slow relay used up the job's time.
 */

import { Inject, Injectable, Logger } from '@nestjs/common';

import { NotificationChannel, UserStatus } from '../../../generated/prisma/enums';
import { AUDIT_DISPATCHER, type AuditDispatcher } from '../../../shared/audit';
import { PrismaService } from '../../../shared/database';
import { MAILER, type Mailer, SEND_LIMITS } from '../../../shared/mail';
import {
  ACCOUNT_INACTIVE,
  APPOINTMENT_REASSIGNED,
  ASSIGNMENT_ENDED,
  ESCALATION_TITLE,
  LEFT_HOSPITAL,
} from '../repositories/critical-lab-recipient.repository';
import { NotificationRecipientRepository } from '../repositories/notification-recipient.repository';

import { DEFAULT_PREFERENCES, QUIET_HOURS, selectChannels } from './channel-selection';

import { PUSH_PROVIDER, type PushOutcome, type PushProvider } from '../../../shared/push';

export interface DeliveryRunResult {
  readonly claimed: number;
  readonly sent: number;
  readonly failed: number;
  readonly skipped: number;
  /** Failures returned to `pending` for another attempt (NOT-01). */
  readonly retried: number;
}

/**
 * The claim is raw SQL, so `channel` arrives as the **column's** value —
 * `inApp`, not `IN_APP`. `$queryRaw` does not map enums back the way the
 * query builder does, and comparing the member name against it is a bug
 * that type-checks: every channel would fall through to the stub branch
 * and every email would go unsent while the run reported success.
 */
type ChannelColumnValue = 'email' | 'sms' | 'push' | 'desktop' | 'inApp';

interface ClaimedDelivery {
  readonly id: string;
  readonly channel: ChannelColumnValue;
  readonly title: string;
  readonly body: string;
  readonly email: string | null;
  readonly recipientId: string;
  /** Deleted, deactivated or suspended. A locked account still belongs to its person. */
  readonly accountClosed: boolean;
  /**
   * A hospital's notice to a colleague who no longer works there; one about no
   * patient (the daily summary, a reported record issue), to somebody who no
   * longer administers it (ADR-065).
   */
  readonly leftHospital: boolean;
  /**
   * A critical result to a doctor who no longer treats the patient at the
   * hospital of the order (D-065-05). Not the one that asks a Hospital Admin
   * for a doctor, and not a patient's own notice.
   */
  readonly assignmentEnded: boolean;
  /**
   * An appointment's notice to a doctor, of an appointment that is another
   * doctor's by now. Not to the patient, nor to whoever assigns the doctors.
   */
  readonly reassigned: boolean;
  /** A critical notice: an email that is given up needs somebody now. */
  readonly critical: boolean;
  readonly attempts: number;
}

/**
 * `Record<…>` keyed by the enum member, so a channel added to the schema
 * without a column value here stops the build rather than silently
 * becoming an unrecognised string at runtime.
 */
const COLUMN_VALUE: Record<NotificationChannel, ChannelColumnValue> = {
  EMAIL: 'email',
  SMS: 'sms',
  PUSH: 'push',
  DESKTOP: 'desktop',
  IN_APP: 'inApp',
};

/** The most rows one run takes, claimed one by one. */
const BATCH = 50;
/** `timeoutMs` of `notifications.delivery-run`. */
export const DELIVERY_JOB_TIMEOUT_MS = 120_000;
/**
 * How long after its start a run may claim another row (85 s). The rest of the
 * job's time is for the send in hand: 30 s, after which `SmtpMailer` gives up
 * on a relay that has not taken the message, and 5 s to record the outcome.
 *
 * It does not cover the longest send. Once the relay has the message, its
 * answer may take another 120 s, which is as long as the whole job. A send cut
 * off there was tried, so it keeps its attempt; its row stays `sending` and is
 * sent again after the lease, even if the relay had accepted it.
 */
export const DELIVERY_CLAIM_WINDOW_MS = DELIVERY_JOB_TIMEOUT_MS - SEND_LIMITS.beforeHandoverMs - 5_000;
/** Held emails looked at per read by `releaseAfterQuietHours`. */
const HELD_PAGE = 500;

/**
 * NOT-01 — crash recovery and retry, on the columns the table already has
 * (`status`, `attempts`, `last_attempt_at`; no `next_attempt_at` exists).
 *
 * - A row in `sending` whose `last_attempt_at` (stamped by the claim) is
 *   older than the lease belongs to a worker that died; it is re-claimed.
 *   The lease must exceed the longest legitimate send (job timeout is
 *   120 s), or a slow-but-alive worker would be raced by a second one.
 *   Delivery is therefore at-least-once across a crash that lands between
 *   the relay accepting a message and `finish` recording it.
 * - A failed email goes back to `pending` and is re-claimed once
 *   `last_attempt_at + backoff(attempts)` has passed — the "next attempt
 *   time" is derived, not stored. After `MAX_ATTEMPTS` the row is
 *   terminal `failed`.
 */
export const DELIVERY_LEASE_SECONDS = 10 * 60;
export const DELIVERY_MAX_ATTEMPTS = 5;
export const DELIVERY_BACKOFF_BASE_SECONDS = 30;
export const DELIVERY_BACKOFF_CAP_SECONDS = 30 * 60;

@Injectable()
export class NotificationDeliveryService {
  private readonly logger = new Logger('NotificationDelivery');

  constructor(
    private readonly prisma: PrismaService,
    @Inject(MAILER) private readonly mailer: Mailer,
    @Inject(PUSH_PROVIDER) private readonly push: PushProvider,
    private readonly recipients: NotificationRecipientRepository,
    @Inject(AUDIT_DISPATCHER) private readonly audit: AuditDispatcher,
  ) {}

  /**
   * One delivery at a time until `limit`, an empty queue, `signal` (the job's
   * timeout) or the end of the claim window. A row is tried at most once per
   * run: otherwise the oldest failing email would be due again, its backoff
   * over, before the emails behind it had been tried.
   */
  async run(
    limit: number = BATCH,
    signal?: AbortSignal,
    claimWindowMs: number = DELIVERY_CLAIM_WINDOW_MS,
  ): Promise<DeliveryRunResult> {
    const claimUntil = Date.now() + claimWindowMs;
    await this.failExhaustedClaims();
    await this.releaseAfterQuietHours();

    const tried: string[] = [];
    let sent = 0;
    let failed = 0;
    let skipped = 0;
    let retried = 0;

    while (tried.length < limit && Date.now() < claimUntil && !isAborted(signal)) {
      const delivery = await this.claimNext(tried);
      // Aborted during the claim: the outcome of a send could not be recorded.
      if (delivery === null || isAborted(signal)) break;
      tried.push(delivery.id);

      const outcome = await this.deliver(delivery);

      if (outcome === 'sent') sent += 1;
      else if (outcome === 'failed') failed += 1;
      else if (outcome === 'retry') retried += 1;
      else skipped += 1;
    }

    return { claimed: tried.length, sent, failed, skipped, retried };
  }

  /**
   * Emails held by quiet hours (#480): `pending` with the reason
   * `quiet-hours`, which the claim leaves alone. The same decision as at the
   * fan-out is taken again for each: still quiet, it stays; the window has
   * ended, it is released to the claim; email or the category was switched
   * off meanwhile, it is skipped with that reason, and so it is when the
   * account was closed or suspended while it waited. A locked account (too many
   * wrong passwords) still belongs to its person. Nothing here is a send.
   *
   * Every held row is read, a page at a time: the oldest may belong to people
   * whose window is still open, and must not hide the ones that are due.
   * Two workers doing this at once write the same thing.
   */
  async releaseAfterQuietHours(now: Date = new Date()): Promise<{ released: number; skipped: number }> {
    let released = 0;
    let skipped = 0;
    let after: string | undefined;

    for (;;) {
      const held = await this.prisma.db.notificationDelivery.findMany({
        where: {
          channel: NotificationChannel.EMAIL,
          status: 'pending',
          error: QUIET_HOURS,
          ...(after === undefined ? {} : { id: { gt: after } }),
        },
        orderBy: { id: 'asc' },
        take: HELD_PAGE,
        select: {
          id: true,
          notification: {
            select: {
              category: true,
              priority: true,
              hospitalId: true,
              recipient: { select: { notificationPrefs: true, status: true, deletedAt: true } },
            },
          },
        },
      });
      if (held.length === 0) break;
      after = held.at(-1)?.id;

      const zones = await this.recipients.quietHoursZones(
        held.map((row) => row.notification.hospitalId),
      );
      const outcomes = new Map<string | null, string[]>();
      for (const { id, notification } of held) {
        const { status, deletedAt } = notification.recipient;
        if (deletedAt !== null || status === UserStatus.INACTIVE || status === UserStatus.SUSPENDED) {
          outcomes.set(ACCOUNT_INACTIVE, [...(outcomes.get(ACCOUNT_INACTIVE) ?? []), id]);
          continue;
        }
        const email = selectChannels({
          prefs: notification.recipient.notificationPrefs ?? DEFAULT_PREFERENCES,
          category: notification.category,
          priority: notification.priority,
          // A safety-critical notice is never held.
          safetyCritical: false,
          now,
          timeZone: zones.get(notification.hospitalId) ?? 'UTC',
        }).find((decision) => decision.channel === NotificationChannel.EMAIL);
        if (email === undefined || email.reason === QUIET_HOURS) continue;
        outcomes.set(email.reason, [...(outcomes.get(email.reason) ?? []), id]);
      }

      for (const [reason, ids] of outcomes) {
        const { count } = await this.prisma.db.notificationDelivery.updateMany({
          where: { id: { in: ids }, status: 'pending', error: QUIET_HOURS },
          data: reason === null ? { error: null } : { status: 'skipped', error: reason },
        });
        if (reason === null) released += count;
        else skipped += count;
      }
      if (held.length < HELD_PAGE) break;
    }

    return { released, skipped };
  }

  /**
   * A `sending` row whose lease expired and which has already used every
   * attempt is terminal: re-sending it forever after repeated crashes is
   * the unbounded retry the cap exists to stop. Same SKIP LOCKED shape
   * as the claim, so two instances do not both touch it.
   */
  private async failExhaustedClaims(): Promise<void> {
    const lost = await this.prisma.$queryRaw<{ id: string; channel: ChannelColumnValue; critical: boolean }[]>`
      UPDATE notification_deliveries AS d
      SET status = 'failed',
          error = 'lease-expired',
          updated_at = now()
      FROM (
        SELECT id
        FROM notification_deliveries
        WHERE status = 'sending'
          AND last_attempt_at < now() - make_interval(secs => ${DELIVERY_LEASE_SECONDS}::double precision)
          AND attempts >= ${DELIVERY_MAX_ATTEMPTS}
        FOR UPDATE SKIP LOCKED
      ) AS stale, notifications AS n
      WHERE d.id = stale.id AND n.id = d.notification_id
      RETURNING d.id, d.channel, (n.priority = 'critical') AS critical
    `;
    for (const { id, channel, critical } of lost) {
      if (channel === COLUMN_VALUE[NotificationChannel.EMAIL]) await this.givenUp(id, critical);
    }
  }

  /**
   * Nothing sends this email again. The notice in the application stays, and
   * for a critical result so does the reminder of ADR-065, but neither reaches
   * somebody who is not in Medora: an operator has to know (`alert`), and the
   * audit trail keeps which one it was after the logs are gone.
   */
  private async givenUp(deliveryId: string, critical: boolean): Promise<void> {
    if (critical) {
      this.logger.error(
        { deliveryId, critical, alert: 'notification-email-critical-given-up' },
        'CRITICAL notification email given up after its maximum attempts',
      );
      // The row is final already: a failed read must not cost it its entry, nor
      // the ones after it theirs.
      const row = await this.prisma.db.notificationDelivery
        .findUnique({
          where: { id: deliveryId },
          select: {
            notification: { select: { hospitalId: true, recipientId: true, labOrder: { select: { publicId: true } } } },
          },
        })
        .catch(() => null);
      await this.audit.record({
        action: 'notification.critical_email_given_up',
        actor: { userId: null, role: null },
        entityType: 'notification_delivery',
        entityId: deliveryId,
        hospitalId: row?.notification.hospitalId ?? null,
        metadata: {
          recipientUserId: row?.notification.recipientId ?? null,
          labOrderId: row?.notification.labOrder?.publicId ?? null,
        },
      });
      return;
    }
    this.logger.warn(
      { deliveryId, critical, alert: 'notification-email-given-up' },
      'Notification email given up after its maximum attempts',
    );
  }

  /**
   * Claims the next row that is due and moves it out of `pending` in one
   * statement, joining the notification and the recipient so the worker
   * needs no further query to send it. `exclude` holds the rows this run
   * already tried.
   *
   * Critical notices first, then the oldest. When quiet hours end, many held
   * emails become due together and are older than a critical result raised
   * now; by age alone it would wait for all of them.
   */
  private async claimNext(exclude: readonly string[]): Promise<ClaimedDelivery | null> {
    const rows = await this.prisma.$queryRaw<ClaimedDelivery[]>`
      WITH claimed AS (
        SELECT d.id
        FROM notification_deliveries AS d
        JOIN notifications AS n ON n.id = d.notification_id
        WHERE NOT (d.id = ANY(${[...exclude]}::uuid[]))
          AND ((
            d.status = 'pending'
            AND d.error IS DISTINCT FROM ${QUIET_HOURS}
            AND (
              d.attempts = 0
              OR d.last_attempt_at IS NULL
              OR d.last_attempt_at + make_interval(
                   secs => LEAST(
                     ${DELIVERY_BACKOFF_CAP_SECONDS}::double precision,
                     ${DELIVERY_BACKOFF_BASE_SECONDS}::double precision * power(2, d.attempts - 1)
                   )
                 ) <= now()
            )
          )
          OR (
            d.status = 'sending'
            AND d.last_attempt_at < now() - make_interval(secs => ${DELIVERY_LEASE_SECONDS}::double precision)
            AND d.attempts < ${DELIVERY_MAX_ATTEMPTS}
          ))
        ORDER BY (n.priority = 'critical') DESC, d.created_at
        FOR UPDATE OF d SKIP LOCKED
        LIMIT 1
      ),
      taken AS (
        UPDATE notification_deliveries AS d
        SET status = 'sending',
            attempts = d.attempts + 1,
            last_attempt_at = now()
        FROM claimed
        WHERE d.id = claimed.id
        RETURNING d.id, d.channel, d.notification_id, d.attempts
      )
      SELECT taken.id,
             taken.channel,
             n.title,
             n.body,
             u.email,
             u.id AS "recipientId",
             (n.priority = 'critical') AS critical,
             (u.deleted_at IS NOT NULL OR u.status IN ('inactive', 'suspended')) AS "accountClosed",
             (n.hospital_id IS NOT NULL AND CASE WHEN n.patient_id IS NULL
              THEN NOT EXISTS (SELECT 1 FROM hospital_role_assignments w JOIN roles r ON r.id = w.role_id
                                WHERE w.user_id = u.id AND w.hospital_id = n.hospital_id AND w.revoked_at IS NULL
                                  AND r.code = 'admin')
              -- About appointments it is the reception's as well (doctor-departure.service.ts).
              AND NOT (n.category = 'appointments' AND EXISTS (
                    SELECT 1 FROM staff_members s JOIN hospital_staff_affiliations w ON w.staff_id = s.id
                     WHERE s.user_id = u.id AND s.deleted_at IS NULL AND w.hospital_id = n.hospital_id AND w.ended_at IS NULL))
              ELSE NOT EXISTS (SELECT 1 FROM patients p WHERE p.id = n.patient_id AND p.user_id = u.id)
              AND NOT EXISTS (SELECT 1 FROM doctors s JOIN doctor_employments w ON w.doctor_id = s.id
                               WHERE s.user_id = u.id AND s.deleted_at IS NULL AND w.hospital_id = n.hospital_id AND w.ended_at IS NULL)
              AND NOT EXISTS (SELECT 1 FROM staff_members s JOIN hospital_staff_affiliations w ON w.staff_id = s.id
                               WHERE s.user_id = u.id AND s.deleted_at IS NULL AND w.hospital_id = n.hospital_id AND w.ended_at IS NULL)
              AND NOT EXISTS (SELECT 1 FROM hospital_role_assignments w
                               WHERE w.user_id = u.id AND w.hospital_id = n.hospital_id AND w.revoked_at IS NULL)
              END) AS "leftHospital",
             (n.priority = 'critical' AND n.lab_order_id IS NOT NULL AND n.hospital_id IS NOT NULL
              AND n.title <> ${ESCALATION_TITLE}
              AND NOT EXISTS (SELECT 1 FROM patients p WHERE p.id = n.patient_id AND p.user_id = u.id)
              AND NOT EXISTS (SELECT 1 FROM patient_doctor_assignments a JOIN doctors s ON s.id = a.doctor_id
                               WHERE s.user_id = u.id AND a.patient_id = n.patient_id AND a.hospital_id = n.hospital_id
                                 AND a.revoked_at IS NULL)) AS "assignmentEnded",
             (EXISTS (SELECT 1 FROM appointments a JOIN doctors s ON s.user_id = u.id
                       WHERE a.id = n.appointment_id AND a.doctor_id <> s.id)
              AND NOT EXISTS (SELECT 1 FROM patients p WHERE p.id = n.patient_id AND p.user_id = u.id)
              AND NOT EXISTS (SELECT 1 FROM hospital_role_assignments w
                               WHERE w.user_id = u.id AND w.hospital_id = n.hospital_id AND w.revoked_at IS NULL)) AS reassigned,
             taken.attempts
      FROM taken
      JOIN notifications n ON n.id = taken.notification_id
      JOIN users u ON u.id = n.recipient_id
    `;

    return rows[0] ?? null;
  }

  private async deliver(delivery: ClaimedDelivery): Promise<'sent' | 'failed' | 'skipped' | 'retry'> {
    if (delivery.channel === COLUMN_VALUE[NotificationChannel.IN_APP]) {
      // The notification row **is** the in-app delivery, so this is the
      // one channel that can honestly claim `delivered` rather than
      // `sent`: there is no provider between us and the feed, and the
      // `delivered_at IS NOT NULL ⟺ status = 'delivered'` CHECK is
      // satisfied because the row really has arrived.
      await this.finish(delivery, 'delivered', null, null);

      return 'sent';
    }

    // Read with the claim, so it holds for a first try, a retry and a row taken
    // over after a crash, as it does for a held email. The notice stays in the
    // feed; nothing leaves the platform for a closed or suspended account.
    if (delivery.accountClosed) {
      await this.finish(delivery, 'skipped', ACCOUNT_INACTIVE, null);

      return 'skipped';
    }

    // Somebody who left between the fan-out and this send. For a critical
    // result `CriticalLabRoutingService.reraise` finds who should have it now.
    if (delivery.leftHospital) {
      await this.finish(delivery, 'skipped', LEFT_HOSPITAL, null);

      return 'skipped';
    }

    // Likewise somebody who works there and no longer treats the patient: the
    // end of the assignment raised the open results for whoever does.
    if (delivery.assignmentEnded) {
      await this.finish(delivery, 'skipped', ASSIGNMENT_ENDED, null);

      return 'skipped';
    }

    // And a doctor who has handed the appointment over: the one who has it now
    // got a notice of their own.
    if (delivery.reassigned) {
      await this.finish(delivery, 'skipped', APPOINTMENT_REASSIGNED, null);

      return 'skipped';
    }

    if (delivery.channel === COLUMN_VALUE[NotificationChannel.EMAIL]) {
      if (delivery.email === null || delivery.email.length === 0) {
        await this.finish(delivery, 'skipped', 'no-address', null);

        return 'skipped';
      }

      const result = await this.mailer.trySend({
        to: delivery.email,
        subject: delivery.title,
        // The body carries identifiers only — M19.2 builds it from the
        // event payload, which is scalar and PHI-free by the outbox's
        // own contract. Nothing clinical reaches a mail relay here.
        text: `${delivery.body}\n\nOpen Medora to view this notification.`,
      });

      if (result.ok) {
        // `sent`, not `delivered`: the relay accepted the message, which
        // is not the same as the mailbox receiving it. Moving a row to
        // `delivered` needs a delivery report from the provider, and
        // `provider_ref` is stored here so that report can be matched
        // when a provider that sends one arrives.
        await this.finish(delivery, 'sent', null, result.providerRef ?? null);

        return 'sent';
      }

      // Transient until proven otherwise: the mailer reports no
      // permanent/temporary distinction, so every failure is retried with
      // backoff up to the cap, then becomes terminal.
      const error = result.error ?? 'send-failed';
      if (delivery.attempts < DELIVERY_MAX_ATTEMPTS) {
        await this.finish(delivery, 'pending', error, null);
        this.logger.warn(
          { deliveryId: delivery.id, attempts: delivery.attempts },
          'Email delivery failed; will retry',
        );

        return 'retry';
      }

      await this.finish(delivery, 'failed', error, null);
      await this.givenUp(delivery.id, delivery.critical);

      return 'failed';
    }

    if (delivery.channel === COLUMN_VALUE[NotificationChannel.PUSH]) {
      return this.deliverPush(delivery);
    }

    // SMS and desktop: RM M19.5 calls these stubs, and the platform SMS
    // slice is where a provider arrives. Saying `no-provider` is the
    // honest record of a deployment state.
    await this.finish(delivery, 'skipped', 'no-provider', null);

    return 'skipped';
  }

  /**
   * Push (M41.2), to every device of the recipient that registered a token.
   *
   * The provider is checked **first**, so a deployment with none records
   * `skipped / no-provider` exactly as it did before this channel had a
   * port. Then: no registered device is `skipped / no-device` (a
   * preference allowed push, nothing can receive it); otherwise one send
   * to all of them, `sent` if any device accepted. A token the provider
   * says is permanently invalid is cleared, so the next notification does
   * not try it again.
   */
  private async deliverPush(delivery: ClaimedDelivery): Promise<'sent' | 'failed' | 'skipped' | 'retry'> {
    if (!this.push.configured) {
      await this.finish(delivery, 'skipped', 'no-provider', null);
      return 'skipped';
    }

    const devices = await this.prisma.db.trustedDevice.findMany({
      where: { userId: delivery.recipientId, removedAt: null, pushToken: { not: null } },
      select: { pushToken: true, platform: true },
    });
    const targets = devices.flatMap((device) =>
      device.pushToken === null
        ? []
        : [{ token: device.pushToken, platform: device.platform.toLowerCase() }],
    );

    if (targets.length === 0) {
      await this.finish(delivery, 'skipped', 'no-device', null);
      return 'skipped';
    }

    let outcomes: readonly PushOutcome[];
    try {
      outcomes = await this.push.send(targets, { title: delivery.title, body: pushText(delivery.body) });
    } catch {
      await this.finish(delivery, 'failed', 'send-failed', null);
      this.logger.warn({ deliveryId: delivery.id }, 'Push delivery failed');
      return 'failed';
    }

    const invalid = outcomes.filter((outcome) => outcome.outcome === 'invalid-token');
    if (invalid.length > 0) {
      await this.prisma.db.trustedDevice.updateMany({
        where: { pushToken: { in: invalid.map((outcome) => outcome.token) } },
        data: { pushToken: null },
      });
    }

    const accepted = outcomes.find((outcome) => outcome.outcome === 'sent');
    if (accepted !== undefined) {
      // `sent`, not `delivered`, for the reason the email branch gives:
      // the provider accepted it, which is not a device receiving it.
      await this.finish(delivery, 'sent', null, accepted.providerRef ?? null);
      return 'sent';
    }

    await this.finish(
      delivery,
      'failed',
      invalid.length > 0 ? 'invalid-token' : 'send-failed',
      null,
    );
    return 'failed';
  }

  /**
   * `delivered_at` is written **only** for `delivered`, because the
   * schema's CHECK is an equivalence rather than an implication:
   * `(status = 'delivered') = (delivered_at IS NOT NULL)`. Stamping a
   * timestamp on a `sent` row is rejected by the database, and that is
   * the right rule — a time on a row whose arrival was never confirmed
   * would be a delivery receipt for something nobody acknowledged.
   *
   * Records the outcome of *this* claim only. The claim stamps `sending` and
   * increments `attempts`, so `(status = 'sending', attempts = claimed)` is
   * a fencing token: a worker that outlived its lease, whose row was
   * re-claimed by another worker, matches nothing here and cannot overwrite
   * the newer claim's outcome.
   */
  private async finish(
    delivery: Pick<ClaimedDelivery, 'id' | 'attempts'>,
    status: 'delivered' | 'sent' | 'failed' | 'skipped' | 'pending',
    error: string | null,
    providerRef: string | null,
  ): Promise<void> {
    const { count } = await this.prisma.db.notificationDelivery.updateMany({
      where: { id: delivery.id, status: 'sending', attempts: delivery.attempts },
      data: {
        status,
        ...(status === 'delivered' ? { deliveredAt: new Date() } : {}),
        error,
        providerRef,
      },
    });
    if (count === 1) return;

    // Nothing matched: a newer worker re-claimed the row and its outcome wins,
    // or the row was deleted during its own send. Either way there is nothing
    // to record, and the rows behind it still have to go out.
    this.logger.warn(
      { deliveryId: delivery.id },
      'Delivery outcome dropped: the claim was superseded or the row is gone',
    );
  }
}

/** A call, not a property read, so TypeScript does not carry the answer across an `await`. */
function isAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true;
}

/** The push services refuse a message over 4 KB. The notice it opens has the whole text. */
export function pushText(body: string): string {
  const characters = [...body];
  return characters.length <= 500 ? body : `${characters.slice(0, 499).join('')}…`;
}
