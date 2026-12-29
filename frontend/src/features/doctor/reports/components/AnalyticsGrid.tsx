import type { ReactNode } from 'react';

import { Download } from 'lucide-react';

import { BarChart, DistributionBars, Heatmap, LineAreaChart, PieChart } from '@/components/charts';
import { Grid } from '@/components/layout';
import { DashboardWidget } from '@/components/patterns';
import type { MenuEntry } from '@/components/ui';
import { visitTypeLabel } from '@/features/shared-domain/visit-types';
import { isolateLtr, useT, type MessageKey } from '@/i18n';

import { withChartLabels } from '../model/labels';
import type { RevenueAlternate } from '../model/reports-service';
import { formatCurrency, formatNumber } from '../model/selectors';
import {
  CATEGORY_VIEW,
  REPORT_CATEGORIES,
  type AnalyticsSnapshot,
  type Insight,
  type ReportCategory,
} from '../model/types';
import { reportsService } from '../service';

import { InsightsPanel } from './InsightsPanel';

/**
 * Analytics grid — the dashboard body, driven by the active category
 * (CATEGORY_VIEW). Selecting a category focuses the page on ONLY that
 * domain's charts (no unrelated sections); Overview is the single
 * cross-practice summary. Chart-first with minimal tables — Power BI /
 * Looker, not another list page.
 */

const AREA_CATEGORIES: readonly ReportCategory[] = [
  'overview',
  'revenue',
  'patients',
  'appointments',
  'records',
];

/** A chart's card: plain, with no coloured card edge (Medora uses none, by design). */
interface ChartCard {
  readonly title: string;
  readonly subtitle: string;
  readonly node: ReactNode;
}

function restColumns(count: number): 2 | 3 {
  return count >= 3 ? 3 : 2;
}

const CATEGORY_SUBTITLE_KEY: Record<ReportCategory, MessageKey> = {
  overview: 'reports.subtitle.overview',
  revenue: 'reports.subtitle.revenue',
  patients: 'reports.subtitle.patients',
  appointments: 'reports.subtitle.appointments',
  laboratory: 'reports.subtitle.laboratory',
  records: 'reports.subtitle.records',
  pharmacy: 'reports.subtitle.pharmacy',
  messages: 'reports.subtitle.messages',
  ai: 'reports.subtitle.ai',
};

/** The trend's title in the categories that focus it on their own metric. */
const FOCUSED_TREND_TITLE_KEY: Partial<Record<ReportCategory, MessageKey>> = {
  revenue: 'reports.chart.trend.revenue',
  patients: 'reports.chart.trend.patients',
  appointments: 'reports.chart.trend.appointments',
};

export interface AnalyticsGridProps {
  snapshot: AnalyticsSnapshot;
  insights: readonly Insight[];
  /** The server's stand-in for revenue when billing is off; see `AnalyticsResult`. */
  revenueAlternate?: RevenueAlternate | null;
  category: ReportCategory;
  onExport: () => void;
}

export function AnalyticsGrid({
  snapshot: sent,
  insights,
  revenueAlternate = null,
  category,
  onExport,
}: AnalyticsGridProps) {
  const t = useT();
  const exportMenu: readonly MenuEntry[] = [
    { id: 'export', label: t('reports.exportView'), icon: Download, onSelect: onExport },
  ];

  const view = CATEGORY_VIEW[category];
  const trendVariant = AREA_CATEGORIES.includes(category) ? 'area' : 'line';

  // Focus the trend on the category's own metric(s) when specified. Chosen by
  // the name as sent, before the labels are worded.
  const snapshot = withChartLabels(t, {
    ...sent,
    trend: sent.trend.filter((series) => view.trendSeries?.includes(series.name) ?? true),
  });
  const trendSeries = snapshot.trend;

  // Focus the insights on the category's own kinds; empty = no panel.
  const shownInsights = view.insightKinds
    ? insights.filter((insight) => view.insightKinds?.includes(insight.kind))
    : insights;
  const showInsights = view.insightKinds === null || view.insightKinds.length > 0;

  const catalog: Record<string, ChartCard> = {
    trend: {
      title: t(FOCUSED_TREND_TITLE_KEY[category] ?? 'reports.chart.trend.performance'),
      // Named from the series present, so a source without revenue does not
      // promise one.
      subtitle: view.trendSeries
        ? t('reports.chart.trend.subtitle')
        : trendSeries.map((series) => series.name.replace(/ \([^)]*\)$/, '')).join(' · '),
      node: (
        <LineAreaChart
          series={trendSeries}
          variant={trendVariant}
          ariaLabel={t('reports.chart.trend.aria')}
        />
      ),
    },
    departments: {
      title: t('reports.chart.departments.title'),
      subtitle: t('reports.chart.departments.subtitle'),
      node: (
        <PieChart
          slices={snapshot.departments}
          variant="donut"
          centerLabel={t('nav.patients')}
          formatValue={formatNumber}
          ariaLabel={t('reports.chart.departments.title')}
        />
      ),
    },
    labStatus: {
      title: t('reports.chart.labStatus.title'),
      subtitle: t('reports.chart.labStatus.subtitle'),
      node: (
        <PieChart
          slices={snapshot.labStatus}
          variant="donut"
          centerLabel={t('reports.chart.labStatus.center')}
          formatValue={formatNumber}
          ariaLabel={t('reports.chart.labStatus.title')}
        />
      ),
    },
    weekday: {
      title: t('reports.chart.weekday.title'),
      subtitle: t('reports.chart.weekday.subtitle'),
      node: (
        <BarChart
          series={snapshot.weekday}
          formatValue={formatNumber}
          ariaLabel={t('reports.chart.weekday.title')}
        />
      ),
    },
    pharmacy: {
      title: t('reports.chart.pharmacy.title'),
      subtitle: t('reports.chart.pharmacy.subtitle'),
      node: (
        <BarChart
          series={snapshot.pharmacy}
          formatValue={formatNumber}
          ariaLabel={t('reports.chart.pharmacy.title')}
        />
      ),
    },
    age: {
      title: t('reports.chart.age.title'),
      subtitle: t('reports.chart.age.subtitle'),
      node: (
        <DistributionBars
          // Age bands are Latin-only and "65+" ends in a sign; isolated here,
          // not in the shared chart, whose labels may be words (NEW-32).
          series={{
            ...snapshot.ageDistribution,
            points: snapshot.ageDistribution.points.map((point) => ({
              ...point,
              label: isolateLtr(point.label),
            })),
          }}
          formatValue={formatNumber}
          ariaLabel={t('reports.chart.age.title')}
        />
      ),
    },
    records: {
      title: t('reports.chart.records.title'),
      subtitle: t('reports.chart.records.subtitle'),
      node: (
        <BarChart
          series={snapshot.records}
          formatValue={formatNumber}
          ariaLabel={t('reports.chart.records.title')}
        />
      ),
    },
    messages: {
      title: t('reports.chart.messages.title'),
      subtitle: t('reports.chart.messages.subtitle'),
      node: (
        <BarChart
          series={snapshot.messages}
          formatValue={formatNumber}
          ariaLabel={t('reports.chart.messages.title')}
        />
      ),
    },
    ai: {
      title: t('reports.chart.ai.title'),
      subtitle: t('reports.chart.ai.subtitle'),
      node: (
        <DistributionBars
          series={snapshot.aiUsage}
          formatValue={formatNumber}
          ariaLabel={t('reports.chart.ai.title')}
        />
      ),
    },
    heatmap: {
      title: t('reports.chart.heatmap.title'),
      subtitle: t('reports.chart.heatmap.subtitle'),
      node: (
        <Heatmap data={snapshot.heatmap} formatValue={formatNumber} ariaLabel={t('reports.chart.heatmap.title')} />
      ),
    },
  };

  if (category === 'revenue' && revenueAlternate) {
    return (
      <RevenueAlternateView alternate={revenueAlternate} insights={insights} onExport={onExport} />
    );
  }

  const ids = view.charts;
  const featuredId = ids[0] ?? 'trend';
  const featured = catalog[featuredId];
  const rest = ids.slice(1).filter((id) => id !== 'heatmap');
  const showHeatmap = ids.includes('heatmap');
  const meta = REPORT_CATEGORIES.find((c) => c.id === category);

  const widget = (id: string, card: ChartCard, className?: string) => (
    <DashboardWidget
      key={id}
      title={card.title}
      subtitle={card.subtitle}
      menu={exportMenu}
      {...(className ? { className } : {})}
    >
      {card.node}
    </DashboardWidget>
  );

  return (
    <div className="flex flex-col gap-4">
      {/* Category heading */}
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="text-h5 font-semibold text-text-primary">
          {t(meta?.labelKey ?? 'reports.analytics')}
        </h2>
        <p className="text-caption text-text-tertiary">{t(CATEGORY_SUBTITLE_KEY[category])}</p>
      </div>

      {/* Featured chart + (optional) insights */}
      {showInsights ? (
        <Grid columns={{ base: 1, lg: 3 }} gap={4}>
          {featured ? widget(featuredId, featured, 'lg:col-span-2') : null}
          <InsightsPanel insights={shownInsights} />
        </Grid>
      ) : featured ? (
        widget(featuredId, featured)
      ) : null}

      {/* Supporting charts */}
      {rest.length > 0 ? (
        <Grid columns={{ base: 1, lg: restColumns(rest.length) }} gap={4}>
          {rest.map((id) => {
            const card = catalog[id];
            return card ? widget(id, card) : null;
          })}
        </Grid>
      ) : null}

      {/* Heatmap (full width) */}
      {showHeatmap && catalog['heatmap'] ? widget('heatmap', catalog['heatmap']) : null}

      {reportsService.capabilities.illustrative ? (
        <p className="text-caption text-text-secondary">
          {t('reports.note.illustrative', {
            amount: formatCurrency(snapshot.kpis.find((k) => k.id === 'revenue')?.value ?? 0),
          })}
        </p>
      ) : (
        <p className="text-caption text-text-secondary">
          {t('reports.note.server')}
        </p>
      )}
    </div>
  );
}

/**
 * The revenue category without billing (ADR-037 §3): the server's notice,
 * verbatim, and the doctor's most frequent visit types in the slot the
 * revenue chart would have used — never a revenue chart of zeros.
 */
function RevenueAlternateView({
  alternate,
  insights,
  onExport,
}: {
  alternate: RevenueAlternate;
  insights: readonly Insight[];
  onExport: () => void;
}) {
  const t = useT();
  const revenueInsights = insights.filter((insight) => insight.kind === 'revenue');
  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="text-h5 font-semibold text-text-primary">
          {t('reports.category.revenue')}
        </h2>
        <p className="text-caption text-text-tertiary">{t('reports.billing.disabled')}</p>
      </div>
      <Grid columns={{ base: 1, lg: revenueInsights.length > 0 ? 3 : 1 }} gap={4}>
        <DashboardWidget
          title={t('reports.visits.title')}
          subtitle={alternate.notice}
          menu={[{ id: 'export', label: t('reports.exportView'), icon: Download, onSelect: onExport }]}
          className={revenueInsights.length > 0 ? 'lg:col-span-2' : undefined}
          empty={
            alternate.topVisitTypes.length === 0 ? (
              <p className="text-body-sm text-text-secondary">{t('reports.visits.empty')}</p>
            ) : undefined
          }
        >
          <BarChart
            series={{ name: t('reports.visits.series'), tone: 'chart1', points: alternate.topVisitTypes.map((point) => ({ ...point, label: visitTypeLabel(t, point.label) })) }}
            formatValue={formatNumber}
            ariaLabel={t('reports.visits.aria')}
          />
        </DashboardWidget>
        {revenueInsights.length > 0 ? <InsightsPanel insights={revenueInsights} /> : null}
      </Grid>
    </div>
  );
}
