import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

import {
  Archive,
  ArchiveRestore,
  ArrowLeft,
  BellOff,
  ChevronUp,
  EllipsisVertical,
  Info,
  MailOpen,
  Pin,
  PinOff,
  Star,
  Trash2,
} from 'lucide-react';

import { useToast } from '@/app/providers';
import { ErrorState, Skeleton } from '@/components/feedback';
import {
  Avatar,
  Button,
  ConfirmationDialog,
  Dropdown,
  IconButton,
  Tooltip,
  type MenuEntry,
} from '@/components/ui';
import {
  ME_ID,
  type ChatMessage,
  type Conversation,
  type MessageAttachment,
} from '@/features/shared-domain/conversations';
import { useT, type MessageKey } from '@/i18n';
import { isApiError } from '@/types/api';
import { copyText } from '@/utils/clipboard';
import { cn } from '@/utils/cn';
import { dayDiffFromToday, formatDate, localizedRelativeDayLabel } from '@/utils/dates';

import {
  isMessagingRefusal,
  useDeleteConversationMutation,
  useDeliverReplyMutation,
  useMarkConversationReadMutation,
  useSendMessageMutation,
  useThreadQuery,
  useUpdateConversationMutation,
  threadMessages,
} from '../api/useMessagingQueries';
import { MESSAGE_EDIT_WINDOW_MS } from '../model/messaging-service';
import { heldDraft, holdDraft, outboxEpoch, useOutbox } from '../model/outbox';
import {
  PRESENCE_META,
  contactById,
  conversationContacts,
  conversationTitle,
  type ContactIndex,
} from '../model/selectors';
import { messagingService } from '../service';

import { MessageBubble } from './MessageBubble';
import { MessageComposer } from './MessageComposer';
import { MessageEditDialog } from './MessageEditDialog';
import { StaleNotice, type StaleNoticeProps } from './StaleNotice';
import { WithPatientBadge } from './WithPatientBadge';

/**
 * Chat workspace — header (participants, presence, thread actions),
 * the message timeline (date separators, author grouping, earlier-
 * message reveal, typing indicator), and the floating composer. Opening
 * a thread marks it read; a successful send triggers the mock
 * counterpart reply behind a typing indicator.
 */

const GROUP_WINDOW_MS = 5 * 60_000;
const VISIBLE_TAIL = 8;
const TYPING_MS = 1_800;

function dayLabel(iso: string): string {
  const diff = dayDiffFromToday(iso);
  return diff === 0 || diff === -1 ? localizedRelativeDayLabel(iso) : formatDate(iso);
}

/**
 * Why an attachment's link was not issued. 403 `scan_pending` is the scan
 * gate (an infected file answers the same code), 404 a file no longer in a
 * thread the caller is in, 503 no file store.
 */
function downloadRefusalKey(error: unknown): MessageKey {
  if (!isApiError(error)) return 'messaging.attach.downloadFailed';
  if (error.kind === 'forbidden' && error.code === 'scan_pending') {
    return 'messaging.attach.scanPending';
  }
  if (error.kind === 'not_found') return 'messaging.attach.notAvailable';
  if (
    error.code === 'service_unavailable' ||
    (error.kind === 'server' && error.ref === 'HTTP-503')
  ) {
    return 'messaging.attach.storageUnavailable';
  }
  if (error.code === 'malformed_response') return 'messaging.attach.linkRefused';
  return 'messaging.attach.downloadFailed';
}

/**
 * Hands the browser the signed URL. Cross-origin storage decides the
 * disposition, so `download` is a request rather than a guarantee.
 */
function followUrl(url: string, filename: string): void {
  const anchor = window.document.createElement('a');
  anchor.href = url;
  anchor.rel = 'noopener noreferrer';
  anchor.download = filename;
  anchor.click();
}

/**
 * Why the server refused a send, when it said. `undefined` is a failure that
 * proves nothing (network, 5xx): Retry under the same key is the answer.
 */
function sendRefusalKey(error: unknown): MessageKey | undefined {
  if (!isApiError(error)) return undefined;
  switch (error.kind) {
    case 'not_found':
      return 'messaging.send.notAvailable';
    case 'forbidden':
      return 'messaging.send.forbidden';
    case 'validation':
      return 'messaging.send.invalid';
    case 'conflict':
      return error.code === 'idempotency_request_in_progress'
        ? 'messaging.send.inProgress'
        : 'messaging.send.readOnly';
    default:
      return undefined;
  }
}

interface TimelineEntry {
  readonly message: ChatMessage;
  readonly grouped: boolean;
  readonly daySeparator: string | null;
}

function buildTimeline(messages: readonly ChatMessage[]): readonly TimelineEntry[] {
  return messages.map((message, index) => {
    const previous = messages[index - 1];
    const sameDay =
      previous !== undefined && dayLabel(previous.sentAt) === dayLabel(message.sentAt);
    const grouped =
      previous !== undefined &&
      sameDay &&
      previous.kind === 'text' &&
      message.kind === 'text' &&
      previous.authorId === message.authorId &&
      new Date(message.sentAt).getTime() - new Date(previous.sentAt).getTime() < GROUP_WINDOW_MS;
    return {
      message,
      grouped,
      daySeparator: sameDay ? null : dayLabel(message.sentAt),
    };
  });
}

export interface ChatWorkspaceProps {
  conversation: Conversation;
  /** Contacts by id, from the messaging port (`useContactsQuery`). */
  contacts: ContactIndex;
  onOpenDetails: () => void;
  /** Mobile: return to the conversation list. */
  onBack: (() => void) | null;
  onDeleted: () => void;
  /** The conversation list's own refresh, reported here in one notice with the thread's. */
  listRefresh: StaleNoticeProps;
}

export function ChatWorkspace({
  conversation,
  contacts: contactIndex,
  onOpenDetails,
  onBack,
  onDeleted,
  listRefresh,
}: ChatWorkspaceProps) {
  const { toast } = useToast();
  const t = useT();
  const { capabilities } = messagingService;
  const thread = useThreadQuery(conversation.id);
  const send = useSendMessageMutation({
    keepFailed: !capabilities.keepsFailedSends,
    onFailed: (error) =>
      toast({
        variant: 'error',
        title: t('messaging.send.failedTitle'),
        description: t(sendRefusalKey(error) ?? 'messaging.send.failedBody'),
      }),
  });
  const outbox = useOutbox();
  const reply = useDeliverReplyMutation();
  const update = useUpdateConversationMutation();
  const remove = useDeleteConversationMutation();
  const markRead = useMarkConversationReadMutation();

  const [typing, setTyping] = useState(false);
  const [earlierRevealed, setEarlierRevealed] = useState(false);
  const [earlierLoading, setEarlierLoading] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [editing, setEditing] = useState<ChatMessage | null>(null);
  /** The session this pane was opened in; its text is not kept past it. */
  const [epoch] = useState(outboxEpoch);
  const [openingAttachmentId, setOpeningAttachmentId] = useState<string | null>(null);

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const typingTimer = useRef<number | null>(null);
  /** The loaded timeline's ends and height, to tell older messages from newer. */
  const shown = useRef<{ oldest?: string; newest?: string; height: number }>({ height: 0 });
  const readActivity = useRef<string | null>(null);

  const contacts = conversationContacts(conversation, contactIndex);
  const direct = contacts.length === 1 ? contacts[0] : undefined;
  const title = conversationTitle(conversation, contactIndex);
  const withPatient = conversation.withPatient === true;
  // 404/403 on the thread: not this caller's to read. Nothing of it is shown
  // and nothing is sent to it.
  const unavailable = thread.isError && isMessagingRefusal(thread.error);

  // An open thread is a read thread: clear its unread count on opening, and
  // again whenever the server reports new activity in it while it stays open
  // (a reply that arrived on a poll). The count shown is always the
  // server's; this only tells it the reader has seen the thread.
  useEffect(() => {
    // Only once the thread has loaded: a thread the server refuses is never
    // marked read (that would ask for it again just to be refused).
    if (conversation.unreadCount === 0 || unavailable || !thread.isSuccess) return;
    const activity = `${conversation.id}@${conversation.lastActivityAt}`;
    if (readActivity.current === activity) return;
    readActivity.current = activity;
    markRead.mutate(conversation.id);
  }, [
    conversation.id,
    conversation.lastActivityAt,
    conversation.unreadCount,
    markRead,
    thread.isSuccess,
    unavailable,
  ]);

  useEffect(
    () => () => {
      if (typingTimer.current !== null) window.clearTimeout(typingTimer.current);
    },
    [],
  );

  // This conversation's own unconfirmed sends only.
  const unconfirmed = useMemo(
    () => outbox.filter((entry) => entry.conversationId === conversation.id),
    [outbox, conversation.id],
  );
  const sending = send.isPending || unconfirmed.some((entry) => entry.message.status === 'sending');
  const messages = useMemo(() => {
    const loaded = threadMessages(thread.data?.pages);
    return unconfirmed.length === 0
      ? loaded
      : [...loaded, ...unconfirmed.map((entry) => entry.message)];
  }, [thread.data?.pages, unconfirmed]);
  const timeline = useMemo(() => buildTimeline(messages), [messages]);
  const hiddenCount = earlierRevealed ? 0 : Math.max(timeline.length - VISIBLE_TAIL, 0);
  const visible = hiddenCount > 0 ? timeline.slice(hiddenCount) : timeline;

  // Keep the newest message in view when the thread grows at its end or typing
  // shows. Messages added at the other end (earlier ones) leave the reader on
  // the message they were reading.
  const oldest = visible[0]?.message.id;
  const newest = messages[messages.length - 1]?.id;
  useLayoutEffect(() => {
    const node = scrollRef.current;
    if (node === null) return;
    const before = shown.current;
    const prepended = !typing && before.newest === newest && before.oldest !== oldest;
    // Not animated: the reader did not ask to move.
    if (prepended) node.style.scrollBehavior = 'auto';
    node.scrollTop = prepended
      ? node.scrollTop + node.scrollHeight - before.height
      : node.scrollHeight;
    node.style.scrollBehavior = '';
    shown.current = {
      height: node.scrollHeight,
      ...(oldest === undefined ? {} : { oldest }),
      ...(newest === undefined ? {} : { newest }),
    };
  }, [newest, oldest, typing]);

  const scheduleReply = useCallback(() => {
    // The demo's canned counterpart. A live reply is a real message that
    // arrives on the next poll — never a typing indicator nobody is behind.
    if (!capabilities.simulatedReplies) return;
    setTyping(true);
    if (typingTimer.current !== null) window.clearTimeout(typingTimer.current);
    typingTimer.current = window.setTimeout(() => {
      typingTimer.current = null;
      setTyping(false);
      reply.mutate(conversation.id);
    }, TYPING_MS);
  }, [capabilities.simulatedReplies, conversation.id, reply]);

  const handleSend = (body: string, attachments: readonly MessageAttachment[]) => {
    const key = crypto.randomUUID();
    holdDraft(conversation.id, '');
    send.mutate(
      {
        entry: {
          conversationId: conversation.id,
          key,
          attachments,
          message: {
            // Not `localId`: that lives in the demo store, which a production
            // bundle must not carry (scripts/mock-boundary.ts).
            id: `unconfirmed-${key}`,
            authorId: ME_ID,
            kind: 'text',
            body,
            sentAt: new Date().toISOString(),
            status: 'sending',
            ...(attachments.length === 0 ? {} : { attachments }),
          },
        },
        attempt: 0,
        clearDraft: conversation.draft !== '',
      },
      { onSuccess: scheduleReply },
    );
  };

  const copyMessage = useCallback(
    (body: string) => {
      void copyText(body)
        .then(() => toast({ variant: 'success', title: t('messaging.thread.copied') }))
        .catch(() => toast({ variant: 'error', title: t('messaging.thread.copyFailed') }));
    },
    [t, toast],
  );

  // A held failed copy retries under its own intent's key, as the same
  // request; the demo store flips its own failed copy by body.
  const retryMessage = (message: ChatMessage) => {
    if (sending) return;
    const held = unconfirmed.find((entry) => entry.message.id === message.id);
    send.mutate(
      {
        entry: held ?? {
          conversationId: conversation.id,
          key: crypto.randomUUID(),
          attachments: [],
          message,
        },
        attempt: 1,
        clearDraft: conversation.draft !== '',
      },
      { onSuccess: scheduleReply },
    );
  };

  const saveDraft = (draft: string) => {
    // The pane unmounts when the session ends, and its last words go with it.
    if (epoch !== outboxEpoch()) return;
    holdDraft(conversation.id, draft);
    messagingService.saveDraft(conversation.id, draft);
  };

  // One link at a time: a second click while one is being issued is ignored,
  // so a double click does not fetch (and follow) two signed URLs.
  const openAttachment = useCallback(
    (attachment: MessageAttachment) => {
      if (openingAttachmentId !== null) return;
      setOpeningAttachmentId(attachment.id);
      messagingService
        .attachmentDownloadUrl(attachment.id)
        .then((url) => followUrl(url, attachment.name))
        .catch((error: unknown) =>
          toast({
            variant: 'error',
            title: t('messaging.attach.downloadTitle'),
            description: t(downloadRefusalKey(error)),
          }),
        )
        .finally(() => setOpeningAttachmentId(null));
    },
    [openingAttachmentId, t, toast],
  );

  // Only your own confirmed text message, inside the window from the server's
  // `sentAt`; never on a refused or read-only thread. The server still decides.
  const canEdit = conversation.readOnly !== true && !unavailable;
  const editable = (message: ChatMessage): boolean =>
    canEdit &&
    message.authorId === ME_ID &&
    message.kind === 'text' &&
    message.status !== 'failed' &&
    message.status !== 'sending' &&
    // Confirmed, but still shown under its local id until the thread is re-read.
    !unconfirmed.some((entry) => entry.message.id === message.id) &&
    Date.now() - new Date(message.sentAt).getTime() <= MESSAGE_EDIT_WINDOW_MS;

  const menuEntries: readonly MenuEntry[] = [
    {
      id: 'mark-unread',
      label: capabilities.markUnread
        ? t('notifications.row.markUnread')
        : t('messaging.unavailable.markUnread'),
      icon: MailOpen,
      disabled: !capabilities.markUnread,
      onSelect: () => update.mutate({ id: conversation.id, patch: { unreadCount: 1 } }),
    },
    {
      id: 'pin',
      label: conversation.pinned ? t('messaging.thread.unpin') : t('messaging.thread.pin'),
      icon: conversation.pinned ? PinOff : Pin,
      onSelect: () =>
        update.mutate({ id: conversation.id, patch: { pinned: !conversation.pinned } }),
    },
    {
      id: 'mute',
      label: conversation.muted ? t('messaging.thread.unmute') : t('messaging.thread.mute'),
      icon: BellOff,
      onSelect: () => update.mutate({ id: conversation.id, patch: { muted: !conversation.muted } }),
    },
    {
      id: 'archive',
      label: conversation.archived ? t('messaging.thread.restore') : t('notifications.row.archive'),
      icon: conversation.archived ? ArchiveRestore : Archive,
      onSelect: () =>
        update.mutate({ id: conversation.id, patch: { archived: !conversation.archived } }),
    },
    { type: 'separator', id: 'sep' },
    {
      id: 'delete',
      label: capabilities.deleteConversation
        ? t('messaging.thread.delete')
        : t('messaging.unavailable.deleteMenu'),
      icon: Trash2,
      destructive: true,
      disabled: !capabilities.deleteConversation,
      onSelect: () => setConfirmDelete(true),
    },
  ];

  const presenceLine = direct
    ? `${t(PRESENCE_META[direct.presence].labelKey)} · ${direct.department}`
    : t('messaging.thread.participants', { count: conversation.participantIds.length + 1 });

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* ── Header ─────────────────────────────────────────────── */}
      <div className="flex shrink-0 items-center gap-2.5 border-b border-border bg-surface px-3 py-2">
        {onBack !== null ? (
          <IconButton
            icon={ArrowLeft}
            size="sm"
            variant="neutral"
            aria-label={t('messaging.thread.back')}
            onClick={onBack}
          />
        ) : null}
        <Avatar
          name={title}
          size="sm"
          status={direct?.presence === 'online' ? 'online' : undefined}
          decorative
        />
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-1.5">
            <p className="truncate text-body-sm font-semibold text-text-primary">{title}</p>
            {withPatient ? <WithPatientBadge className="shrink-0" /> : null}
          </div>
          <p className="truncate text-caption text-text-tertiary">{presenceLine}</p>
        </div>
        <Tooltip
          content={conversation.starred ? t('messaging.thread.unstar') : t('messaging.thread.star')}
        >
          <IconButton
            icon={Star}
            size="sm"
            variant="neutral"
            aria-label={
              conversation.starred
                ? t('messaging.thread.unstarLabel')
                : t('messaging.thread.starLabel')
            }
            aria-pressed={conversation.starred}
            className={cn(conversation.starred && 'text-warning')}
            onClick={() =>
              update.mutate({ id: conversation.id, patch: { starred: !conversation.starred } })
            }
          />
        </Tooltip>
        <Tooltip content={t('messaging.thread.details')}>
          <IconButton
            icon={Info}
            size="sm"
            variant="neutral"
            aria-label={t('messaging.thread.openDetails')}
            onClick={onOpenDetails}
          />
        </Tooltip>
        <Dropdown
          trigger={
            <IconButton
              icon={EllipsisVertical}
              size="sm"
              variant="neutral"
              aria-label={t('messaging.thread.actions')}
            />
          }
          entries={menuEntries}
          menuLabel={t('messaging.thread.actions')}
        />
      </div>

      {/* ── Timeline ───────────────────────────────────────────── */}
      <div
        ref={scrollRef}
        aria-label={t('notifications.chat.thread', { name: title })}
        className="min-h-0 flex-1 overflow-y-auto scroll-smooth bg-background pb-4 [overflow-anchor:none] [scrollbar-width:thin]"
      >
        {thread.isPending ? (
          <div className="flex flex-col gap-2 px-4 pt-3" aria-hidden="true">
            <Skeleton className="h-10 w-3/5 rounded-surface" />
            <Skeleton className="ms-auto h-10 w-2/5 rounded-surface" />
            <Skeleton className="h-10 w-1/2 rounded-surface" />
          </div>
        ) : unavailable ? (
          <div className="p-4">
            <ErrorState
              title={t('messaging.thread.unavailable')}
              description={t('messaging.thread.unavailableBody')}
            />
          </div>
        ) : thread.isError && thread.data === undefined ? (
          <div className="p-4">
            <ErrorState
              title={t('messaging.thread.loadError')}
              error={thread.error}
              onRetry={() => void thread.refetch()}
            />
          </div>
        ) : hiddenCount > 0 ? (
          <div className="flex justify-center pt-3">
            <Button
              variant="ghost"
              size="sm"
              leadingIcon={ChevronUp}
              loading={earlierLoading}
              onClick={() => {
                setEarlierLoading(true);
                window.setTimeout(() => {
                  setEarlierLoading(false);
                  setEarlierRevealed(true);
                }, 450);
              }}
            >
              {t('messaging.thread.showEarlier', { count: hiddenCount })}
            </Button>
          </div>
        ) : thread.hasNextPage ? (
          <div className="flex flex-col items-center gap-1 pt-3">
            {thread.isFetchNextPageError ? (
              <p role="alert" className="text-caption text-error">
                {t('messaging.thread.earlierFailed')}
              </p>
            ) : null}
            <Button
              variant="ghost"
              size="sm"
              leadingIcon={ChevronUp}
              loading={thread.isFetchingNextPage}
              onClick={() => void thread.fetchNextPage()}
            >
              {t('messaging.thread.loadEarlier')}
            </Button>
          </div>
        ) : (
          <p className="pt-4 text-center text-caption text-text-disabled">
            {t('messaging.thread.beginning')}
          </p>
        )}
        {earlierLoading ? (
          <div className="flex flex-col gap-2 px-4 pt-3" aria-hidden="true">
            <Skeleton className="h-10 w-3/5 rounded-surface" />
            <Skeleton className="ms-auto h-10 w-2/5 rounded-surface" />
          </div>
        ) : null}

        {/* A thread refused on a later poll keeps nothing it showed before. */}
        {(unavailable ? [] : visible).map((entry) => (
          <div key={entry.message.id}>
            {entry.daySeparator !== null ? (
              <div className="my-3 flex items-center gap-3 px-4" role="separator">
                <span className="h-px flex-1 bg-border" />
                <span className="text-caption font-medium text-text-tertiary">
                  {entry.daySeparator}
                </span>
                <span className="h-px flex-1 bg-border" />
              </div>
            ) : null}
            <MessageBubble
              message={entry.message}
              author={contactById(entry.message.authorId, contactIndex)}
              grouped={entry.grouped}
              onCopy={copyMessage}
              onRetry={retryMessage}
              retryDisabled={sending}
              onEdit={editable(entry.message) ? setEditing : undefined}
              onOpenAttachment={capabilities.attachments ? openAttachment : undefined}
              openingAttachmentId={openingAttachmentId}
            />
          </div>
        ))}

        {typing ? (
          <div className="mt-3 flex items-center gap-2.5 px-4" role="status">
            <Avatar name={direct?.name ?? title} size="xs" decorative />
            <div className="flex items-center gap-1 rounded-surface rounded-bl-surface border border-border bg-surface px-3 py-2.5">
              <span className="sr-only">
                {t('messaging.thread.typing', {
                  name: direct?.name ?? t('messaging.thread.participant'),
                })}
              </span>
              <span
                aria-hidden="true"
                className="h-1.5 w-1.5 animate-pulse rounded-pill bg-text-tertiary"
              />
              <span
                aria-hidden="true"
                className="h-1.5 w-1.5 animate-pulse rounded-pill bg-text-tertiary [animation-delay:150ms]"
              />
              <span
                aria-hidden="true"
                className="h-1.5 w-1.5 animate-pulse rounded-pill bg-text-tertiary [animation-delay:300ms]"
              />
            </div>
          </div>
        ) : null}
      </div>

      {/* ── Composer ───────────────────────────────────────────── */}
      {!unavailable && thread.data !== undefined ? (
        <StaleNotice
          paused={thread.fetchStatus === 'paused' || listRefresh.paused}
          failed={(thread.isError && !thread.isFetchNextPageError) || listRefresh.failed}
          refreshing={thread.isFetching || listRefresh.refreshing}
          onRefresh={() => {
            void thread.refetch();
            listRefresh.onRefresh();
          }}
        />
      ) : null}
      {conversation.readOnly === true ? (
        <p className="border-t border-border bg-surface-sunken px-4 py-2 text-caption text-text-secondary">
          {t('messaging.thread.readOnly')}
        </p>
      ) : null}
      {withPatient ? (
        <p className="border-t border-border bg-info-subtle px-4 py-2 text-caption text-text-primary">
          {t('messaging.withPatient.notice')}
        </p>
      ) : null}
      <MessageComposer
        key={conversation.id}
        draft={heldDraft(conversation.id) ?? conversation.draft}
        sending={sending}
        disabled={conversation.readOnly === true || unavailable}
        demoHint={capabilities.demoHints}
        onSend={handleSend}
        onUploadAttachment={
          // The server takes no file in a thread with a patient, from either side.
          capabilities.attachments && !withPatient
            ? (file: File) => messagingService.uploadAttachment(file)
            : undefined
        }
        onDraftChange={saveDraft}
      />

      {editing !== null && canEdit ? (
        <MessageEditDialog
          key={editing.id}
          conversationId={conversation.id}
          message={editing}
          onClose={() => setEditing(null)}
        />
      ) : null}

      <ConfirmationDialog
        open={confirmDelete}
        onClose={() => setConfirmDelete(false)}
        onConfirm={() => {
          setConfirmDelete(false);
          remove.mutate(conversation.id);
          onDeleted();
        }}
        title={t('messaging.thread.deleteTitle')}
        description={t('messaging.thread.deleteBody')}
        confirmLabel={t('messaging.thread.delete')}
        tone="destructive"
      />
    </div>
  );
}
