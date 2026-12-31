import { Pencil, Plus, Trash2 } from 'lucide-react';

import { StatusBadge, Fact, FactGrid } from '@/components/patterns';
import { Badge, Button, Card, Divider, IconButton } from '@/components/ui';
import { visitTypeLabel } from '@/features/shared-domain/visit-types';
import { useT } from '@/i18n';
import { formatDate, formatTime, localizedRelativeDayLabel } from '@/utils/dates';

import {
  ALLERGY_SEVERITY_META,
  type AllergyRecord,
  type AppointmentRecord,
  type EmergencyContact,
  type InsuranceInfo,
  LIVE_APPOINTMENT_STATUSES,
  type MedicationRecord,
} from '../../model/profile-types';

/**
 * Shared profile summary cards — rendered by the persistent sidebar and
 * (per the Phase 4 spec) again inside the Overview tab. One
 * implementation, two placements; no duplicated UI code.
 */

export function AllergiesCard({ allergies }: { allergies: readonly AllergyRecord[] }) {
  const t = useT();
  return (
    <Card
      padding="compact"
      title={t('patients.field.allergies')}
      subtitle={t('patients.allergies.count', { count: allergies.length })}
    >
      {allergies.length === 0 ? (
        <p className="text-body-sm text-text-tertiary">{t('patients.allergies.noneKnown')}</p>
      ) : (
        <ul className="flex flex-col gap-2">
          {allergies.map((allergy) => {
            const meta = ALLERGY_SEVERITY_META[allergy.severity];
            return (
              <li key={allergy.id} className="flex items-center justify-between gap-2">
                <span className="truncate text-body-sm font-medium text-text-primary">
                  {allergy.allergen}
                </span>
                <StatusBadge status={meta.kind} label={t(meta.labelKey)} />
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}

export function CurrentMedicationsCard({
  medications,
  activeCount,
  onViewAll,
}: {
  medications: readonly MedicationRecord[];
  /** The whole number of active medications; `medications` can hold fewer. */
  activeCount: number;
  onViewAll?: (() => void) | undefined;
}) {
  const t = useT();
  const active = medications.filter((medication) => medication.status === 'active');
  const shown = active.slice(0, 5);
  return (
    <Card
      padding="compact"
      title={t('patients.medications.current')}
      subtitle={t('patients.medications.activeCount', { count: activeCount })}
      headerAction={
        onViewAll && activeCount > 0 ? (
          <Button variant="ghost" size="sm" onClick={onViewAll}>
            {t('doctorDashboard.viewAll')}
          </Button>
        ) : undefined
      }
    >
      {shown.length === 0 ? (
        <p className="text-body-sm text-text-tertiary">{t('patients.medications.noneActive')}</p>
      ) : (
        <ul className="flex flex-col divide-y divide-border">
          {shown.map((medication) => (
            <li key={medication.id} className="py-2 first:pt-0 last:pb-0">
              <p className="text-body-sm font-medium text-text-primary">
                {medication.name}{' '}
                <span className="font-normal text-text-secondary">{medication.dosage}</span>
              </p>
              <p className="text-caption text-text-tertiary">{medication.frequency}</p>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

export function EmergencyContactCard({ contact }: { contact: EmergencyContact | null }) {
  const t = useT();
  if (contact === null) {
    return (
      <Card padding="compact" title={t('patients.contact.title')}>
        <p className="text-body-sm text-text-secondary">{t('patients.contact.none')}</p>
      </Card>
    );
  }
  return (
    <Card padding="compact" title={t('patients.contact.title')}>
      <FactGrid columns={1}>
        <Fact label={t('patients.contact.name')}>{contact.name}</Fact>
        <Fact label={t('patients.contact.relationship')}>{contact.relationship}</Fact>
        <Fact label={t('patients.field.phone')} truncate={false}>
          <span className="font-mono" dir="ltr">
            {contact.phone}
          </span>
        </Fact>
      </FactGrid>
    </Card>
  );
}

/**
 * Every emergency contact on file, primary first, with add and edit. The
 * sidebar keeps the one-contact summary (`EmergencyContactCard`); this is the
 * Overview's managing view. Removing a contact waits on DEC-003.
 */
export function EmergencyContactsCard({
  contacts,
  onAdd,
  onEdit,
  onRemove,
}: {
  contacts: readonly EmergencyContact[];
  onAdd?: (() => void) | undefined;
  onEdit?: ((contact: EmergencyContact) => void) | undefined;
  onRemove?: ((contact: EmergencyContact) => void) | undefined;
}) {
  const t = useT();
  const ordered = [...contacts].sort((a, b) => Number(b.isPrimary) - Number(a.isPrimary));
  const add =
    onAdd === undefined ? undefined : (
      <Button variant="ghost" size="sm" leadingIcon={Plus} onClick={onAdd}>
        {t('ui.add')}
      </Button>
    );
  return (
    <Card padding="compact" title={t('patients.contact.titlePlural')} headerAction={add}>
      {ordered.length === 0 ? (
        <p className="text-body-sm text-text-secondary">{t('patients.contact.none')}</p>
      ) : (
        <ul className="flex flex-col divide-y divide-border">
          {ordered.map((contact) => (
            <li
              key={contact.id}
              className="flex items-start justify-between gap-3 py-2 first:pt-0 last:pb-0"
            >
              <div className="min-w-0">
                <p className="flex flex-wrap items-center gap-2 text-body-sm font-medium text-text-primary">
                  {contact.name}
                  {contact.isPrimary ? (
                    <Badge variant="info">{t('patients.contact.primary')}</Badge>
                  ) : null}
                </p>
                <p className="text-caption text-text-secondary">
                  {contact.relationship} ·{' '}
                  <span className="font-mono" dir="ltr">
                    {contact.phone}
                  </span>
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                {onEdit === undefined ? null : (
                  <IconButton
                    icon={Pencil}
                    size="sm"
                    aria-label={t('patients.contact.editNamed', { name: contact.name })}
                    onClick={() => onEdit(contact)}
                  />
                )}
                {onRemove === undefined ? null : (
                  <IconButton
                    icon={Trash2}
                    size="sm"
                    aria-label={t('patients.contact.removeNamed', { name: contact.name })}
                    onClick={() => onRemove(contact)}
                  />
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

export function InsuranceCard({ insurance }: { insurance: InsuranceInfo | null }) {
  const t = useT();
  if (insurance === null) {
    return (
      <Card padding="compact" title={t('patients.insurance.title')}>
        <p className="text-body-sm text-text-secondary">{t('patients.insurance.none')}</p>
      </Card>
    );
  }
  return (
    <Card padding="compact" title={t('patients.insurance.title')}>
      <FactGrid>
        <Fact label={t('patients.insurance.provider')}>{insurance.provider}</Fact>
        <Fact label={t('patients.insurance.plan')}>{insurance.plan}</Fact>
        <Fact label={t('patients.insurance.policy')}>
          <span className="font-mono" dir="ltr">
            {insurance.policyNumber}
          </span>
        </Fact>
        <Fact label={t('patients.insurance.validUntil')}>{formatDate(insurance.validUntil)}</Fact>
      </FactGrid>
    </Card>
  );
}

export function UpcomingAppointmentCard({
  appointments,
}: {
  appointments: readonly AppointmentRecord[];
}) {
  const t = useT();
  // The soonest appointment still ahead and still going to happen. Sorted
  // here rather than trusted from the source's order, which is not ours.
  const now = Date.now();
  const next = appointments
    .filter(
      (appointment) =>
        LIVE_APPOINTMENT_STATUSES.has(appointment.status) &&
        new Date(appointment.dateTime).getTime() >= now,
    )
    .sort((a, b) => a.dateTime.localeCompare(b.dateTime))[0];
  return (
    <Card padding="compact" title={t('patients.filters.upcoming')}>
      {next === undefined ? (
        <p className="text-body-sm text-text-tertiary">{t('patients.upcoming.nothing')}</p>
      ) : (
        <div className="flex flex-col gap-2">
          <p className="text-body font-semibold text-text-primary tabular-nums">
            {formatDate(next.dateTime)} · {formatTime(next.dateTime)}
          </p>
          <p className="text-body-sm text-text-secondary">
            {next.department === null ? visitTypeLabel(t, next.type) : `${visitTypeLabel(t, next.type)} · ${next.department}`}
          </p>
          <Divider />
          <p className="text-caption text-text-tertiary">
            {t('patients.upcoming.with', {
              when: localizedRelativeDayLabel(next.dateTime),
              doctor: next.doctor,
            })}
          </p>
        </div>
      )}
    </Card>
  );
}
