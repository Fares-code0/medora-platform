import { Navigate, Outlet } from 'react-router-dom';

import { useAuth } from '@/app/providers';
import { Spinner } from '@/components/feedback';
import { Button } from '@/components/ui';
import { APP_NAME } from '@/constants';
import { useAdminScope } from '@/hooks/useAdminScope';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { useT } from '@/i18n';
import { routes } from '@/routes';
import { Logo } from '@/shared/components/branding';

export type AdminTier = 'platform' | 'hospital';

const HOME: { readonly [T in AdminTier]: string } = {
  platform: routes.admin.root,
  hospital: routes.hospitalAdmin.root,
};

/**
 * Lets an administrator into one tier's workspace (#120) — inside
 * `RequireRole role="admin"`, so only the scope is decided here.
 *
 * - The matching scope renders the area.
 * - The other tier's scope is sent to its own home, so a Hospital Admin who
 *   opens an `/admin` URL lands in `/hospital-admin` and never sees the
 *   platform tier's screens (and the reverse, until #121 gives a Platform
 *   Admin an explicit way into one hospital).
 * - No scope, or an answer the client cannot read, renders an explanation
 *   in place: no workspace, and no redirect that could loop between the two.
 * - While the session is read, a spinner; on failure, a retry. Neither tier
 *   is ever assumed.
 *
 * This mirrors the server and does not replace it: the API refuses a
 * platform route to a Hospital Admin and every administrative route to an
 * administrator with no scope, whatever is rendered here.
 */
export function RequireAdminScope({ tier }: { tier: AdminTier }) {
  const state = useAdminScope();
  const t = useT();

  if (state.status === 'loading') {
    return (
      <div className="flex min-h-dvh items-center justify-center bg-background">
        <Spinner size="lg" label={t('adminScope.loading')} />
      </div>
    );
  }

  if (state.status === 'error') {
    return (
      <ScopeNotice
        title={t('adminScope.error.title')}
        description={t('adminScope.error.description')}
        onRetry={state.retry}
      />
    );
  }

  if (state.scope === null) {
    return (
      <ScopeNotice
        title={t('adminScope.none.title')}
        description={t('adminScope.none.description')}
      />
    );
  }

  if (state.scope.type !== tier) return <Navigate to={HOME[state.scope.type]} replace />;

  return <Outlet />;
}

function ScopeNotice({
  title,
  description,
  onRetry,
}: {
  title: string;
  description: string;
  onRetry?: () => void;
}) {
  const t = useT();
  const { logout } = useAuth();
  useDocumentTitle(title);

  return (
    <div
      className="flex min-h-dvh flex-col items-center justify-center gap-3 bg-background p-6 text-center"
      data-testid="admin-scope-notice"
    >
      <Logo size="md" label={APP_NAME} className="mb-6" />
      <h1 className="text-h2 font-semibold text-text-primary">{title}</h1>
      <p className="max-w-prose text-body text-text-secondary">{description}</p>
      <div className="mt-4 flex flex-wrap justify-center gap-3">
        {onRetry === undefined ? null : <Button onClick={onRetry}>{t('state.retry')}</Button>}
        <Button variant="secondary" onClick={() => void logout()}>
          {t('shell.signOut')}
        </Button>
      </div>
    </div>
  );
}
