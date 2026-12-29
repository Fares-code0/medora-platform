import { AlertTriangle, History, Send, Stethoscope } from 'lucide-react';

import { Alert } from '@/components/feedback';
import { StatusBadge } from '@/components/patterns';
import { Badge, Button, Drawer } from '@/components/ui';
import { visitTypeLabel } from '@/features/shared-domain/visit-types';
import { translate, useT, type MessageKey, type TranslateFn } from '@/i18n';

import { oversightCapabilities } from './api/useOversightQueries';
import {
  ageInStateMs,
  DELIVERY_LABEL,
  DELIVERY_KIND,
  EVENT_LABEL,
  FLAG_LABEL,
  FLAG_VARIANT,
  flagsFor,
  formatAge,
  formatSlot,
  formatTimestamp,
  isTerminal,
  STATUS_LABEL,
  STATUS_KIND,
} from './oversight';
import type {
  LinkedComplaint,
  NotificationChannel,
  OversightAppointment,
} from './oversight.types';
import { PatientIdentity } from './PatientIdentity';

/**
 * Appointment detail (ADM-05 · UX §3.5, the P3 drawer).
 *
 * Three things the table cannot carry: the full transition history with an
 * actor against every line, the linked complaint if one exists, and
 * notification delivery *per party*. The last is deliberately separate from
 * the history — "we sent it" and "it arrived" are different claims, and an
 * administrator chasing a patient who says they were never told needs the
 * second one.
 *
 * Patient identifiers stay behind the ADM-10 gate here exactly as they do in
 * the table; opening a drawer is not a justification.
 */
const PARTY_LABEL_KEY: Record<string, MessageKey> = {
  patient: 'oversight.party.patient',
  doctor: 'oversight.party.doctor',
  'receiving-doctor': 'oversight.party.receivingDoctor',
};

/**
 * The patient's receipt already says "Patient · APT-2401"; don't say it twice.
 * The stored label is English, so its own word gives way to the translated one.
 */
function recipient(t: TranslateFn, party: string, recipientLabel: string): string {
  const key = PARTY_LABEL_KEY[party];
  if (key === undefined) return `${party} · ${recipientLabel}`;
  const stored = translate('en', key);
  return recipientLabel.startsWith(stored)
    ? t(key) + recipientLabel.slice(stored.length)
    : `${t(key)} · ${recipientLabel}`;
}

const ACTOR_ROLE_LABEL_KEY: Record<string, MessageKey> = {
  patient: 'oversight.party.patient',
  doctor: 'oversight.party.doctor',
  administrator: 'oversight.actor.administrator',
  system: 'oversight.actor.system',
};

/**
 * `Doctor · Dr. Khalil`, but just `Patient` when the actor is only known by
 * their role — the patient is never named on an audit line, so repeating the
 * word twice tells the reader nothing.
 */
function attribution(t: TranslateFn, role: string, actor: string): string {
  const key = ACTOR_ROLE_LABEL_KEY[role];
  const label = key === undefined ? role : t(key);
  const stored = key === undefined ? role : translate('en', key);
  return actor === stored || actor === '' ? label : `${label} · ${actor}`;
}

const CHANNEL_LABEL_KEY: Record<NotificationChannel, MessageKey> = {
  email: 'oversight.channel.email',
  sms: 'oversight.channel.sms',
  push: 'oversight.channel.push',
  'in-app': 'oversight.channel.inApp',
};

const COMPLAINT_STATUS_KEY: Record<LinkedComplaint['status'], MessageKey> = {
  open: 'oversight.complaint.status.open',
  'under-review': 'oversight.complaint.status.underReview',
  resolved: 'oversight.complaint.status.resolved',
};

export function AppointmentDetailDrawer({
  appointment,
  timeZone,
  onClose,
  onNudge,
  canNudgeNow,
}: {
  appointment: OversightAppointment | null;
  /** The hospital's zone, or `null` for this device's. */
  timeZone: string | null;
  onClose: () => void;
  onNudge: (appointment: OversightAppointment) => void;
  canNudgeNow: boolean;
}) {
  const t = useT();
  const now = Date.now();
  const flags = appointment === null ? [] : flagsFor(appointment, now);

  return (
    <Drawer
      open={appointment !== null}
      onClose={onClose}
      title={appointment === null ? t('route.appointment') : appointment.reference}
      size="lg"
      footer={
        appointment === null ? null : (
          <>
            <Button variant="secondary" onClick={onClose}>
              {t('ui.close')}
            </Button>
            {canNudgeNow ? (
              <Button leadingIcon={Send} onClick={() => onNudge(appointment)}>
                {oversightCapabilities.nudgeReaches === 'patient'
                  ? t('oversight.nudge.action')
                  : t('oversight.action.nudgeDoctor')}
              </Button>
            ) : null}
          </>
        )
      }
    >
      {appointment === null ? null : (
        <div className="flex flex-col gap-6">
          {/* ── Summary ─────────────────────────────────────────── */}
          <section className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <StatusBadge
                status={STATUS_KIND[appointment.status]}
                label={STATUS_LABEL[appointment.status]}
              />
              {flags.map((flag) => (
                <Badge key={flag} variant={FLAG_VARIANT[flag]} icon={AlertTriangle}>
                  {FLAG_LABEL[flag]}
                </Badge>
              ))}
            </div>

            <dl className="grid grid-cols-1 gap-x-6 gap-y-3 sm:grid-cols-2">
              <Fact label={t('appointments.card.when')}>
                {formatSlot(appointment.startsAt, timeZone)} ·{' '}
                {t('oversight.age.minutes', { count: appointment.durationMin })}
              </Fact>
              <Fact label={t('appointmentDetail.doctor')}>{appointment.doctorName}</Fact>
              <Fact label={t('appointments.card.type')}>
                {visitTypeLabel(t, appointment.visitType)} · {appointment.department}
              </Fact>
              <Fact
                label={t(
                  isTerminal(appointment.status) ? 'oversight.detail.closed' : 'oversight.column.age',
                )}
              >
                {isTerminal(appointment.status)
                  ? t('oversight.age.ago', { age: formatAge(ageInStateMs(appointment, now)) })
                  : formatAge(ageInStateMs(appointment, now))}
              </Fact>
              <Fact label={t('appointments.column.patient')}>
                <PatientIdentity
                  subjectId={appointment.id}
                  subjectLabel={appointment.reference}
                  kind="name"
                  value={appointment.patientName}
                />
              </Fact>
              <Fact label={t('staff.directory.column.mrn')}>
                <PatientIdentity
                  subjectId={appointment.id}
                  subjectLabel={appointment.reference}
                  kind="mrn"
                  value={appointment.patientMrn}
                />
              </Fact>
              <Fact label={t('oversight.detail.reschedules')}>{String(appointment.rescheduleCount)}</Fact>
              <Fact label={t('oversight.detail.lastNudged')}>
                {appointment.lastNudgedAt === null
                  ? t('oversight.detail.never')
                  : formatTimestamp(appointment.lastNudgedAt, timeZone)}
              </Fact>
            </dl>
          </section>

          {/* ── Linked complaint ────────────────────────────────── */}
          {appointment.complaint === null ? null : (
            <Alert variant="warning" title={t('oversight.complaint.title', { id: appointment.complaint.id })}>
              <span className="block">{appointment.complaint.summary}</span>
              <span className="mt-1 block text-caption text-text-tertiary">
                {t('oversight.complaint.meta', {
                  category: appointment.complaint.category,
                  when: formatTimestamp(appointment.complaint.openedAt),
                  status: t(COMPLAINT_STATUS_KEY[appointment.complaint.status]),
                })}
              </span>
            </Alert>
          )}

          {oversightCapabilities.history ? (
            <>
              {/* ── History ─────────────────────────────────────────── */}
            <section>
              <SubHeading icon={History}>{t('oversight.detail.history')}</SubHeading>
              <ol className="mt-3 flex flex-col">
                {appointment.events.map((event) => (
                  <li
                    key={event.id}
                    className="relative flex flex-col gap-0.5 border-s border-border py-2 ps-4 last:pb-0"
                  >
                    <span
                      aria-hidden="true"
                      className="absolute -start-[3px] top-3.5 h-1.5 w-1.5 rounded-pill bg-border-strong"
                    />
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <span className="text-body-sm font-medium text-text-primary">
                        {EVENT_LABEL[event.kind] ?? event.kind}
                      </span>
                      <span className="text-caption tabular-nums text-text-tertiary">
                        {formatTimestamp(event.at)}
                      </span>
                    </div>
                    <span className="text-caption text-text-secondary">{event.detail}</span>
                    <span className="text-caption text-text-tertiary">
                      {attribution(t, event.actorRole, event.actor)}
                    </span>
                  </li>
                ))}
              </ol>
            </section>

              {/* ── Notifications ───────────────────────────────────── */}
            <section>
              <SubHeading icon={Stethoscope}>{t('oversight.detail.delivery')}</SubHeading>
              <ul className="mt-3 flex flex-col gap-2">
                {appointment.notifications.map((notification) => (
                  <li
                    key={notification.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-surface border border-border px-3 py-2"
                  >
                    <div className="min-w-0">
                      <div className="text-body-sm text-text-primary">{notification.subject}</div>
                      <div className="text-caption text-text-tertiary">
                        {recipient(t, notification.party, notification.recipientLabel)} ·{' '}
                        {t(CHANNEL_LABEL_KEY[notification.channel])} · {formatTimestamp(notification.at)}
                      </div>
                    </div>
                    <StatusBadge
                      status={DELIVERY_KIND[notification.status] ?? 'info'}
                      label={DELIVERY_LABEL[notification.status] ?? notification.status}
                    />
                  </li>
                ))}
              </ul>
            </section>
            </>
          ) : (
            <p className="rounded-surface border border-dashed border-border px-4 py-3 text-caption text-text-secondary">
              {t('oversight.detail.notServed')}
            </p>
          )}
        </div>
      )}
    </Drawer>
  );
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-caption font-semibold uppercase tracking-[0.12em] text-text-tertiary">
        {label}
      </dt>
      <dd className="mt-0.5 text-body-sm text-text-primary">{children}</dd>
    </div>
  );
}

function SubHeading({
  icon: Icon,
  children,
}: {
  icon: typeof History;
  children: React.ReactNode;
}) {
  return (
    <h3 className="flex items-center gap-2 text-body font-semibold text-text-primary">
      <Icon aria-hidden="true" className="h-4 w-4 text-text-tertiary" strokeWidth={2} />
      {children}
    </h3>
  );
}
