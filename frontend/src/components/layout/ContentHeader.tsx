import type { ReactNode } from 'react';

import { type LucideIcon } from 'lucide-react';

import { cn } from '@/utils/cn';

import { PAGE_TITLE_CLASS, PHONE_PAGE_TITLE_CLASS } from './page-title';

/**
 * ContentHeader — the page's header band: its breadcrumb, its one `h1`, and
 * its page-level actions.
 *
 * ── The title is drawn on phones only ────────────────────────────────
 * From md up the navbar's breadcrumb already names the screen ("Overview ›
 * Appointments"), so a large title beneath it repeated it and cost a row of
 * height on every page: there the `h1` is screen-reader-only. Below md the
 * navbar shows the logo instead of the breadcrumb, which left a phone with
 * nothing saying which page it was on, so the same `h1` is drawn. It is one
 * element either way, never two headings. A page that passes its own
 * `breadcrumb` keeps the trail above the title on a phone, minus the last
 * crumb, which would say the title twice. `icon` and `tone` are accepted for
 * compatibility and not rendered.
 *
 * - The actions keep their own row at the end of the line (logical, so it
 *   mirrors in RTL) and wrap on a phone instead of overflowing. With no
 *   actions and no caption the band is just the breadcrumb.
 * - `caption` renders only with `showCaption`, for a band whose caption is
 *   real information rather than a tagline: a clinical detail page's record
 *   summary and patient name, a settings page's scope, and the dashboard
 *   greeting's day summary.
 * - `showTitle` keeps the title visible at every width. Only the dashboard greeting uses it:
 *   its "Good morning, Name" is a welcome line, not the page title the
 *   breadcrumb repeats.
 */
export type ContentHeaderTone =
  'primary' | 'secondary' | 'success' | 'warning' | 'error' | 'info' | 'ai' | 'neutral';

export interface ContentHeaderProps {
  title: string;
  /** Shown only with `showCaption`. */
  caption?: string | undefined;
  breadcrumb?: ReactNode;
  actions?: ReactNode;
  /** Accepted for compatibility; no longer rendered. */
  icon?: LucideIcon | undefined;
  /** Accepted for compatibility; no longer rendered. */
  tone?: ContentHeaderTone;
  /**
   * Render `caption`. Off by default: only for a caption that is information
   * the page needs near the top (see the module docblock).
   */
  showCaption?: boolean;
  /** Draw the title at every width (the dashboard greeting only). Off by default. */
  showTitle?: boolean;
  className?: string;
}

function hasContent(node: ReactNode): boolean {
  return node !== undefined && node !== null && node !== false && node !== '';
}

export function ContentHeader({
  title,
  caption,
  breadcrumb,
  actions,
  showCaption = false,
  showTitle = false,
  className,
}: ContentHeaderProps) {
  const visibleCaption = showCaption && caption !== undefined && caption !== '' ? caption : null;
  const hasActions = hasContent(actions);
  const heading = <h1 className={showTitle ? PAGE_TITLE_CLASS : PHONE_PAGE_TITLE_CLASS}>{title}</h1>;

  return (
    <header className={cn('flex flex-col gap-1.5', className)}>
      {hasContent(breadcrumb) ? (
        <div className="[&_[aria-current=page]]:sr-only md:[&_[aria-current=page]]:not-sr-only">
          {breadcrumb}
        </div>
      ) : null}
      {showTitle || visibleCaption !== null || hasActions ? (
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
          <div className="min-w-0">
            {heading}
            {visibleCaption === null ? null : (
              <p className={cn('text-body-sm text-text-secondary', showTitle && 'mt-0.5')}>
                {visibleCaption}
              </p>
            )}
          </div>
          {hasActions ? (
            // Wraps beneath the caption instead of overflowing on a phone. A
            // button wider than the whole row (200% text) takes two lines.
            <div className="flex max-w-full flex-wrap items-center gap-2 [&>button]:max-w-full [&>button]:whitespace-normal [&>button.h-7]:h-auto [&>button.h-7]:min-h-7 [&>button.h-8]:h-auto [&>button.h-8]:min-h-8">{actions}</div>
          ) : null}
        </div>
      ) : (
        heading
      )}
    </header>
  );
}
