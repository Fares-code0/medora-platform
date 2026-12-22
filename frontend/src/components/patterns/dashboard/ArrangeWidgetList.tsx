import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from 'react';

import { ChevronDown, ChevronUp, GripVertical } from 'lucide-react';

import { IconButton } from '@/components/ui/IconButton';
import { useT } from '@/i18n';
import { cn } from '@/utils/cn';

import type { DashboardWidgetOption } from './CustomizeDashboardDrawer';

/**
 * The customize drawer's arrange list: the draft's widgets in the order the
 * dashboard will show them, reorderable three ways.
 *
 * - Drag by the grip. Pointer Events, so a mouse, a finger and a pen all
 *   work; only the grip starts a drag (`touch-action: none` on it alone), so
 *   the list still scrolls under a finger anywhere else and the buttons stay
 *   ordinary buttons. A line marks where the widget will land; Escape or a
 *   cancelled pointer puts it back.
 * - Move up / Move down — the keyboard path and the precise touch path. Focus
 *   stays on the moved widget's button, and the new position is announced.
 *
 * Every move hands the whole new order to `onReorder`, which edits the
 * draft only: nothing reaches the dashboard until Done.
 *
 * Not framer-motion's `Reorder`: it renders full `motion.*` components, which
 * the app's strict `LazyMotion` refuses (MotionProvider). Nor `m.li layout`:
 * a layout node inside the drawer's AnimatePresence holds the panel's exit
 * open until useModalDialog's backstop, so Done and Cancel would close slowly.
 * The dragged row follows the pointer and a line marks the drop instead; both
 * are plain CSS, and the row's transitions are colour and shadow only.
 */

export interface ArrangeWidgetListProps<TId extends string, TGroup extends string> {
  /** The widgets to arrange, in their current order. */
  readonly widgets: readonly DashboardWidgetOption<TId, TGroup>[];
  /** Icon-chip classes for a widget, from its drawer group. */
  readonly toneOf: (widget: DashboardWidgetOption<TId, TGroup>) => string;
  readonly onReorder: (order: readonly TId[]) => void;
}

interface DragState<TId extends string> {
  readonly id: TId;
  readonly pointerId: number;
  readonly startY: number;
  /** Pointer travel since the drag began, in px. */
  readonly dy: number;
  /** Insertion index into the list without the dragged widget. */
  readonly over: number;
}

function moved<TId extends string>(ids: readonly TId[], id: TId, to: number): TId[] {
  const without = ids.filter((entry) => entry !== id);
  const at = Math.min(Math.max(to, 0), without.length);
  return [...without.slice(0, at), id, ...without.slice(at)];
}

export function ArrangeWidgetList<TId extends string, TGroup extends string>({
  widgets,
  toneOf,
  onReorder,
}: ArrangeWidgetListProps<TId, TGroup>) {
  const t = useT();
  const ids = widgets.map((widget) => widget.id);
  const [drag, setDrag] = useState<DragState<TId> | null>(null);
  const [announcement, setAnnouncement] = useState('');
  const rows = useRef(new Map<TId, HTMLLIElement>());
  const buttons = useRef(new Map<string, HTMLButtonElement>());
  const pendingFocus = useRef<{ id: TId; direction: 'up' | 'down' } | null>(null);

  const titleOf = useCallback(
    (id: TId) => widgets.find((widget) => widget.id === id)?.title ?? id,
    [widgets],
  );

  const commit = useCallback(
    (next: readonly TId[], id: TId) => {
      if (next.every((entry, index) => entry === ids[index])) return;
      onReorder(next);
      setAnnouncement(
        t('dashboard.moved', {
          title: titleOf(id),
          position: next.indexOf(id) + 1,
          total: next.length,
        }),
      );
    },
    [ids, onReorder, t, titleOf],
  );

  /*
   * React moves a keyed row's DOM node to its new place, and a moved node can
   * drop focus. Put it back on the same widget's button — or, when that button
   * is now disabled (the widget reached an end), on its other one.
   */
  useEffect(() => {
    const pending = pendingFocus.current;
    if (pending === null) return;
    pendingFocus.current = null;
    const same = buttons.current.get(`${pending.id}:${pending.direction}`);
    const other = buttons.current.get(
      `${pending.id}:${pending.direction === 'up' ? 'down' : 'up'}`,
    );
    (same && !same.disabled ? same : other)?.focus();
  });

  const step = (id: TId, direction: 'up' | 'down') => {
    const from = ids.indexOf(id);
    pendingFocus.current = { id, direction };
    commit(moved(ids, id, direction === 'up' ? from - 1 : from + 1), id);
  };

  /** Where the pointer would drop the dragged widget, among the others. */
  const insertionIndex = (id: TId, clientY: number): number => {
    let index = 0;
    for (const other of ids) {
      if (other === id) continue;
      const row = rows.current.get(other);
      if (row === undefined) continue;
      const rect = row.getBoundingClientRect();
      if (clientY > rect.top + rect.height / 2) index += 1;
    }
    return index;
  };

  const onPointerDown = (event: ReactPointerEvent<HTMLSpanElement>, id: TId) => {
    if (event.button !== 0 || drag !== null) return;
    event.preventDefault();
    // Keeps the moves coming while the pointer leaves the grip. Optional
    // chaining: an engine without pointer capture still drags while over it.
    event.currentTarget.setPointerCapture?.(event.pointerId);
    setDrag({
      id,
      pointerId: event.pointerId,
      startY: event.clientY,
      dy: 0,
      over: ids.indexOf(id),
    });
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLSpanElement>) => {
    if (drag === null || event.pointerId !== drag.pointerId) return;
    setDrag({
      ...drag,
      dy: event.clientY - drag.startY,
      over: insertionIndex(drag.id, event.clientY),
    });
  };

  const endDrag = (event: ReactPointerEvent<HTMLSpanElement>, drop: boolean) => {
    if (drag === null || event.pointerId !== drag.pointerId) return;
    setDrag(null);
    if (drop) commit(moved(ids, drag.id, drag.over), drag.id);
  };

  /*
   * Escape cancels a drag, not the drawer. During a pointer drag focus is not
   * inside this list, so a handler on it never sees the key, and the dialog's
   * native `cancel` (the default action of an Escape keydown) would close the
   * whole drawer and discard the draft. Catch the key on the window in the
   * capture phase, before anything else, and only while a drag is live.
   */
  const dragActive = drag !== null;
  useEffect(() => {
    if (!dragActive) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      setDrag(null);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [dragActive]);

  // The rows other than the dragged one, so the drop line can be placed.
  const others = drag === null ? ids : ids.filter((id) => id !== drag.id);

  return (
    <>
      <ul className="flex flex-col gap-1.5" data-dragging={drag === null ? undefined : 'true'}>
        {widgets.map((widget, index) => {
          const Icon = widget.icon;
          const dragging = drag?.id === widget.id;
          const slot = others.indexOf(widget.id);
          const lineBefore = drag !== null && !dragging && slot === drag.over;
          const lineAfter =
            drag !== null && !dragging && slot === others.length - 1 && drag.over === others.length;
          return (
            <li
              key={widget.id}
              ref={(node: HTMLLIElement | null) => {
                if (node) rows.current.set(widget.id, node);
                else rows.current.delete(widget.id);
              }}
              data-arrange-id={widget.id}
              className="relative"
            >
              {lineBefore ? <DropLine edge="top" /> : null}
              <div
                style={dragging ? { transform: `translateY(${String(drag.dy)}px)` } : undefined}
                className={cn(
                  'flex items-center gap-2 rounded-surface border bg-surface px-2 py-1.5',
                  'transition-[box-shadow,border-color,background-color] duration-base ease-out',
                  dragging
                    ? 'relative z-10 border-primary bg-primary-subtle shadow-popover'
                    : 'border-border hover:border-border-strong',
                )}
              >
                <span
                  aria-hidden="true"
                  data-testid={`arrange-handle-${widget.id}`}
                  onPointerDown={(event) => {
                    onPointerDown(event, widget.id);
                  }}
                  onPointerMove={onPointerMove}
                  onPointerUp={(event) => {
                    endDrag(event, true);
                  }}
                  onPointerCancel={(event) => {
                    endDrag(event, false);
                  }}
                  className={cn(
                    'flex h-8 w-6 shrink-0 touch-none select-none items-center justify-center rounded-control text-text-secondary',
                    'hover:bg-surface-sunken hover:text-text-primary',
                    dragging ? 'cursor-grabbing' : 'cursor-grab',
                  )}
                >
                  <GripVertical className="h-4 w-4" strokeWidth={1.75} />
                </span>
                <span
                  aria-hidden="true"
                  className={cn(
                    'flex h-7 w-7 shrink-0 items-center justify-center rounded-surface',
                    toneOf(widget),
                  )}
                >
                  <Icon className="h-3.5 w-3.5" strokeWidth={1.75} />
                </span>
                <span className="min-w-0 flex-1 truncate text-body-sm font-medium text-text-primary">
                  {widget.title}
                </span>
                <span className="text-caption tabular-nums text-text-secondary" aria-hidden="true">
                  {index + 1}
                </span>
                <IconButton
                  ref={(node: HTMLButtonElement | null) => {
                    if (node) buttons.current.set(`${widget.id}:up`, node);
                    else buttons.current.delete(`${widget.id}:up`);
                  }}
                  icon={ChevronUp}
                  size="sm"
                  variant="ghost"
                  aria-label={t('dashboard.moveUp', { title: widget.title })}
                  disabled={index === 0}
                  onClick={() => {
                    step(widget.id, 'up');
                  }}
                />
                <IconButton
                  ref={(node: HTMLButtonElement | null) => {
                    if (node) buttons.current.set(`${widget.id}:down`, node);
                    else buttons.current.delete(`${widget.id}:down`);
                  }}
                  icon={ChevronDown}
                  size="sm"
                  variant="ghost"
                  aria-label={t('dashboard.moveDown', { title: widget.title })}
                  disabled={index === widgets.length - 1}
                  onClick={() => {
                    step(widget.id, 'down');
                  }}
                />
              </div>
              {lineAfter ? <DropLine edge="bottom" /> : null}
            </li>
          );
        })}
      </ul>
      <p aria-live="polite" className="sr-only">
        {announcement}
      </p>
    </>
  );
}

function DropLine({ edge }: { edge: 'top' | 'bottom' }) {
  return (
    <span
      aria-hidden="true"
      data-testid="arrange-drop-line"
      className={cn(
        'pointer-events-none absolute inset-x-1 h-0.5 rounded-pill bg-primary',
        edge === 'top' ? '-top-1' : '-bottom-1',
      )}
    />
  );
}
