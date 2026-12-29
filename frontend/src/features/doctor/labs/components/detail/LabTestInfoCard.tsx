import { Fact, FactGrid } from '@/components/patterns';
import { useDirection, useT, type TranslateFn } from '@/i18n';
import { formatDate, formatTime } from '@/utils/dates';

import { LAB_CATEGORY_KEYS, type LabTest } from '../../model/types';
import { LabPriorityBadge, LabStatusBadge } from '../LabCells';

import { LabSectionCard } from './LabSectionCard';

const HOUR_MS = 3_600_000;

/** Turnaround from request to release, in a coarse "1 d 4 h" phrasing. */
function turnaround(requested: string, completed: string, t: TranslateFn): string {
  const hours = Math.max(
    0,
    Math.round((new Date(completed).getTime() - new Date(requested).getTime()) / HOUR_MS),
  );
  if (hours < 24) return t('labs.info.hours', { hours });
  const days = Math.floor(hours / 24);
  const remHours = hours % 24;
  return remHours === 0
    ? t('labs.info.days', { days })
    : t('labs.info.daysHours', { days, hours: remHours });
}

/** Test information — the order identity, lifecycle dates, and turnaround. */
export function LabTestInfoCard({ test }: { test: LabTest }) {
  const t = useT();
  const dir = useDirection();
  return (
    <LabSectionCard title={t('labs.info.title')}>
      <div className="flex flex-wrap items-center gap-2">
        <LabStatusBadge test={test} />
        <LabPriorityBadge test={test} />
      </div>
      <FactGrid>
        <Fact label={t('labs.field.testName')}>{test.testName}</Fact>
        <Fact label={t('labs.field.testCode')}>
          <span className="font-mono">{test.testCode}</span>
        </Fact>
        <Fact label={t('labs.field.category')}>{t(LAB_CATEGORY_KEYS[test.category])}</Fact>
        <Fact label={t('labs.field.requested')}>
          {formatDate(test.requestedDate)} · {formatTime(test.requestedDate)}
        </Fact>
        <Fact label={t('labs.field.collected')}>
          {test.collectedDate
            ? `${formatDate(test.collectedDate)} · ${formatTime(test.collectedDate)}`
            : t('labs.info.notCollected')}
        </Fact>
        <Fact label={t('labs.field.completed')}>
          {test.completedDate
            ? `${formatDate(test.completedDate)} · ${formatTime(test.completedDate)}`
            : t('labs.info.pending')}
        </Fact>
        <Fact label={t('labs.info.turnaround')}>
          {test.completedDate ? (
            <span dir={dir}>{turnaround(test.requestedDate, test.completedDate, t)}</span>
          ) : (
            '—'
          )}
        </Fact>
      </FactGrid>
    </LabSectionCard>
  );
}
