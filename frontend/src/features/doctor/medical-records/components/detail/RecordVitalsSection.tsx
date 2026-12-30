import { Fact } from '@/components/patterns';
import { useT } from '@/i18n';
import { formatDate, formatTime } from '@/utils/dates';

import type { RecordVitalSigns } from '../../model/types';

import { EmptySectionNote, RecordSectionCard } from './RecordSectionCard';

/**
 * Vital signs captured at the visit — absolute values, never color-coded
 * alone. `null` means none were taken, and says so rather than showing zeros.
 */
export function RecordVitalsSection({ vitals }: { vitals: RecordVitalSigns | null }) {
  const t = useT();
  if (vitals === null) {
    return (
      <RecordSectionCard title={t('records.vitals.title')}>
        <EmptySectionNote>{t('records.vitals.none')}</EmptySectionNote>
      </RecordSectionCard>
    );
  }
  return (
    <RecordSectionCard
      title={t('records.vitals.title')}
      caption={t('records.vitals.recorded', {
        date: formatDate(vitals.recordedAt),
        time: formatTime(vitals.recordedAt),
      })}
    >
      <dl className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-4">
        <Fact label={t('records.vitals.bloodPressure')}>
          <span className="tabular-nums" dir="ltr">
            {vitals.bloodPressure}
          </span>
        </Fact>
        <Fact label={t('records.vitals.heartRate')}>
          <span className="tabular-nums" dir="ltr">
            {vitals.heartRateBpm} bpm
          </span>
        </Fact>
        <Fact label={t('records.vitals.temperature')}>
          <span className="tabular-nums" dir="ltr">
            {vitals.temperatureC} °C
          </span>
        </Fact>
        <Fact label={t('records.vitals.respiratoryRate')}>
          <span className="tabular-nums" dir="ltr">
            {vitals.respiratoryRate} /min
          </span>
        </Fact>
        <Fact label={t('records.vitals.spo2')}>
          <span className="tabular-nums" dir="ltr">
            {vitals.oxygenSaturation}%
          </span>
        </Fact>
        <Fact label={t('records.vitals.weight')}>
          <span className="tabular-nums" dir="ltr">
            {vitals.weightKg} kg
          </span>
        </Fact>
        <Fact label={t('records.vitals.height')}>
          <span className="tabular-nums" dir="ltr">
            {vitals.heightCm} cm
          </span>
        </Fact>
        <Fact label={t('records.vitals.bmi')}>
          <span className="tabular-nums" dir="ltr">
            {vitals.bmi}
          </span>
        </Fact>
      </dl>
    </RecordSectionCard>
  );
}
