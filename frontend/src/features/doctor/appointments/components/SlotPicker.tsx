import { Alert } from '@/components/feedback';
import { Chip, Input } from '@/components/ui';
import { useT } from '@/i18n';

import { isValidDateKey, type DateKey, type SlotAvailability } from '../model/calendar';

/**
 * The date + availability grid the reschedule and propose-times flows share.
 * Slots holding an active appointment that day are blocked and announced; in
 * the mock a pseudo-busy pattern stands in for availability rules, and over
 * HTTP the server checks working hours when the doctor confirms.
 */
export interface SlotPickerProps {
  dateLabel: string;
  date: DateKey;
  /**
   * The earliest date offered — the clinic's today (`clinicToday`), not the
   * device's: a laptop in another zone must not offer the clinic's yesterday
   * or hide its today.
   */
  minDate: DateKey;
  onDateChange: (date: DateKey) => void;
  slots: readonly SlotAvailability[];
  isSelected: (time: string) => boolean;
  onToggle: (time: string) => void;
  /** Mock-only seeded busy slots — see `slotAvailabilityFor`. */
  simulateBusy: boolean;
  /** Disables every slot not already selected — a picker at its limit. */
  full?: boolean;
}

export function SlotPicker({
  dateLabel,
  date,
  minDate,
  onDateChange,
  slots,
  isSelected,
  onToggle,
  simulateBusy,
  full = false,
}: SlotPickerProps) {
  const t = useT();
  const conflictCount = slots.filter((s) => s.conflict).length;

  return (
    <>
      <Input
        type="date"
        label={dateLabel}
        min={minDate}
        value={date}
        onChange={(event) => {
          if (isValidDateKey(event.target.value)) onDateChange(event.target.value);
        }}
      />

      {conflictCount > 0 ? (
        <Alert
          variant="warning"
          title={t('appointments.slots.blocked', { count: conflictCount })}
        />
      ) : null}

      <fieldset>
        <legend className="text-body-sm font-medium text-text-primary">
          {t('appointments.slots.legend')}
        </legend>
        <p className="mt-0.5 text-caption text-text-secondary">
          {simulateBusy ? t('appointments.slots.hintMock') : t('appointments.slots.hint')}
        </p>
        <div className="mt-3 flex flex-wrap gap-2">
          {slots.map(({ time, available }) => {
            const selected = isSelected(time);
            return (
              <Chip
                key={time}
                label={time}
                disabled={!available || (full && !selected)}
                selected={selected}
                onSelect={() => onToggle(time)}
              />
            );
          })}
        </div>
      </fieldset>
    </>
  );
}
