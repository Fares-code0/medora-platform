import { AlertCircle } from 'lucide-react';

import { isNotConnected } from '@/api/http';
import { useT, type MessageKey } from '@/i18n';
import { isApiError } from '@/types/api';
import { cn } from '@/utils/cn';

/**
 * The 403 refusals that say *why* in a stable code, not just "forbidden"
 * (#37, #33). Each names a state of the account's hospital or clinical
 * context that Retry alone does not change, so the generic "Couldn't load
 * this section" would send the reader nowhere.
 *
 * - `hospital_scope_required` (`@HospitalScope()` routes): the data belongs
 *   to one hospital and the session is not scoped to one — a Platform Admin
 *   on a hospital function, or an account between hospitals.
 * - `clinical_standing_required` (`authorization.guard.ts`, F-09): the
 *   account does not currently hold clinical standing, so clinical routes
 *   are closed to it.
 *
 * Any other code, and any code this client does not know, keeps the
 * default wording. The wording states what the server answered, not why the
 * account is in that state, which the client does not know.
 */
const HOSPITAL_REFUSALS: Readonly<Record<string, { title: MessageKey; body: MessageKey }>> = {
  hospital_scope_required: {
    title: 'ui.refusal.hospitalScope.title',
    body: 'ui.refusal.hospitalScope.body',
  },
  clinical_standing_required: {
    title: 'ui.refusal.clinicalStanding.title',
    body: 'ui.refusal.clinicalStanding.body',
  },
};

function hospitalRefusal(error: unknown): { title: MessageKey; body: MessageKey } | undefined {
  if (!isApiError(error) || error.kind !== 'forbidden' || error.code === undefined) return undefined;
  return Object.prototype.hasOwnProperty.call(HOSPITAL_REFUSALS, error.code)
    ? HOSPITAL_REFUSALS[error.code]
    : undefined;
}

/**
 * Section/widget error state — DS §8.33.
 * One failed widget never takes down the page; every error offers Retry.
 *
 * ## The title is a paragraph, not a heading — unless it is the page
 *
 * A widget that failed inside a working page should not add a heading to
 * that page's outline: it is one broken card among several, and a reader
 * skimming by heading would be sent to it. `role="alert"` is what announces
 * it, and that is enough.
 *
 * A detail route that could not load is the other case — the error is all
 * there is, and rendering it without a heading left four pages with no `h1`.
 * Those pass `headingLevel="h1"`.
 */
interface ErrorStateProps {
  title?: string;
  description?: string;
  onRetry?: (() => void) | undefined;
  /**
   * The failure itself, when the caller has it. Two cases read it:
   *
   * - a feature with no backend in a live build (`notConnected`), which is
   *   not a failure to retry and must not read as one — it gets its own
   *   wording and no Retry button, since retrying cannot connect a server
   *   that does not exist yet;
   * - a 403 whose code names the hospital or clinical context
   *   (`HOSPITAL_REFUSALS`). Its wording is used only where the caller gave
   *   none, so a screen that already explains the code keeps its own words.
   *   Retry stays: the account's context can change during the session.
   */
  error?: unknown;
  /**
   * Promotes the title from a paragraph to a heading. Omit it for a widget
   * inside a page that has its own; pass `h1` when this component is the
   * whole page.
   */
  headingLevel?: 'h1' | 'h2' | 'h3' | 'p';
  className?: string;
}

export function ErrorState({
  title,
  description,
  onRetry,
  error,
  headingLevel: Heading = 'p',
  className,
}: ErrorStateProps) {
  const t = useT();
  const unconnected = isNotConnected(error);
  const refusal = unconnected ? undefined : hospitalRefusal(error);
  const shownTitle = unconnected
    ? t('ui.notConnected')
    : (title ?? (refusal === undefined ? t('ui.sectionLoadError') : t(refusal.title)));
  const shownDescription = unconnected
    ? t('ui.notConnectedBody')
    : (description ?? (refusal === undefined ? undefined : t(refusal.body)));
  const retry = unconnected ? undefined : onRetry;
  return (
    <div
      role="alert"
      className={cn(
        'flex flex-col items-center justify-center gap-1.5 rounded-surface border border-border bg-surface p-8 text-center',
        className,
      )}
    >
      <span
        aria-hidden="true"
        className="mb-1.5 flex h-10 w-10 items-center justify-center rounded-pill bg-error-subtle text-error"
      >
        <AlertCircle className="h-5 w-5" strokeWidth={1.75} />
      </span>
      <Heading className="text-body-sm font-semibold text-text-primary">{shownTitle}</Heading>
      {shownDescription ? (
        <p className="text-body-sm text-text-secondary">{shownDescription}</p>
      ) : null}
      {retry ? (
        <button
          type="button"
          onClick={retry}
          className="mt-2 inline-flex h-8 items-center rounded-surface border border-border-strong bg-surface px-3 text-body-sm font-medium text-primary transition-colors duration-fast hover:bg-surface-sunken active:scale-[0.98]"
        >
          {t('ui.retry')}
        </button>
      ) : null}
    </div>
  );
}
