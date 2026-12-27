import { useCallback, useEffect, useId, useRef, useState } from 'react';
import type { KeyboardEvent, ReactNode } from 'react';

import { m } from 'framer-motion';

import { useIsRtl } from '@/i18n';
import { cn } from '@/utils/cn';

/**
 * Tabs — DS §8.20.
 * Line style (default) with a sliding 2px underline; enclosed style for
 * tight toggles. Roving tabindex, Left/Right/Home/End (Left/Right follow the
 * visual order, so they swap in right-to-left languages) with automatic
 * activation. Maximum 6 tabs; overflow scrolls horizontally, and an edge with
 * more tabs past it fades out so a cut-off row does not look complete. Tabs switch
 * views; they never trigger actions.
 */
export interface TabItem {
  readonly value: string;
  readonly label: string;
  readonly count?: number;
  readonly disabled?: boolean;
  /** Optional panel; when present the active panel renders below the list. */
  readonly content?: ReactNode;
}

export interface TabsProps {
  items: readonly TabItem[];
  value: string;
  onValueChange: (value: string) => void;
  variant?: 'line' | 'enclosed';
  'aria-label': string;
  className?: string;
}

export function Tabs({
  items,
  value,
  onValueChange,
  variant = 'line',
  'aria-label': ariaLabel,
  className,
}: TabsProps) {
  const rtl = useIsRtl();
  const baseId = useId();
  const tabRefs = useRef(new Map<string, HTMLButtonElement>());
  const enabled = items.filter((item) => !item.disabled);
  const active = items.find((item) => item.value === value);

  // Keep the selected tab inside the scrollport on narrow screens. Scrolls
  // only the tablist (inline axis), never the page.
  useEffect(() => {
    const node = tabRefs.current.get(value);
    const list = node?.parentElement;
    if (!node || !list || list.scrollWidth <= list.clientWidth) return;
    // Rect deltas, not offsetLeft: correct whatever the offset parent is, and
    // in RTL too (a positive scrollLeft delta always moves the view rightward).
    const listRect = list.getBoundingClientRect();
    const tabRect = node.getBoundingClientRect();
    const margin = 8;
    if (tabRect.left < listRect.left) {
      list.scrollLeft -= listRect.left - tabRect.left + margin;
    } else if (tabRect.right > listRect.right) {
      list.scrollLeft += tabRect.right - listRect.right + margin;
    }
  }, [value]);

  // Which physical edges have tabs past them. Physical, because the mask is:
  // `scrollLeft` runs from 0 down to negative in RTL.
  const listRef = useRef<HTMLDivElement>(null);
  const [cutOff, setCutOff] = useState({ left: false, right: false });
  const measure = useCallback(() => {
    const list = listRef.current;
    if (!list) return;
    const hidden = list.scrollWidth - list.clientWidth;
    const fromLeft = rtl ? hidden + list.scrollLeft : list.scrollLeft;
    const left = hidden > 1 && fromLeft > 1;
    const right = hidden > 1 && hidden - fromLeft > 1;
    setCutOff((now) => (now.left === left && now.right === right ? now : { left, right }));
  }, [rtl]);

  useEffect(() => {
    measure();
    const list = listRef.current;
    if (!list || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(list);
    return () => observer.disconnect();
  }, [measure, items]);

  const mask =
    cutOff.left || cutOff.right
      ? `linear-gradient(to right, ${cutOff.left ? 'transparent' : 'black'}, black 28px, black calc(100% - 28px), ${cutOff.right ? 'transparent' : 'black'})`
      : undefined;

  const activate = (tabValue: string) => {
    onValueChange(tabValue);
    tabRefs.current.get(tabValue)?.focus();
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (enabled.length === 0) return;
    const index = enabled.findIndex((item) => item.value === value);
    switch (event.key) {
      case rtl ? 'ArrowLeft' : 'ArrowRight':
        event.preventDefault();
        activate(enabled[(index + 1) % enabled.length]?.value ?? value);
        break;
      case rtl ? 'ArrowRight' : 'ArrowLeft':
        event.preventDefault();
        activate(enabled[(index - 1 + enabled.length) % enabled.length]?.value ?? value);
        break;
      case 'Home':
        event.preventDefault();
        activate(enabled[0]?.value ?? value);
        break;
      case 'End':
        event.preventDefault();
        activate(enabled[enabled.length - 1]?.value ?? value);
        break;
    }
  };

  return (
    <div className={className}>
      <div
        ref={listRef}
        role="tablist"
        onScroll={measure}
        style={mask === undefined ? undefined : { maskImage: mask, WebkitMaskImage: mask }}
        aria-label={ariaLabel}
        onKeyDown={onKeyDown}
        className={cn(
          // Horizontal-only scroll: overflow-x:auto alone computes overflow-y:auto too.
          'flex max-w-full overflow-x-auto overflow-y-hidden overscroll-x-contain [-webkit-overflow-scrolling:touch]',
          variant === 'line'
            ? // The baseline is an inset shadow, not border-bottom: it then sits
              // inside the scrollport, so the bottom-0 underline overlays it
              // exactly as the old -bottom-px one overlaid the border — without
              // spilling out and creating vertical overflow.
              'gap-4 shadow-[inset_0_-1px_0_var(--color-border)]'
            : 'w-fit gap-1 rounded-surface bg-surface-sunken p-0.5',
        )}
      >
        {items.map((item) => {
          const selected = item.value === value;
          return (
            <button
              key={item.value}
              ref={(node) => {
                if (node) tabRefs.current.set(item.value, node);
                else tabRefs.current.delete(item.value);
              }}
              type="button"
              role="tab"
              id={`${baseId}-tab-${item.value}`}
              aria-selected={selected}
              aria-controls={
                item.content !== undefined ? `${baseId}-panel-${item.value}` : undefined
              }
              tabIndex={selected ? 0 : -1}
              disabled={item.disabled}
              onClick={() => onValueChange(item.value)}
              className={cn(
                // The tablist clips vertically, so the focus ring is drawn inset.
                'relative inline-flex shrink-0 focus-visible:shadow-[inset_0_0_0_2px_var(--color-focus-ring)] items-center gap-2 whitespace-nowrap text-body-sm font-medium',
                'transition-colors duration-fast ease-out disabled:cursor-not-allowed disabled:text-text-disabled',
                variant === 'line'
                  ? cn(
                      'h-11 px-1',
                      selected
                        ? 'text-tab-active-text'
                        : 'text-text-secondary hover:text-text-primary',
                    )
                  : cn(
                      'touch-target h-9 rounded-control px-3 [--touch-y:4px]',
                      selected
                        ? // The edge is the ONLY thing separating the active
                          // tab from its own track: surface on surface-sunken
                          // is 1.11:1 in light and 1.14:1 in dark. Without it
                          // the selected tab is invisible, so this is spelled
                          // explicitly rather than left to a deprecated alias.
                          'bg-surface text-tab-active-text ring-1 ring-border'
                        : 'text-text-secondary hover:text-text-primary',
                    ),
              )}
            >
              {item.label}
              {item.count !== undefined ? (
                <span className="rounded-pill bg-surface-sunken px-1.5 text-caption font-semibold text-text-secondary tabular-nums">
                  {item.count}
                </span>
              ) : null}
              {variant === 'line' && selected ? (
                <m.span
                  layoutId={`${baseId}-underline`}
                  aria-hidden="true"
                  className="absolute inset-x-0 bottom-0 h-0.5 rounded-pill bg-tab-indicator"
                  transition={{ duration: 0.2, ease: [0.4, 0, 0.2, 1] }}
                />
              ) : null}
            </button>
          );
        })}
      </div>
      {active?.content !== undefined ? (
        <div
          role="tabpanel"
          id={`${baseId}-panel-${active.value}`}
          aria-labelledby={`${baseId}-tab-${active.value}`}
          tabIndex={0}
          className="pt-4 focus:outline-none"
        >
          {active.content}
        </div>
      ) : null}
    </div>
  );
}
