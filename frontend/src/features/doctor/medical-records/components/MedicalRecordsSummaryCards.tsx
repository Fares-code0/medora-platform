import { FilePlus2, FolderCheck, FolderHeart, FolderOpen, TriangleAlert } from 'lucide-react';

import { Grid } from '@/components/layout';
import { StatisticCard, type StatisticTone } from '@/components/patterns';
import { formatNumber } from '@/i18n';

import type { MedicalRecordsSummary } from '../model/selectors';

/**
 * Records summary — dataset metrics rendered as a compact stack that
 * sits in the xl metadata rail beside the records table (a responsive
 * grid below xl).
 */
export function MedicalRecordsSummaryCards({
  summary,
  loading,
}: {
  summary: MedicalRecordsSummary;
  loading: boolean;
}) {
  const cards: ReadonlyArray<{
    id: string;
    label: string;
    value: number;
    icon: typeof FolderHeart;
    tone: StatisticTone;
  }> = [
    {
      id: 'total',
      label: 'Total records',
      value: summary.total,
      icon: FolderHeart,
      tone: 'secondary',
    },
    { id: 'open', label: 'Open records', value: summary.open, icon: FolderOpen, tone: 'info' },
    {
      id: 'closed',
      label: 'Closed records',
      value: summary.closed,
      icon: FolderCheck,
      tone: 'success',
    },
    {
      id: 'critical',
      label: 'Critical cases',
      value: summary.critical,
      icon: TriangleAlert,
      tone: 'error',
    },
    {
      id: 'createdToday',
      label: 'Created today',
      value: summary.createdToday,
      icon: FilePlus2,
      tone: 'secondary',
    },
  ];

  return (
    // Below 456px, two columns only while each keeps room for its words: one
    // on the smallest phones, and one as the reader's text grows. In the xl
    // rail, never narrower than the longest word.
    <Grid
      columns={{ base: 2 }}
      gap={3}
      className="xl:grid-cols-[minmax(min-content,1fr)] [@media(max-width:455px)]:grid-cols-[repeat(auto-fit,minmax(min(100%,8.75rem),1fr))]"
    >
      {cards.map((card) => (
        <StatisticCard
          key={card.id}
          label={card.label}
          value={formatNumber(card.value)}
          icon={card.icon}
          tone={card.tone}
          loading={loading}
        />
      ))}
    </Grid>
  );
}
