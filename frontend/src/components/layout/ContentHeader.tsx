import type { ReactNode } from 'react';

import { type LucideIcon } from 'lucide-react';

import { cn } from '@/utils/cn';

import { PAGE_TITLE_CLASS } from './page-title';

/**
 * ContentHeader — the page's header band: its breadcrumb, its one `h1`, and
 * its page-level actions.
 *
 * ── No visible page title ────────────────────────────────────────────
 * The breadcrumb above already names the screen ("Overview › Appointments"),
 * so the large title and its module icon chip beneath it repeated it and cost
 * a row of height on every page. They are no longer drawn: the title is still
 * rendered as the page's single `h1`, but screen-reader-only, so assistive
 * technology keeps the page heading and its document outline. `icon` and
 * `tone` are accepted for compatibility and not rendered.
 *
 * - The actions keep their own row at the end of the line (logical, so it
 *   mirrors in RTL) and wrap on a phone instead of overflowing. With no
 *   actions and no caption the band is just the breadcrumb.
 * - `caption` renders only with `showCaption`, for a band whose caption is
 *   real information rather than a tagline: a clinical detail page's record
 *   summary and patient name, a settings page's scope, and the dashboard
 *   greeting's day summary.
 * - `showTitle` keeps the title visible. Only the dashboard greeting uses it:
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
  /** Draw the title visibly (the dashboard greeting only). Off by default. */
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
  const heading = <h1 className={showTitle ? PAGE_TITLE_CLASS : 'sr-only'}>{title}</h1>;

  return (
    <header className={cn('flex flex-col gap-1.5', className)}>
      {hasContent(breadcrumb) ? breadcrumb : null}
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
            // Wraps beneath the caption instead of overflowing on a phone.
            <div className="flex max-w-full flex-wrap items-center gap-2">{actions}</div>
          ) : null}
        </div>
      ) : (
        heading
      )}
    </header>
  );
}
