import { memo } from 'react';

import {
  Check,
  CheckCheck,
  Clock3,
  Copy,
  Download,
  FileText,
  Pencil,
  Image as ImageIcon,
  RefreshCw,
  TriangleAlert,
} from 'lucide-react';

import { Avatar, IconButton, Tooltip } from '@/components/ui';
import {
  ME_ID,
  type ChatMessage,
  type Contact,
  type MessageAttachment,
  type MessageStatus,
} from '@/features/shared-domain/conversations';
import { formatDateWith, useT, type MessageKey } from '@/i18n';
import { cn } from '@/utils/cn';

import { MessageBody } from './MessageBody';

/**
 * One chat bubble — DS chat pattern for the messaging workspace.
 * Own messages align right in primary-subtle; others align left on
 * surface. Consecutive-author grouping hides the avatar/name repeat.
 * Delivery state renders as tick icons (with text for screen readers);
 * failed messages offer Retry. Memoized — the list re-renders on every
 * keystroke in the composer otherwise.
 */

function timeLabel(iso: string): string {
  return formatDateWith(iso, { hour: '2-digit', minute: '2-digit' });
}

const STATUS_META: Record<
  Exclude<MessageStatus, 'failed'>,
  { readonly labelKey: MessageKey; readonly icon: typeof Check; readonly className: string }
> = {
  sending: { labelKey: 'messaging.bubble.sending', icon: Clock3, className: 'text-text-disabled' },
  sent: { labelKey: 'messaging.bubble.sent', icon: Check, className: 'text-text-tertiary' },
  delivered: {
    labelKey: 'messaging.bubble.delivered',
    icon: CheckCheck,
    className: 'text-text-tertiary',
  },
  read: { labelKey: 'messaging.bubble.read', icon: CheckCheck, className: 'text-primary' },
};

export interface MessageBubbleProps {
  message: ChatMessage;
  /** The author, resolved by the workspace from the port's contacts; unused for your own. */
  author: Contact | undefined;
  /** True when the previous message has the same author within 5 min. */
  grouped: boolean;
  onCopy: (body: string) => void;
  onRetry: (message: ChatMessage) => void;
  /** A send is under way in this thread, so Retry waits for its answer. */
  retryDisabled?: boolean;
  /** Offered only on your own sent text message, inside the edit window (the workspace decides). */
  onEdit?: ((message: ChatMessage) => void) | undefined;
  /**
   * Fetches an attachment's signed link and follows it. Absent where the
   * transport has no file store; never offered on an unsent (failed) copy.
   */
  onOpenAttachment?: ((attachment: MessageAttachment) => void) | undefined;
  /** The attachment whose link is being fetched, so its button shows progress. */
  openingAttachmentId?: string | null;
}

export const MessageBubble = memo(function MessageBubble({
  message,
  author: resolvedAuthor,
  grouped,
  onCopy,
  onRetry,
  retryDisabled = false,
  onEdit,
  onOpenAttachment,
  openingAttachmentId = null,
}: MessageBubbleProps) {
  const t = useT();
  const isMine = message.authorId === ME_ID;
  const author = isMine ? undefined : resolvedAuthor;

  if (message.kind === 'system') {
    return (
      <div role="status" className="my-1 flex justify-center px-4">
        <p className="rounded-pill bg-surface-sunken px-3 py-1 text-center text-caption text-text-tertiary">
          {message.body}
        </p>
      </div>
    );
  }

  const failed = message.status === 'failed';
  const status = failed ? null : STATUS_META[message.status];

  return (
    <div
      className={cn(
        'group flex gap-2.5 px-4',
        isMine ? 'flex-row-reverse' : 'flex-row',
        grouped ? 'mt-0.5' : 'mt-3',
      )}
    >
      {!isMine ? (
        <div className="w-7 shrink-0">
          {!grouped ? (
            <Avatar
              name={author?.name ?? t('messaging.bubble.unknownAuthor')}
              size="xs"
              decorative
            />
          ) : null}
        </div>
      ) : null}

      <div className={cn('flex max-w-[78%] flex-col md:max-w-[64%]', isMine && 'items-end')}>
        {!grouped && !isMine ? (
          <p className="mb-0.5 px-1 text-caption font-medium text-text-tertiary">
            {author?.name ?? t('messaging.bubble.unknownAuthor')}
          </p>
        ) : null}

        <div className={cn('flex items-end gap-1.5', isMine && 'flex-row-reverse')}>
          <div
            className={cn(
              /*
               * Both branches carry their own hairline. The received branch
               * already declared `border`, so with the old `--shadow-xs` alias
               * on the shared line it painted a doubled ~2px edge; the sent
               * branch had no border at all and relied on that alias, and
               * primary-subtle on the page background is 1.06:1 — invisible
               * without one. Same treatment as the `failed` state below, which
               * already used a border rather than a shadow.
               */
              'rounded-surface px-3 py-2 text-body-sm leading-[1.45]',
              isMine
                ? 'rounded-br-surface border border-border bg-primary-subtle text-text-primary'
                : 'rounded-bl-surface border border-border bg-surface text-text-primary',
              failed && 'border border-error bg-error-subtle',
            )}
          >
            <MessageBody body={message.body} />

            {(message.attachments ?? []).map((attachment) => (
              <div
                key={attachment.id}
                className={cn(
                  'mt-2 flex items-center gap-2.5 rounded-surface border border-border bg-surface p-2',
                  attachment.kind === 'image' && 'flex-col items-stretch',
                )}
              >
                {attachment.kind === 'image' ? (
                  <div
                    aria-label={t('messaging.bubble.image', { name: attachment.name })}
                    role="img"
                    className="flex h-28 items-center justify-center rounded-surface bg-info-subtle text-info"
                  >
                    <ImageIcon className="h-7 w-7" strokeWidth={1.5} aria-hidden="true" />
                  </div>
                ) : (
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-surface bg-primary-subtle text-primary">
                    <FileText className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
                  </span>
                )}
                <div className="flex min-w-0 flex-1 items-center gap-2">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-body-sm font-medium text-text-primary">
                      {attachment.name}
                    </p>
                    <p className="text-caption text-text-tertiary">{attachment.sizeLabel}</p>
                  </div>
                  {onOpenAttachment !== undefined && !failed ? (
                    <Tooltip content={t('messaging.attach.download', { name: attachment.name })}>
                      <IconButton
                        icon={Download}
                        size="sm"
                        variant="neutral"
                        aria-label={t('messaging.attach.download', { name: attachment.name })}
                        loading={openingAttachmentId === attachment.id}
                        disabled={openingAttachmentId !== null}
                        onClick={() => onOpenAttachment(attachment)}
                      />
                    </Tooltip>
                  ) : null}
                </div>
              </div>
            ))}

            <div
              className={cn(
                'mt-1 flex items-center gap-1 text-caption text-text-tertiary',
                isMine && 'justify-end',
              )}
            >
              <span>{timeLabel(message.sentAt)}</span>
              {message.editedAt !== undefined ? (
                <span>· {t('messaging.edit.edited')}</span>
              ) : null}
              {isMine && status ? (
                <>
                  <status.icon
                    aria-hidden="true"
                    className={cn('h-3.5 w-3.5', status.className)}
                    strokeWidth={2}
                  />
                  <span className="sr-only">{t(status.labelKey)}</span>
                </>
              ) : null}
              {failed ? (
                <span className="inline-flex items-center gap-1 font-medium text-error">
                  <TriangleAlert aria-hidden="true" className="h-3.5 w-3.5" strokeWidth={2} />
                  {t('messaging.bubble.notDelivered')}
                </span>
              ) : null}
            </div>
          </div>

          {/* Hover actions */}
          <div
            className={cn(
              'flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity duration-fast',
              'group-hover:opacity-100 group-focus-within:opacity-100',
            )}
          >
            {failed ? (
              <Tooltip content={t('ui.retry')}>
                <IconButton
                  icon={RefreshCw}
                  size="sm"
                  variant="neutral"
                  aria-label={t('messaging.bubble.retry')}
                  disabled={retryDisabled}
                  onClick={() => onRetry(message)}
                />
              </Tooltip>
            ) : null}
            {onEdit !== undefined ? (
              <Tooltip content={t('messaging.edit.action')}>
                <IconButton
                  icon={Pencil}
                  size="sm"
                  variant="neutral"
                  aria-label={t('messaging.edit.action')}
                  onClick={() => onEdit(message)}
                />
              </Tooltip>
            ) : null}
            <Tooltip content={t('messaging.bubble.copy')}>
              <IconButton
                icon={Copy}
                size="sm"
                variant="neutral"
                aria-label={t('messaging.bubble.copyLabel')}
                onClick={() => onCopy(message.body)}
              />
            </Tooltip>
          </div>
        </div>
      </div>
    </div>
  );
});
