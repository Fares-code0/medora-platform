import { Button } from '@/components/ui';
import { useT } from '@/i18n';

export interface StaleNoticeProps {
  /** The browser is offline, so the refresh is waiting rather than failing. */
  paused: boolean;
  /** The last refresh failed; what is on screen is from the one before. */
  failed: boolean;
  refreshing: boolean;
  onRefresh: () => void;
}

/**
 * Says that the messages on screen could not be refreshed. They stay on
 * screen: replacing them would also take away what is being typed.
 */
export function StaleNotice({ paused, failed, refreshing, onRefresh }: StaleNoticeProps) {
  const t = useT();
  if (!paused && !failed) return null;
  return (
    <div
      role="status"
      className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-border bg-warning-subtle px-4 py-1.5"
    >
      <p className="min-w-0 flex-1 text-caption text-text-primary">
        {t(paused ? 'messaging.stale.offline' : 'messaging.stale.failed')}
      </p>
      {paused ? null : (
        <Button
          variant="ghost"
          size="sm"
          loading={refreshing}
          aria-label={t('messaging.stale.refreshLabel')}
          onClick={onRefresh}
        >
          {t('messaging.stale.refresh')}
        </Button>
      )}
    </div>
  );
}
