import {
  Activity,
  CalendarClock,
  ClipboardList,
  FileClock,
  Filter,
  HardDrive,
  HeartPulse,
  Radio,
  Stethoscope,
  UserRoundPlus,
  UsersRound,
} from 'lucide-react';

import type { NamedSeries } from '@/components/charts';
import {
  withLocalizedCopy,
  withLocalizedLabel,
  type DashboardWidgetChrome,
  type DashboardWidgetDefinition,
  type DashboardWidgetGroupDefinition,
} from '@/components/patterns';

import type { AuditEvent, PlatformStatus } from '../administration.types';

import {
  ActionQueueSlot,
  ActiveUsersSlot,
  AdminActivitySlot,
  AppointmentFunnelSlot,
  AppointmentsTodaySlot,
  PlatformActivitySlot,
  RecentSignupsSlot,
  StorageUsageSlot,
  SystemHealthSlot,
  TotalDoctorsSlot,
  TotalPatientsSlot,
} from './AdminWidgetSlots';
import type {
  ActionQueueRow,
  ActivityRange,
  AppointmentFunnel,
  OverviewKpis,
  ServiceHealth,
  SignupEntry,
} from './overview.types';

/**
 * The Admin Overview's widget catalogue — the one list the page, the
 * customize drawer and the persisted selection are all driven by. The
 * Doctor Overview has its own; the two share no widget, and the layout,
 * drawer and selection behind them are the shared customizable-dashboard
 * pattern (`components/patterns/dashboard`).
 *
 * Available → (administrator selects) → active → responsive layout. A widget
 * is "available" exactly when its id is not in the administrator's
 * selection, so it can never appear in both places at once.
 *
 * ── What is here, and what is not ───────────────────────────────────
 * Exactly the widgets the fixed Overview already rendered, with the KPI row
 * split into its four tiles. Nothing was invented to fill the catalogue.
 *
 * Two things the fixed page drew are deliberately *not* widgets:
 *
 * - The security alerts banner. §3.1 makes it undismissable and requires its
 *   failure to be visible rather than silently absent; a widget an
 *   administrator can switch off is both. It stays pinned above the
 *   dashboard, gated on `logs.view` as before.
 * - The fresh-deployment onboarding card. It is not a view anyone chooses —
 *   it appears while no doctor or patient has signed up and goes away when
 *   one does — so it stays a page-level notice too.
 *
 * No entry carries a `source`. The drawer's "Sample data" / "Not available
 * yet" markers are a claim about where each figure comes from in this build;
 * the Admin Overview's figures are derived from several admin documents
 * whose connection state differs, and each widget already reports its own
 * failure in place. The drawer makes no claim rather than a wrong one.
 */

/** Every widget id, in catalogue order. */
export const ADMIN_WIDGET_IDS = [
  'metric-total-doctors',
  'metric-total-patients',
  'metric-appointments-today',
  'metric-active-users',
  'action-queue',
  'appointment-funnel',
  'platform-activity',
  'system-health',
  'storage-usage',
  'admin-activity',
  'recent-signups',
] as const;

export type AdminWidgetId = (typeof ADMIN_WIDGET_IDS)[number];

/**
 * What an administrator who has never customized sees: exactly five widgets,
 * in this order (the catalogue test pins the count). The platform's headline
 * figures (doctors, patients, users active now, today's appointments), then
 * the activity chart that puts them over time. The catalogue has no
 * hospital-count figure, and none is invented to fill the slot.
 */
export const DEFAULT_ADMIN_WIDGET_IDS = [
  'metric-total-doctors',
  'metric-total-patients',
  'metric-active-users',
  'metric-appointments-today',
  'platform-activity',
] as const satisfies readonly AdminWidgetId[];

/** Drawer grouping, in the order the drawer shows the groups. */
export const ADMIN_WIDGET_GROUPS = [
  withLocalizedLabel({
    id: 'metrics',
    labelKey: 'adminOverview.group.metrics',
    tone: 'bg-info-subtle text-info',
  } as const),
  withLocalizedLabel({
    id: 'operations',
    labelKey: 'adminOverview.group.operations',
    tone: 'bg-warning-subtle text-warning',
  } as const),
  withLocalizedLabel({
    id: 'platform',
    labelKey: 'adminOverview.group.platform',
    tone: 'bg-primary-subtle text-primary',
  } as const),
  withLocalizedLabel({
    id: 'activity',
    labelKey: 'adminOverview.group.activity',
    tone: 'bg-surface-sunken text-text-secondary',
  } as const),
] as const satisfies readonly DashboardWidgetGroupDefinition[];

export type AdminWidgetGroup = (typeof ADMIN_WIDGET_GROUPS)[number]['id'];

/** One source's query state, as a widget draws its loading and failure. */
export interface WidgetQueryState {
  readonly isLoading: boolean;
  readonly isError: boolean;
  readonly onRetry: () => void;
}

/**
 * Everything the page has read or derived, handed to every widget. The page
 * owns the queries and the one clock (so the metrics and the action queue
 * agree on what "today" means); each widget binding in `AdminWidgetSlots`
 * picks its section and the query state of the sources *it* reads — never a
 * wider one, so an outage takes down only the widgets that depend on it.
 */
export interface AdminOverviewData {
  readonly now: number;
  readonly kpis: OverviewKpis;
  /** Doctors, patients and oversight — behind the three document metrics. */
  readonly documents: WidgetQueryState;
  /** Undefined until the poll lands. */
  readonly activeUsers: number | undefined;
  readonly queue: readonly ActionQueueRow[];
  /** The documents plus communications — the queue's fifth row reads it. */
  readonly queueState: WidgetQueryState;
  readonly funnel: AppointmentFunnel;
  readonly oversight: WidgetQueryState;
  readonly activity: readonly NamedSeries[];
  readonly services: readonly ServiceHealth[];
  readonly range: ActivityRange;
  readonly onRangeChange: (range: ActivityRange) => void;
  readonly signals: WidgetQueryState;
  readonly platform: PlatformStatus | undefined;
  readonly platformState: WidgetQueryState;
  readonly auditEvents: readonly AuditEvent[];
  readonly audit: WidgetQueryState;
  readonly signups: readonly SignupEntry[];
  /** Doctors and patients only — who registered says nothing of oversight. */
  readonly accounts: WidgetQueryState;
}

export interface AdminWidgetData {
  readonly overview: AdminOverviewData;
}

/** What every widget component receives from the dashboard. */
export type AdminWidgetSlotProps = AdminWidgetData & DashboardWidgetChrome;

export type AdminWidgetDefinition = DashboardWidgetDefinition<
  AdminWidgetId,
  AdminWidgetGroup,
  AdminWidgetData
>;

export const ADMIN_WIDGETS: readonly AdminWidgetDefinition[] = [
  withLocalizedCopy({
    id: 'metric-total-doctors',
    titleKey: 'adminOverview.widget.totalDoctors.title',
    descriptionKey: 'adminOverview.widget.totalDoctors.description',
    icon: Stethoscope,
    size: 'compact',
    group: 'metrics',
    component: TotalDoctorsSlot,
  }),
  withLocalizedCopy({
    id: 'metric-total-patients',
    titleKey: 'adminOverview.widget.totalPatients.title',
    descriptionKey: 'adminOverview.widget.totalPatients.description',
    icon: UsersRound,
    size: 'compact',
    group: 'metrics',
    component: TotalPatientsSlot,
  }),
  withLocalizedCopy({
    id: 'metric-appointments-today',
    titleKey: 'adminOverview.widget.appointmentsToday.title',
    descriptionKey: 'adminOverview.widget.appointmentsToday.description',
    icon: CalendarClock,
    size: 'compact',
    group: 'metrics',
    component: AppointmentsTodaySlot,
  }),
  withLocalizedCopy({
    id: 'metric-active-users',
    titleKey: 'adminOverview.widget.activeUsers.title',
    descriptionKey: 'adminOverview.widget.activeUsers.description',
    icon: Radio,
    size: 'compact',
    group: 'metrics',
    component: ActiveUsersSlot,
  }),
  withLocalizedCopy({
    id: 'action-queue',
    titleKey: 'adminOverview.widget.actionQueue.title',
    descriptionKey: 'adminOverview.widget.actionQueue.description',
    icon: ClipboardList,
    size: 'standard',
    group: 'operations',
    component: ActionQueueSlot,
  }),
  withLocalizedCopy({
    id: 'appointment-funnel',
    titleKey: 'adminOverview.widget.funnel.title',
    descriptionKey: 'adminOverview.widget.funnel.description',
    icon: Filter,
    size: 'standard',
    group: 'operations',
    component: AppointmentFunnelSlot,
  }),
  withLocalizedCopy({
    id: 'platform-activity',
    titleKey: 'adminOverview.widget.platformActivity.title',
    descriptionKey: 'adminOverview.widget.platformActivity.description',
    icon: Activity,
    size: 'wide',
    group: 'platform',
    component: PlatformActivitySlot,
  }),
  withLocalizedCopy({
    id: 'system-health',
    titleKey: 'adminOverview.widget.systemHealth.title',
    descriptionKey: 'adminOverview.widget.systemHealth.description',
    icon: HeartPulse,
    size: 'standard',
    group: 'platform',
    component: SystemHealthSlot,
  }),
  withLocalizedCopy({
    id: 'storage-usage',
    titleKey: 'adminOverview.widget.storage.title',
    descriptionKey: 'adminOverview.widget.storage.description',
    icon: HardDrive,
    size: 'standard',
    group: 'platform',
    component: StorageUsageSlot,
  }),
  withLocalizedCopy({
    id: 'admin-activity',
    titleKey: 'adminOverview.widget.adminActivity.title',
    descriptionKey: 'adminOverview.widget.adminActivity.description',
    icon: FileClock,
    size: 'standard',
    group: 'activity',
    component: AdminActivitySlot,
  }),
  withLocalizedCopy({
    id: 'recent-signups',
    titleKey: 'adminOverview.widget.recentSignups.title',
    descriptionKey: 'adminOverview.widget.recentSignups.description',
    icon: UserRoundPlus,
    size: 'standard',
    group: 'activity',
    component: RecentSignupsSlot,
  }),
];

const BY_ID = new Map<string, AdminWidgetDefinition>(
  ADMIN_WIDGETS.map((widget) => [widget.id, widget]),
);

export function isAdminWidgetId(value: unknown): value is AdminWidgetId {
  return typeof value === 'string' && BY_ID.has(value);
}

export function getAdminWidget(id: AdminWidgetId): AdminWidgetDefinition {
  const widget = BY_ID.get(id);
  // Unreachable for a narrowed id; the catalogue-integrity test pins it.
  if (!widget) throw new Error(`Unknown admin dashboard widget: ${id}`);
  return widget;
}
