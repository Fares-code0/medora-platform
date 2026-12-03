import { Link, useRouteError } from 'react-router-dom';

import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { useT } from '@/i18n';
import { routes } from '@/routes';
import { Logo } from '@/shared/components/branding';

/**
 * Full-page error patterns — DS §8.33 (404 / 403 / route error).
 * Plain-language copy: what happened, what to do next. Support reference
 * codes appear as secondary captions only.
 *
 * The shell names the browser tab from the same `title` it renders as the
 * `h1`, so a 404 in history is distinguishable from a 403 (WCAG 2.4.2). The
 * 403, 404 and route-error pages are all translated (`errorPage.*`): every
 * staff role meets them, and none of their copy is clinical (#49).
 */

function ErrorPageShell({
  code,
  title,
  description,
}: {
  code: string;
  title: string;
  description: string;
}) {
  const t = useT();
  useDocumentTitle(title);

  return (
    <div className="flex min-h-dvh flex-col items-center justify-center gap-3 bg-background p-6 text-center">
      <Logo size="md" label="Medora" className="mb-6" />
      <p className="font-mono text-caption text-text-tertiary">{code}</p>
      <h1 className="text-h2 font-semibold text-text-primary">{title}</h1>
      <p className="max-w-prose text-body text-text-secondary">{description}</p>
      <Link
        to={routes.root}
        className="mt-4 rounded-surface bg-primary-fill px-5 py-3 text-body-sm font-semibold text-primary-fill-text transition-colors duration-fast hover:bg-primary-fill-hover"
      >
        {t('errorPage.goToDashboard')}
      </Link>
    </div>
  );
}

export function NotFoundPage() {
  const t = useT();
  return (
    <ErrorPageShell
      code="404"
      title={t('errorPage.notFound.title')}
      description={t('errorPage.notFound.description')}
    />
  );
}

export function ForbiddenPage() {
  const t = useT();
  return (
    <ErrorPageShell
      code="403"
      title={t('errorPage.forbidden.title')}
      description={t('errorPage.forbidden.description')}
    />
  );
}

export function RouteErrorPage() {
  const error = useRouteError();
  const t = useT();
  console.error('Route error', error);
  return (
    <ErrorPageShell
      code={t('errorPage.routeError.code')}
      title={t('errorPage.routeError.title')}
      description={t('errorPage.routeError.description')}
    />
  );
}
