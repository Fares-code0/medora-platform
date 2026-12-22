import { RotateCcw } from 'lucide-react';

import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Checkbox } from '@/components/ui/Checkbox';
import { Drawer } from '@/components/ui/Drawer';
import { useT } from '@/i18n';

import { ArrangeWidgetList } from './ArrangeWidgetList';
import type { DashboardWidgetDefinition, DashboardWidgetGroupDefinition } from './types';

/**
 * Customize dashboard — the catalogue, one checkbox per widget. Shared by the Doctor
 * and Admin Overviews; each passes its own catalogue and groups.
 *
 * The drawer edits a draft, not the dashboard (`useDashboardEditor`): ticking
 * a widget changes what is checked here and nothing behind the scrim. Done is
 * the only control that applies the selection; Cancel, the close button,
 * Escape and a click on the scrim all discard it. That is why these are
 * Checkboxes rather than Switches — DS §8.7: a switch applies immediately,
 * and a checkbox is the control when a save action follows.
 *
 * A Drawer rather than a Modal because the page should stay in view while the
 * user decides (DS §8.15) — it shows what is saved until they choose Done.
 *
 * The catalogue is one list, not an "Available" list and an "Active" list.
 * Each widget appears in it exactly once, and its checkbox is the whole of
 * its state. Two lists would move a row out from under the keyboard focus on
 * every toggle, sending a user adding five widgets back up the drawer five
 * times.
 *
 * Above it, "On your dashboard" shows the checked widgets in the order the
 * dashboard will show them, to rearrange (`ArrangeWidgetList`). Ticking a
 * widget appends it there; unticking takes it out. Focus never moves on a
 * toggle, since the checkbox stays where it was in the catalogue.
 *
 * "Reset to default" puts the draft back to the role's default widgets in
 * their default order. Like every other change here it waits for Done, and
 * it touches no other setting.
 */

/** What the drawer reads of a catalogue entry — never the component itself. */
export type DashboardWidgetOption<TId extends string, TGroup extends string> = Pick<
  DashboardWidgetDefinition<TId, TGroup>,
  'id' | 'title' | 'description' | 'icon' | 'group' | 'source'
>;

export interface CustomizeDashboardDrawerProps<TId extends string, TGroup extends string> {
  readonly open: boolean;
  /** Cancel, the close button, Escape, the scrim: discard the draft. */
  readonly onClose: () => void;
  /** Done: apply the draft to the dashboard. The only control that does. */
  readonly onDone: () => void;
  /** Every widget the role may place, in catalogue order. */
  readonly widgets: readonly DashboardWidgetOption<TId, TGroup>[];
  /** Drawer sections, in the order they are shown. */
  readonly groups: readonly DashboardWidgetGroupDefinition<TGroup>[];
  /** Whether a widget is checked in the draft. */
  readonly isActive: (id: TId) => boolean;
  /** Widgets checked in the draft. */
  readonly activeCount: number;
  /** A checkbox changed — edits the draft. */
  readonly onToggle: (id: TId, active: boolean) => void;
  /** "Remove all" — unchecks everything in the draft. */
  readonly onClear: () => void;
  /** The draft's widgets in their arranged order. */
  readonly order: readonly TId[];
  /** The arrange list's new order for the widgets it shows. */
  readonly onReorder: (order: readonly TId[]) => void;
  /** "Reset to default": the draft becomes the role's defaults. */
  readonly onReset: () => void;
  /** The draft already is the defaults, so Reset has nothing to do. */
  readonly isDefault: boolean;
}

function WidgetOption<TId extends string, TGroup extends string>({
  widget,
  tone,
  active,
  onToggle,
}: {
  widget: DashboardWidgetOption<TId, TGroup>;
  tone: string;
  active: boolean;
  onToggle: (id: TId, active: boolean) => void;
}) {
  const t = useT();
  const Icon = widget.icon;
  const controlId = `dashboard-widget-${widget.id}`;

  return (
    <li className="flex items-start gap-3 py-3 first:pt-0 last:pb-0">
      <span
        aria-hidden="true"
        className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-surface ${tone}`}
      >
        <Icon className="h-4 w-4" strokeWidth={1.75} />
      </span>
      <div className="min-w-0 flex-1">
        <label
          htmlFor={controlId}
          className="block cursor-pointer text-body-sm font-medium text-text-primary"
        >
          {widget.title}
        </label>
        <p className="mt-0.5 text-caption text-text-secondary">{widget.description}</p>
        {widget.source === 'sample' ? (
          <Badge variant="neutral" className="mt-1.5">
            {t('dashboard.sampleData')}
          </Badge>
        ) : widget.source === 'unavailable' ? (
          <Badge variant="neutral" className="mt-1.5">
            {t('dashboard.notAvailableYet')}
          </Badge>
        ) : null}
      </div>
      {/* Named by the title label above (htmlFor), so it has no label of its own. */}
      <Checkbox
        id={controlId}
        checked={active}
        onChange={(event) => {
          onToggle(widget.id, event.currentTarget.checked);
        }}
        containerClassName="mt-1"
      />
    </li>
  );
}

export function CustomizeDashboardDrawer<TId extends string, TGroup extends string>({
  open,
  onClose,
  onDone,
  widgets,
  groups,
  isActive,
  activeCount,
  onToggle,
  onClear,
  order,
  onReorder,
  onReset,
  isDefault,
}: CustomizeDashboardDrawerProps<TId, TGroup>) {
  const t = useT();
  const total = widgets.length;
  const byId = new Map(widgets.map((widget) => [widget.id, widget]));
  const toneById = new Map(groups.map((group) => [group.id, group.tone]));
  const arranged = order.flatMap((id) => {
    const widget = byId.get(id);
    return widget === undefined ? [] : [widget];
  });

  return (
    <Drawer
      open={open}
      onClose={onClose}
      title={t('dashboard.customizeTitle')}
      // Floats clear of the viewport edges on a glass surface and fades in
      // place (150ms, no slide): it configures the page behind it, which
      // stays in view.
      variant="floating"
      footer={
        <>
          <Button variant="ghost" leadingIcon={RotateCcw} onClick={onReset} disabled={isDefault}>
            {t('dashboard.resetDefault')}
          </Button>
          <Button variant="ghost" onClick={onClear} disabled={activeCount === 0}>
            {t('ui.removeAll')}
          </Button>
          <Button variant="secondary" onClick={onClose}>
            {t('ui.cancel')}
          </Button>
          <Button onClick={onDone}>{t('ui.done')}</Button>
        </>
      }
    >
      <p className="text-body-sm text-text-secondary">
        {t('dashboard.customizeIntro')}
      </p>
      {/* Announced as the count changes, so a screen reader hears each toggle land. */}
      <p aria-live="polite" className="mt-3 text-caption font-medium text-text-secondary">
        {t('dashboard.widgetsSelected', { selected: activeCount, total })}
      </p>

      <section aria-labelledby="dashboard-arrange-heading" className="mt-6">
        <h3
          id="dashboard-arrange-heading"
          className="mb-1 text-caption font-semibold uppercase tracking-wider text-text-secondary"
        >
          {t('dashboard.arrangeHeading')}
        </h3>
        {arranged.length === 0 ? (
          <p className="rounded-surface border border-dashed border-border px-3 py-4 text-center text-caption text-text-secondary">
            {t('dashboard.arrangeEmpty')}
          </p>
        ) : (
          <>
            <p className="mb-3 text-caption text-text-secondary">{t('dashboard.arrangeHint')}</p>
            <ArrangeWidgetList
              widgets={arranged}
              toneOf={(widget) => toneById.get(widget.group) ?? ''}
              onReorder={onReorder}
            />
          </>
        )}
      </section>

      <h3 className="mb-1 mt-8 text-body-sm font-semibold text-text-primary">
        {t('dashboard.addHeading')}
      </h3>
      <div className="mt-4 flex flex-col gap-6">
        {groups.map((group) => {
          const members = widgets.filter((widget) => widget.group === group.id);
          if (members.length === 0) return null;
          const headingId = `dashboard-widget-group-${group.id}`;
          return (
            <section key={group.id} aria-labelledby={headingId}>
              <h3
                id={headingId}
                className="mb-3 text-caption font-semibold uppercase tracking-wider text-text-secondary"
              >
                {group.label}
              </h3>
              <ul className="flex flex-col divide-y divide-border">
                {members.map((widget) => (
                  <WidgetOption
                    key={widget.id}
                    widget={widget}
                    tone={group.tone}
                    active={isActive(widget.id)}
                    onToggle={onToggle}
                  />
                ))}
              </ul>
            </section>
          );
        })}
      </div>
    </Drawer>
  );
}
