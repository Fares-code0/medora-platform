import { useCallback, useState } from 'react';

import { followSignedUrl } from '@/api/signed-url';
import { useToast } from '@/app/providers';
import { isolate, useT, type MessageKey } from '@/i18n';

import type { ResolvedAttachment } from '../model/record-service';
import type { RecordAttachment } from '../model/types';
import { recordService } from '../service';

const REFUSAL: Readonly<Record<Exclude<ResolvedAttachment['kind'], 'ready'>, MessageKey>> = {
  'scan-pending': 'recordAttachments.refused.scanPending',
  'no-storage': 'recordAttachments.noStorage.body',
  'not-found': 'recordAttachments.refused.notFound',
  forbidden: 'recordAttachments.refused.forbidden',
  'unsafe-link': 'recordAttachments.refused.unsafeLink',
};

/**
 * Opens a file attached to one record (API §6.7). The link is asked for per
 * click because it is short-lived. The only two outcomes are the stored file
 * or a message saying why there is none; nothing is generated in its place.
 *
 * The API signs every link as an attachment, so a browser may save the file
 * on "View" too. That is the server's disposition, not this client's.
 */
export function useRecordAttachmentAccess(recordId: string) {
  const t = useT();
  const { toast } = useToast();
  const [pendingId, setPendingId] = useState<string | null>(null);

  const open = useCallback(
    (attachment: RecordAttachment, how: 'view' | 'download') => {
      const refuse = (reason: MessageKey) =>
        toast({
          variant: 'error',
          title: t('recordAttachments.refused.title', { name: isolate(attachment.name) }),
          description: t(reason),
        });
      setPendingId(attachment.id);
      recordService
        .resolveAttachment(recordId, attachment.id)
        .then((resolved) => {
          if (resolved.kind === 'ready') {
            followSignedUrl(resolved.url, attachment.name, how === 'download');
          } else {
            refuse(REFUSAL[resolved.kind]);
          }
        })
        .catch(() => refuse('recordAttachments.refused.failed'))
        .finally(() => setPendingId(null));
    },
    [recordId, t, toast],
  );

  return { pendingId, open };
}
