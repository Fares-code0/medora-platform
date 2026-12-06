import { Badge, type BadgeVariant } from '@/components/ui';
import { useT } from '@/i18n';

import { STATUS_KEY } from '../model/entities';

const VARIANT: Readonly<Record<string, BadgeVariant>> = {
  ACTIVE: 'success',
  INACTIVE: 'neutral',
  SUSPENDED: 'warning',
};

/** The server's status, in words; a value this client does not know is shown as sent. */
export function StatusBadge({ status }: { status: string }) {
  const t = useT();
  const key = STATUS_KEY[status];
  return (
    <Badge variant={VARIANT[status] ?? 'neutral'}>{key === undefined ? status : t(key)}</Badge>
  );
}
