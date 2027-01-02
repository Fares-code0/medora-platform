import { useEffect, useRef } from 'react';
import type { ReactNode } from 'react';

import { Logo } from '@/shared/components/branding';
import { cn } from '@/utils/cn';

/**
 * AuthCard — the centered content column shared by every auth page.
 * Renders the brand mark above the content at every width (the layout has no
 * separate brand panel), a title/subtitle header, and the page body.
 * Presentational only.
 *
 * `surface="card"` sets the content on the EMR white card (ADR-0005): a
 * `surface` panel with its 1px `border` and `shadow-card` on the gray page,
 * the footer divided off inside it — the same card the signed-in app uses.
 * `plain` (the default) is the open column every other auth page keeps.
 */
export interface AuthCardProps {
  title: string;
  subtitle?: string | undefined;
  /** Hide the inline logo when the surrounding layout already shows one. */
  showLogo?: boolean;
  children: ReactNode;
  footer?: ReactNode;
  surface?: 'plain' | 'card';
  /** Move the focus to the title, for a step that replaces another on one page. */
  focusTitle?: boolean;
}

export function AuthCard({
  title,
  subtitle,
  showLogo = true,
  children,
  footer,
  surface = 'plain',
  focusTitle = false,
}: AuthCardProps) {
  const titleRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (focusTitle) titleRef.current?.focus();
  }, [focusTitle]);
  const card = surface === 'card';
  return (
    // Above the decorative backdrop layer the auth screens draw behind it.
    <div className="relative z-[1] w-full max-w-md">
      {showLogo ? (
        <div className="mb-8 flex justify-center">
          <Logo size="lg" label="Medora" />
        </div>
      ) : null}
      <div
        className={cn(
          card && 'rounded-surface border border-border bg-surface p-6 shadow-card',
        )}
      >
        <div className="mb-6 text-center sm:text-start">
          <h1
            ref={titleRef}
            tabIndex={focusTitle ? -1 : undefined}
            className="text-h3 font-semibold text-text-primary focus:outline-none"
          >
            {title}
          </h1>
          {subtitle ? <p className="mt-1.5 text-body-sm text-text-secondary">{subtitle}</p> : null}
        </div>
        {children}
        {footer ? (
          <div className={cn('mt-6', card && 'border-t border-border pt-5')}>{footer}</div>
        ) : null}
      </div>
    </div>
  );
}
