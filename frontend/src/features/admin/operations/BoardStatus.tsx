import { RefreshCw } from 'lucide-react';

import { Alert } from '@/components/feedback';
import { Button } from '@/components/ui';
import { formatDateWith, useT } from '@/i18n';

import type { BoardFreshness } from './useLiveBoard';

const time = (at: Date) =>
  formatDateWith(at, { hour: '2-digit', minute: '2-digit', second: '2-digit' });

/** When the board was read, a Refresh, and a warning once the rows may be old. */
export function BoardStatus({
  freshness: { updatedAt, refreshing, stale, refresh },
}: {
  freshness: BoardFreshness;
}) {
  const t = useT();
  return (
    <div className="mb-4 flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-caption text-text-secondary">
          {updatedAt === null ? null : t('admin.board.updatedAt', { time: time(updatedAt) })}
        </p>
        <Button
          variant="ghost"
          size="sm"
          leadingIcon={RefreshCw}
          loading={refreshing}
          onClick={refresh}
        >
          {t('admin.board.refresh')}
        </Button>
      </div>
      {stale === null ? null : (
        <Alert
          variant="warning"
          title={t(stale === 'offline' ? 'admin.board.offline.title' : 'admin.board.stale.title')}
        >
          {t(updatedAt === null ? 'admin.board.offline.empty' : 'admin.board.stale.body')}
        </Alert>
      )}
    </div>
  );
}
