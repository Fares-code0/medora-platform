import { useCallback, useEffect, useMemo, useRef } from 'react';

import { useQueryClient } from '@tanstack/react-query';
import { MessagesSquare } from 'lucide-react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';

import { EmptyState, ErrorState, Skeleton } from '@/components/feedback';
import { PHONE_PAGE_TITLE_CLASS } from '@/components/layout';
import { Button } from '@/components/ui';
import { findContactForPatient } from '@/features/shared-domain/conversations';
import { useDisclosure } from '@/hooks/useDisclosure';
import { useMediaQuery } from '@/hooks/useMediaQuery';
import { useT } from '@/i18n';
import { routes } from '@/routes';
import { isApiError } from '@/types/api';
import { cn } from '@/utils/cn';

import {
  messagingKeys,
  useContactsQuery,
  useConversationsQuery,
  useDeleteConversationMutation,
  useMessageSearchQuery,
  useUpdateConversationMutation,
} from '../api/useMessagingQueries';
import { ChatWorkspace } from '../components/ChatWorkspace';
import { ConversationDetailsDrawer } from '../components/ConversationDetailsDrawer';
import { ConversationListPane } from '../components/ConversationListPane';
import { FolderRail } from '../components/FolderRail';
import { StaleNotice } from '../components/StaleNotice';
import { useStartNewMessage } from '../hooks/useStartNewMessage';
import {
  FOLDER_LABEL_KEYS,
  MESSAGING_FOLDERS,
  filterConversations,
  indexContacts,
  folderCounts,
  type MessagingFolder,
} from '../model/selectors';
import { messagingService } from '../service';

/**
 * Messages — the communication workspace (UX §2 inbox). Unlike the
 * registry pages this is a full-height three-pane surface: folder rail ·
 * conversation list · chat. Folder and search state live in the URL;
 * the open thread is the :conversationId route param. Below lg the
 * workspace collapses to list-or-chat with a slide-back header.
 */

function isFolder(value: string | null): value is MessagingFolder {
  return value !== null && (MESSAGING_FOLDERS as readonly string[]).includes(value);
}

export function MessagesPage() {
  const navigate = useNavigate();
  const t = useT();
  const { conversationId } = useParams<{ conversationId: string }>();
  const [searchParams, setSearchParams] = useSearchParams();
  const isLg = useMediaQuery('(min-width: 1024px)');

  const folderParam = searchParams.get('folder');
  const folder: MessagingFolder = isFolder(folderParam) ? folderParam : 'inbox';
  const query = searchParams.get('q') ?? '';

  const queryClient = useQueryClient();
  const conversationsQuery = useConversationsQuery();
  const contactsQuery = useContactsQuery();
  const searchQuery = useMessageSearchQuery(query);
  const update = useUpdateConversationMutation();
  const remove = useDeleteConversationMutation();

  const detailsDrawer = useDisclosure();
  const startNewMessage = useStartNewMessage();

  const conversations = useMemo(() => conversationsQuery.data ?? [], [conversationsQuery.data]);
  const contacts = useMemo(() => contactsQuery.data ?? [], [contactsQuery.data]);
  const contactIndex = useMemo(() => indexContacts(contacts), [contacts]);
  const counts = useMemo(() => folderCounts(conversations), [conversations]);
  const bodyMatches = useMemo(
    () =>
      searchQuery.data === undefined
        ? undefined
        : new Map(searchQuery.data.map((hit) => [hit.conversationId, hit.matches])),
    [searchQuery.data],
  );
  const filtered = useMemo(
    () => filterConversations(conversations, folder, query, contactIndex, bodyMatches),
    [conversations, folder, query, contactIndex, bodyMatches],
  );

  const active = conversations.find((conversation) => conversation.id === conversationId) ?? null;

  const setParam = useCallback(
    (key: 'folder' | 'q', value: string) => {
      setSearchParams(
        (previous) => {
          const next = new URLSearchParams(previous);
          if (value === '' || (key === 'folder' && value === 'inbox')) next.delete(key);
          else next.set(key, value);
          return next;
        },
        { replace: true },
      );
    },
    [setSearchParams],
  );

  // Plain promise chain (not a mutation callback) so navigation is never
  // dropped by a StrictMode remount — the Phase 10 lesson.
  const openContact = useCallback(
    (contactId: string) => {
      void messagingService.openDirectConversation(contactId).then((id) => {
        void queryClient.invalidateQueries({ queryKey: messagingKeys.all });
        navigate(routes.doctor.conversation(id));
      });
    },
    [navigate, queryClient],
  );

  const backToList = useCallback(() => navigate(routes.doctor.messages), [navigate]);

  /*
   * D-24 — the entry points from outside this feature.
   *
   * `?compose=1` goes to the New Message page (`routes.doctor.newMessage`),
   * replacing this history entry; `?patient=<id>` skips it and opens that
   * patient's thread, which is what "Send message" on a patient profile
   * means. They are consumed once and stripped from the URL: a compose
   * intent is an action, not a view, and leaving it in place would repeat
   * it on every back-navigation to the inbox.
   *
   * The guard is a ref rather than the param itself, because opening a
   * thread is asynchronous — without it the effect re-runs on the render
   * caused by its own `setSearchParams` and starts a second conversation.
   */
  const composeParam = searchParams.get('compose');
  const patientParam = searchParams.get('patient');
  const entryHandled = useRef(false);

  useEffect(() => {
    if (entryHandled.current) return;
    if (composeParam === null && patientParam === null) return;
    // Contacts must be loaded before a patient can be resolved to a thread —
    // or have failed to load (live, no directory is served), which resolves
    // nobody and falls through to the New Message page.
    if (patientParam !== null && contactsQuery.data === undefined && !contactsQuery.isError) {
      return;
    }

    entryHandled.current = true;
    const clearEntryParams = () => {
      setSearchParams(
        (previous) => {
          const next = new URLSearchParams(previous);
          next.delete('compose');
          next.delete('patient');
          return next;
        },
        { replace: true },
      );
    };

    if (patientParam !== null) {
      const contact = findContactForPatient(contactsQuery.data ?? [], patientParam);
      clearEntryParams();
      /*
       * No contact means this patient has no portal messaging. Falling back
       * to the patient picker is honest — it says "choose someone" rather
       * than opening a thread with a person who cannot receive it.
       */
      if (contact === undefined) navigate(routes.doctor.newMessage, { replace: true });
      else openContact(contact.id);
      return;
    }

    navigate(routes.doctor.newMessage, { replace: true });
  }, [
    composeParam,
    patientParam,
    contactsQuery.data,
    contactsQuery.isError,
    navigate,
    openContact,
    setSearchParams,
  ]);

  const listRefresh = {
    paused: conversationsQuery.fetchStatus === 'paused',
    failed: conversationsQuery.isError,
    refreshing: conversationsQuery.isFetching,
    onRefresh: () => void conversationsQuery.refetch(),
  };

  const chatPane =
    active !== null ? (
      <ChatWorkspace
        // One pane per conversation: nothing of one carries into the next.
        key={active.id}
        conversation={active}
        contacts={contactIndex}
        onOpenDetails={detailsDrawer.open}
        onBack={isLg ? null : backToList}
        onDeleted={backToList}
        listRefresh={listRefresh}
      />
    ) : conversationsQuery.isPending && conversationId !== undefined ? (
      <div className="flex h-full flex-col gap-3 p-4" aria-hidden="true">
        <Skeleton className="h-9 w-1/2" />
        <Skeleton className="h-12 w-3/5 rounded-surface" />
        <Skeleton className="ms-auto h-12 w-2/5 rounded-surface" />
        <Skeleton className="h-12 w-1/2 rounded-surface" />
      </div>
    ) : conversationId !== undefined ? (
      <EmptyState
        icon={MessagesSquare}
        tone="primary"
        title={t('messaging.page.notFound')}
        description={t('messaging.thread.unavailableBody')}
        action={
          <Button variant="secondary" size="sm" onClick={backToList}>
            {t('messaging.page.backToInbox')}
          </Button>
        }
      />
    ) : (
      <EmptyState
        icon={MessagesSquare}
        tone="primary"
        title={t('notifications.chat.empty.title')}
        description={t('messaging.page.selectBody')}
        action={
          <Button size="sm" onClick={startNewMessage}>
            {t('route.newMessage')}
          </Button>
        }
      />
    );

  const showListOnMobile = active === null && conversationId === undefined;

  /*
   * A failed load is an error — "not connected" where the service has no
   * messaging to offer — and never an empty workspace that reads as "no
   * conversations".
   */
  // 403: this account has no `messages.send`. Retrying cannot change that.
  const forbidden =
    isApiError(conversationsQuery.error) && conversationsQuery.error.kind === 'forbidden';
  const offlineBeforeLoad = conversationsQuery.isPending && listRefresh.paused;
  // Once loaded, a failed refresh is a notice beside the conversations, not a
  // replacement for them: that would take the message being typed with it.
  if (
    forbidden ||
    offlineBeforeLoad ||
    (conversationsQuery.isError && conversationsQuery.data === undefined)
  ) {
    return (
      <div className="mx-auto max-w-container-2xl px-3 py-3 md:px-4">
        <h1 className={cn('mb-2', PHONE_PAGE_TITLE_CLASS)}>{t('nav.messages')}</h1>
        {forbidden ? (
          <ErrorState
            title={t('messaging.list.forbidden')}
            description={t('messaging.list.forbiddenBody')}
          />
        ) : (
          <ErrorState
            title={t('messaging.list.loadError')}
            {...(offlineBeforeLoad ? { description: t('messaging.stale.offlineEmpty') } : {})}
            error={conversationsQuery.error}
            onRetry={() => void conversationsQuery.refetch()}
          />
        )}
      </div>
    );
  }

  return (
    <div className="px-3 py-3 md:px-4">
      {/*
       * The page's one h1. Drawn over the conversation list on a phone, where
       * no breadcrumb names the page; screen-reader-only everywhere else, and
       * inside a conversation, whose own header takes the top of the screen.
       *
       * This is a full-height three-pane workspace, so it deliberately has no
       * `ContentHeader` band — and that left it with no page heading at all.
       * A sighted user reads the workspace; a screen-reader user landing here
       * got the shell's landmarks and then a folder rail, with nothing saying
       * which page they were on. `sr-only` restores the heading without
       * spending the vertical space the three-pane layout does not have.
       */}
      <div className="flex h-[calc(100dvh-172px)] flex-col gap-2 md:h-[calc(100dvh-96px)]">
        <h1 className={showListOnMobile ? PHONE_PAGE_TITLE_CLASS : 'sr-only'}>
          {t('nav.messages')}
        </h1>
        <div
          className={cn(
            // One shrinkable column below lg: an implicit `auto` track grows to
            // its widest preview line and this box would clip the rest.
            'mx-auto grid min-h-0 w-full max-w-container-2xl flex-1 grid-cols-1 overflow-hidden rounded-surface border border-border bg-surface',
            'lg:grid-cols-[218px_minmax(260px,330px)_1fr]',
          )}
        >
          {/* Folder rail — desktop only */}
          <div className="hidden min-h-0 border-e border-border bg-surface-sunken lg:block">
            <FolderRail
              folder={folder}
              counts={counts}
              contacts={contacts}
              onFolderChange={(next) => setParam('folder', next)}
              onNewMessage={startNewMessage}
              onOpenContact={openContact}
            />
          </div>

          {/* Conversation list */}
          <div
            className={cn(
              'min-h-0 flex-col border-e border-border',
              isLg ? 'flex' : showListOnMobile ? 'flex' : 'hidden',
            )}
          >
            {/* Mobile: folders as a horizontal chip row + new message */}
            <div className="flex shrink-0 items-center gap-1 overflow-x-auto border-b border-border p-2 lg:hidden">
              {MESSAGING_FOLDERS.map((entry) => (
                <button
                  key={entry}
                  type="button"
                  onClick={() => setParam('folder', entry)}
                  aria-pressed={entry === folder}
                  className={cn(
                    'shrink-0 rounded-pill px-2.5 py-1 text-caption font-medium transition-colors duration-fast',
                    entry === folder
                      ? 'bg-primary-subtle text-primary'
                      : 'text-text-secondary hover:bg-surface-sunken',
                  )}
                >
                  {t(FOLDER_LABEL_KEYS[entry])}
                  {counts[entry] > 0 ? ` (${String(counts[entry])})` : ''}
                </button>
              ))}
              <Button
                size="sm"
                variant="ghost"
                className="ms-auto shrink-0"
                onClick={startNewMessage}
              >
                {t('messaging.page.new')}
              </Button>
            </div>

            {active === null ? <StaleNotice {...listRefresh} /> : null}
            <ConversationListPane
              conversations={filtered}
              contacts={contactIndex}
              folder={folder}
              activeId={active?.id ?? null}
              query={query}
              onQueryChange={(next) => setParam('q', next)}
              loading={conversationsQuery.isPending}
              bodyMatches={bodyMatches}
            />
          </div>

          {/* Chat */}
          <div className={cn('min-h-0', isLg ? 'block' : showListOnMobile ? 'hidden' : 'block')}>
            {chatPane}
          </div>
        </div>
      </div>

      {active !== null ? (
        <ConversationDetailsDrawer
          open={detailsDrawer.isOpen}
          onClose={detailsDrawer.close}
          conversation={active}
          contacts={contactIndex}
          onToggleMute={() => update.mutate({ id: active.id, patch: { muted: !active.muted } })}
          canDelete={messagingService.capabilities.deleteConversation}
          onToggleArchive={() => {
            update.mutate({ id: active.id, patch: { archived: !active.archived } });
            detailsDrawer.close();
          }}
          onDelete={() => {
            detailsDrawer.close();
            remove.mutate(active.id);
            backToList();
          }}
        />
      ) : null}
    </div>
  );
}
