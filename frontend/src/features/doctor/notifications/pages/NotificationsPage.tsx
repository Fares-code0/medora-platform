import { useCallback, useEffect, useMemo, useState, type ReactElement } from 'react';

import {
  Archive,
  Bell,
  BellOff,
  CheckCheck,
  Inbox,
  MailCheck,
  MailX,
  MailOpen,
  RefreshCw,
  SearchX,
  Settings,
  SlidersHorizontal,
  Star,
  Trash2,
  X,
} from 'lucide-react';

import { useToast } from '@/app/providers';
import { EmptyState } from '@/components/feedback';
import { ContentHeader, PageContainer, PageSections } from '@/components/layout';
import { FilterBar, SearchBar } from '@/components/patterns';
import {
  Breadcrumb,
  Button,
  Checkbox,
  ConfirmationDialog,
  IconButton,
  Pagination,
  Select,
  Tabs,
  Tooltip,
  type TabItem,
} from '@/components/ui';
import { useDisclosure } from '@/hooks/useDisclosure';
import { useMediaQuery } from '@/hooks/useMediaQuery';
import { useSearchBox } from '@/hooks/useSearchBox';
import { useT, type MessageKey, type PluralMessageKey } from '@/i18n';
import { routes } from '@/routes';
import { pageSlice } from '@/utils/pagination';

import {
  useArchiveAllReadMutation,
  useConversationsQuery,
  useDeleteNotificationsMutation,
  useNotificationsListQuery,
  useUpdateNotificationsMutation,
} from '../api/useNotificationsQuery';
import { CommunicationCenter } from '../components/CommunicationCenter';
import { NotificationDetailDrawer } from '../components/NotificationDetailDrawer';
import { NotificationFiltersDrawer } from '../components/NotificationFiltersDrawer';
import { NotificationList } from '../components/NotificationList';
import { NotificationPreferencesDrawer } from '../components/NotificationPreferencesDrawer';
import { NotificationSummaryLine } from '../components/NotificationSummaryCards';
import { NotificationViewNav } from '../components/NotificationViewNav';
import { useNotificationListState } from '../hooks/useNotificationListState';
import { notificationCapabilities } from '../model/capabilities';
import { toActiveFilterChips } from '../model/filters';
import type { NotificationPatch } from '../model/notification-service';
import {
  NOTIFICATION_SORTS,
  NOTIFICATION_SORT_LABELS,
  countNotificationViews,
  filterNotifications,
  groupNotifications,
  isNotificationSort,
  sortNotifications,
  summarizeNotifications,
} from '../model/selectors';
import {
  NOTIFICATION_CATEGORIES,
  NOTIFICATION_CATEGORY_META,
  NOTIFICATION_STATUS_FILTERS,
  isNotificationCategory,
  type DoctorNotification,
  type NotificationStatusFilter,
} from '../model/types';

/**
 * Notifications & Communication Center — UX §1.3. Two tabs: the
 * notification inbox and the communication center (colleague chats,
 * announcements, system alerts).
 *
 * The inbox is laid out like a mail client: a compact header with the
 * unread count, the views (Inbox, Unread, Read, Starred, Archived — the
 * `?status=` param, so older links still land on the same list) beside the
 * list on large screens and above it as scrolling chips on small ones, one
 * toolbar (search, category, sort, the Filters drawer for the rest), and
 * dense rows grouped by day for the date sorts. Search, filters, sort and
 * pagination run over the whole list the service returns, not one page of
 * it. Every read-state mutation reconciles the shared badge query, so the
 * navbar bell and nav badges update everywhere at once.
 */

const ALL_CATEGORIES = 'all';

/** Starred and Archived exist only where the service keeps those flags. */
const VIEWS: readonly NotificationStatusFilter[] = notificationCapabilities.organize
  ? NOTIFICATION_STATUS_FILTERS
  : NOTIFICATION_STATUS_FILTERS.filter((view) => view !== 'starred' && view !== 'archived');

/**
 * What a bulk patch did, for its toast: "3 notifications marked as read". A
 * whole plural message per outcome rather than a count glued to an English
 * verb, so each language words the sentence (and agrees the noun) itself.
 */
function bulkDoneKey(patch: NotificationPatch): PluralMessageKey {
  if (patch.read === true) return 'notifications.done.markedRead';
  if (patch.read === false) return 'notifications.done.markedUnread';
  if (patch.archived === true) return 'notifications.done.archived';
  if (patch.archived === false) return 'notifications.done.movedToInbox';
  if (patch.favorite === true) return 'notifications.done.starred';
  if (patch.favorite === false) return 'notifications.done.unstarred';
  if (patch.pinned === true) return 'notifications.done.pinned';
  return 'notifications.done.unpinned';
}

const VIEW_EMPTY: Record<
  NotificationStatusFilter,
  { readonly title: MessageKey; readonly description: MessageKey }
> = {
  active: {
    title: 'notifications.empty.active.title',
    description: 'notifications.empty.active.body',
  },
  unread: {
    title: 'notifications.empty.unread.title',
    description: 'notifications.empty.unread.body',
  },
  read: {
    title: 'notifications.empty.read.title',
    description: 'notifications.empty.read.body',
  },
  starred: {
    title: 'notifications.empty.starred.title',
    description: 'notifications.empty.starred.body',
  },
  archived: {
    title: 'notifications.empty.archived.title',
    description: 'notifications.empty.archived.body',
  },
};

export function NotificationsPage({
  staffHome,
}: {
  /**
   * Home of a workspace that is not the doctor's. The page is then the inbox
   * alone: the conversations and the links to charts are the doctor area's,
   * which the router refuses to everybody else.
   */
  staffHome?: string;
} = {}) {
  const t = useT();
  const { toast } = useToast();
  const list = useNotificationListState();
  const filtersDrawer = useDisclosure();
  const preferencesDrawer = useDisclosure();

  const listQuery = useNotificationsListQuery();
  const conversationsQuery = useConversationsQuery();
  const updateMutation = useUpdateNotificationsMutation();
  const deleteMutation = useDeleteNotificationsMutation();
  const archiveReadMutation = useArchiveAllReadMutation();

  const { text: searchInput, setText: setSearchInput } = useSearchBox(list.q, list.setQuery);

  const [selectedIds, setSelectedIds] = useState<readonly string[]>([]);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<readonly string[] | null>(null);
  const [confirmClearRead, setConfirmClearRead] = useState(false);

  // A selection is of rows on screen: changing what is on screen drops it,
  // so a bulk action can never reach rows the doctor can no longer see.
  useEffect(() => {
    setSelectedIds([]);
  }, [list.filters, list.q, list.sort, list.page, list.pageSize]);

  const notifications = useMemo(() => listQuery.data ?? [], [listQuery.data]);
  const summary = useMemo(() => summarizeNotifications(notifications), [notifications]);
  const viewCounts = useMemo(() => countNotificationViews(notifications), [notifications]);
  const filtered = useMemo(
    () => filterNotifications(notifications, list.q, list.filters),
    [notifications, list.q, list.filters],
  );
  const sorted = useMemo(() => sortNotifications(filtered, list.sort), [filtered, list.sort]);
  const pageRows = useMemo(
    () => pageSlice(sorted, list.page, list.pageSize),
    [sorted, list.page, list.pageSize],
  );
  // Groups the visible page only: pagination counts stay those of `sorted`.
  const groups = useMemo(() => groupNotifications(pageRows, list.sort), [pageRows, list.sort]);

  const detailNotification =
    detailId !== null
      ? (notifications.find((notification) => notification.id === detailId) ?? null)
      : null;

  const unreadMessages = (conversationsQuery.data ?? []).reduce(
    (sum, conversation) => sum + conversation.unreadCount,
    0,
  );

  // The list rolls itself back on a refused write (DP-05); this says so, so a
  // row that reappears is never a silent mystery. A bulk action also says
  // when it worked — and only then.
  //
  // `mutateAsync`, not `mutate(vars, { onSuccess })`: TanStack Query runs a
  // `mutate` call's own callbacks only for the LATEST call on the observer,
  // so a second bulk action started before the first settled swallowed the
  // first one's toast. Each call's promise reports its own outcome.
  const { mutateAsync: updateNotifications } = updateMutation;
  const patch = useCallback(
    (ids: readonly string[], value: NotificationPatch, options?: { readonly bulk?: boolean }) => {
      updateNotifications({ ids, patch: value }).then(
        () => {
          if (options?.bulk) {
            toast({
              variant: 'success',
              title: t(bulkDoneKey(value), { count: ids.length }),
            });
          }
        },
        () =>
          toast({
            variant: 'error',
            title: t('notifications.toast.updateFailed', { count: ids.length }),
            // One write per row: a bulk failure may have landed part-way,
            // and the reconcile shows exactly what was kept.
            description:
              ids.length === 1
                ? t('notifications.toast.updateFailedOne')
                : t('notifications.toast.updateFailedMany'),
          }),
      );
    },
    [updateNotifications, toast, t],
  );

  const bulkPatch = (value: NotificationPatch) => {
    patch(selectedIds, value, { bulk: true });
    setSelectedIds([]);
  };

  const openNotification = useCallback(
    (notification: DoctorNotification) => {
      setDetailId(notification.id);
      if (!notification.read) patch([notification.id], { read: true });
    },
    [patch],
  );

  const requestDelete = useCallback(
    (notification: DoctorNotification) => setConfirmDelete([notification.id]),
    [],
  );

  const activeChips = toActiveFilterChips(list.filters, t);
  const view = list.filters.status;
  const isNarrowed = list.q !== '' || list.facetCount > 0;
  const drawerFacetCount = activeChips.filter((chip) => chip.id !== 'category').length;

  const clearSearchAndFilters = () => {
    setSearchInput('');
    list.clearFacets({ query: true });
  };

  const emptyState = isNarrowed ? (
    <EmptyState
      icon={SearchX}
      title={t('notifications.empty.noMatch.title')}
      description={t('notifications.empty.noMatch.body')}
      action={
        <Button variant="secondary" onClick={clearSearchAndFilters}>
          {t('notifications.clearFilters')}
        </Button>
      }
    />
  ) : view === 'active' && notifications.length === 0 ? (
    <EmptyState
      icon={BellOff}
      tone="error"
      title={t('notifications.empty.none.title')}
      description={t('notifications.empty.none.body')}
    />
  ) : (
    <EmptyState
      icon={view === 'unread' ? CheckCheck : view === 'starred' ? Star : Inbox}
      tone={view === 'unread' ? 'success' : 'neutral'}
      title={t(VIEW_EMPTY[view].title)}
      description={t(VIEW_EMPTY[view].description)}
    />
  );

  const listError = listQuery.isError
    ? { title: t('notifications.error.load'), onRetry: () => void listQuery.refetch() }
    : undefined;

  const showRows = !listQuery.isPending && !listQuery.isError && pageRows.length > 0;
  const visibleIds = pageRows.map((notification) => notification.id);
  const selectedVisible = visibleIds.filter((id) => selectedIds.includes(id)).length;
  const allVisibleSelected = showRows && selectedVisible === visibleIds.length;

  // The toolbar's action buttons show their label only where the whole
  // toolbar fits one row with it (2xl). Below that each is its icon, with the
  // label kept as the accessible name and shown as a tooltip — on a phone
  // they share the search row instead of stacking a third row, and on a
  // laptop they stop wrapping onto a second.
  const labelledActions = useMediaQuery('(min-width: 1536px)');
  const actionLabel = (text: string) => <span className="sr-only 2xl:not-sr-only">{text}</span>;
  const withTip = (label: string, control: ReactElement) => (
    <Tooltip content={label} disabled={labelledActions}>
      {control}
    </Tooltip>
  );

  const filtersLabel =
    drawerFacetCount > 0
      ? t('notifications.filtersCount', { count: drawerFacetCount })
      : t('notifications.filters');

  const toolbar = (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        {/* Select-all lives at the head of the toolbar, where the idle
            selection bar used to repeat the pagination's count in a card of
            its own. Bulk actions appear only once something is selected. */}
        {listQuery.isPending ? (
          // Its slot, held while the list loads, so the search does not jump
          // sideways when the rows (and the checkbox) arrive.
          <span aria-hidden="true" className="h-8 w-7 shrink-0" />
        ) : null}
        {showRows ? (
          <span className="flex h-8 shrink-0 items-center ps-1">
            <Checkbox
              aria-label={t('notifications.selectAll')}
              checked={allVisibleSelected}
              indeterminate={selectedVisible > 0 && !allVisibleSelected}
              onChange={(event) => setSelectedIds(event.target.checked ? visibleIds : [])}
            />
          </span>
        ) : null}
        <div className="min-w-[min(100%,8rem)] flex-1 sm:min-w-[min(100%,14rem)]">
          <SearchBar
            label={t('notifications.search.label')}
            placeholder={t('notifications.search.placeholder')}
            value={searchInput}
            onValueChange={setSearchInput}
            resultCount={listQuery.isPending ? null : filtered.length}
          />
        </div>
        {/* Phones: the selects share the second row (`order-last`); sm+:
            DOM order is the visual order, so Tab runs left to right. (Not
            `max-sm:`, which this config's extended screens switch off.) */}
        <div className="order-last flex w-full max-w-full flex-wrap gap-2 sm:order-none sm:w-auto">
          <Select
            aria-label={t('notifications.filter.category')}
            containerClassName="min-w-[8.5rem] max-w-full flex-1 basis-[8.5rem] sm:w-44 sm:flex-none sm:basis-auto"
            options={[
              { value: ALL_CATEGORIES, label: t('notifications.allCategories') },
              ...NOTIFICATION_CATEGORIES.map((category) => ({
                value: category,
                label: t(NOTIFICATION_CATEGORY_META[category].labelKey),
              })),
            ]}
            value={list.filters.category ?? ALL_CATEGORIES}
            onChange={(value) =>
              list.setFilter('category', isNotificationCategory(value) ? value : null)
            }
          />
          <Select
            aria-label={t('notifications.sort.label')}
            containerClassName="min-w-[8.5rem] max-w-full flex-1 basis-[8.5rem] sm:w-40 sm:flex-none sm:basis-auto"
            options={NOTIFICATION_SORTS.map((sort) => ({
              value: sort,
              label: t(NOTIFICATION_SORT_LABELS[sort]),
            }))}
            value={list.sort}
            onChange={(value) => {
              if (isNotificationSort(value)) list.setSort(value);
            }}
          />
        </div>
        {/* Phones: the actions follow the search on its row and the selects
            share the row below — two rows where there were three. sm+: one
            row that wraps only when the width runs out. The selects keep an
            8.5rem floor so a 320px screen never squeezes them to "A…" and
            "N…" (seen in a real browser). */}
        <div data-toolbar-actions className="flex flex-wrap items-center gap-1">
          {withTip(
            filtersLabel,
            <Button
              variant="secondary"
              size="sm"
              leadingIcon={SlidersHorizontal}
              onClick={filtersDrawer.open}
              aria-expanded={filtersDrawer.isOpen}
            >
              {actionLabel(filtersLabel)}
              {/* The count the label carries, kept visible while the label is
                  icon-only: the active facets still show as chips below. */}
              {drawerFacetCount > 0 ? (
                <span
                  aria-hidden="true"
                  className="rounded-pill bg-primary-fill px-1.5 text-caption font-semibold tabular-nums text-primary-fill-text 2xl:hidden"
                >
                  {drawerFacetCount}
                </span>
              ) : null}
            </Button>,
          )}
          <Tooltip content={t('notifications.refresh')}>
            <IconButton
              icon={RefreshCw}
              size="sm"
              aria-label={t('notifications.refreshLabel')}
              loading={listQuery.isFetching && !listQuery.isPending}
              onClick={() => void listQuery.refetch()}
            />
          </Tooltip>
          {isNarrowed
            ? withTip(
                t('notifications.clearFilters'),
                <Button variant="ghost" size="sm" leadingIcon={X} onClick={clearSearchAndFilters}>
                  {actionLabel(t('notifications.clearFilters'))}
                </Button>,
              )
            : null}
          {/* Inbox-level actions: they act on the inbox, so they sit with the
              inbox's own controls (and only on the Notifications tab). */}
          {notificationCapabilities.clearRead
            ? withTip(
                t('notifications.clearRead'),
                <Button
                  variant="secondary"
                  size="sm"
                  leadingIcon={MailX}
                  onClick={() => setConfirmClearRead(true)}
                >
                  {actionLabel(t('notifications.clearRead'))}
                </Button>,
              )
            : null}
          {notificationCapabilities.preferences
            ? withTip(
                t('notifications.preferences'),
                <Button
                  variant="secondary"
                  size="sm"
                  leadingIcon={Settings}
                  onClick={preferencesDrawer.open}
                >
                  {actionLabel(t('notifications.preferences'))}
                </Button>,
              )
            : null}
        </div>
      </div>
      {activeChips.length > 0 ? (
        <FilterBar
          filters={activeChips}
          onRemove={list.removeFilter}
          onClearAll={() => list.clearFacets()}
        />
      ) : null}
    </div>
  );

  // Selection mode: shown only while something is selected. The range it
  // used to print when idle ("1–4 of 4") is the pagination's own count, which
  // stays in the footer as the one place a count is shown. It sits after the
  // list, sticky to the bottom of the scroll area, so ticking a row never
  // moves the rows under the pointer (inserted above, it pushed them ~56px).
  const selectionBar =
    showRows && selectedIds.length > 0 ? (
      <div
        data-selection-bar
        className="sticky bottom-3 z-10 flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1 rounded-surface border border-primary bg-primary-subtle px-3 py-1.5 shadow-popover"
      >
        <p role="status" className="text-body-sm font-medium text-primary">
          {t('notifications.selectedCount', { count: selectedIds.length })}
        </p>
        <div className="flex flex-wrap items-center gap-1">
          <Button
            variant="ghost"
            size="sm"
            leadingIcon={MailOpen}
            onClick={() => bulkPatch({ read: true })}
          >
            {t('notifications.bulk.markRead')}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            leadingIcon={MailCheck}
            onClick={() => bulkPatch({ read: false })}
          >
            {t('notifications.bulk.markUnread')}
          </Button>
          {notificationCapabilities.organize ? (
            <Button
              variant="ghost"
              size="sm"
              leadingIcon={Archive}
              onClick={() => bulkPatch({ archived: true })}
            >
              {t('notifications.bulk.archive')}
            </Button>
          ) : null}
          {notificationCapabilities.remove ? (
            <Button
              variant="ghost"
              size="sm"
              leadingIcon={Trash2}
              onClick={() => setConfirmDelete(selectedIds)}
            >
              {t('notifications.bulk.delete')}
            </Button>
          ) : null}
          <Button variant="ghost" size="sm" onClick={() => setSelectedIds([])}>
            {t('notifications.bulk.clearSelection')}
          </Button>
        </div>
      </div>
    ) : null;

  const inboxTab = (
    <div className="grid gap-3 lg:grid-cols-[min(12.5rem,30%)_minmax(0,1fr)] lg:gap-5">
      <div className="min-w-0 lg:sticky lg:top-4 lg:self-start">
        <NotificationViewNav
          value={view}
          counts={listQuery.isPending ? null : viewCounts}
          onChange={list.setView}
          views={VIEWS}
        />
      </div>

      <div className="flex min-w-0 flex-col gap-3">
        {toolbar}

        <NotificationList
          notifications={pageRows}
          groups={groups}
          selectedIds={selectedIds}
          onSelectionChange={setSelectedIds}
          onOpen={openNotification}
          onPatch={patch}
          onDelete={requestDelete}
          loading={listQuery.isPending}
          error={listError}
          emptyState={emptyState}
        />

        {selectionBar}

        {!listQuery.isPending && !listQuery.isError && sorted.length > 0 ? (
          <Pagination
            page={list.page}
            pageSize={list.pageSize}
            totalItems={sorted.length}
            onPageChange={list.setPage}
            onPageSizeChange={list.setPageSize}
          />
        ) : null}
      </div>
    </div>
  );

  const tabs: readonly TabItem[] = [
    { value: 'inbox', label: t('nav.notifications'), count: summary.unread, content: inboxTab },
    {
      value: 'messages',
      label: t('nav.messages'),
      count: unreadMessages,
      content: (
        <CommunicationCenter
          conversationId={list.conversationId}
          onOpenConversation={list.setConversation}
        />
      ),
    },
  ];

  return (
    <PageContainer width="2xl">
      <PageSections gap={3}>
        <ContentHeader
          title={t('nav.notifications')}
          icon={Bell}
          tone="error"
          breadcrumb={
            <Breadcrumb
              items={[
                { label: t('nav.overview'), href: staffHome ?? routes.doctor.overview },
                { label: t('nav.notifications') },
              ]}
            />
          }
          // The unread / today / this-week line rides the title row rather
          // than taking a row of its own above the tabs, so the inbox starts
          // one line higher; it wraps under the title on a narrow screen.
          actions={<NotificationSummaryLine summary={summary} loading={listQuery.isPending} />}
        />

        {staffHome === undefined ? (
          <Tabs
            aria-label={t('notifications.tabsLabel')}
            items={tabs}
            value={list.tab}
            onValueChange={list.setTab}
          />
        ) : (
          inboxTab
        )}
      </PageSections>

      <NotificationFiltersDrawer
        open={filtersDrawer.isOpen}
        onClose={filtersDrawer.close}
        filters={list.filters}
        onFilterChange={list.setFilter}
        onClear={() => list.clearFacets()}
      />

      <NotificationPreferencesDrawer
        open={preferencesDrawer.isOpen}
        onClose={preferencesDrawer.close}
      />

      <NotificationDetailDrawer
        notification={detailNotification}
        relatedLinks={staffHome === undefined}
        onClose={() => setDetailId(null)}
        onPatch={patch}
        onDelete={(notification) => setConfirmDelete([notification.id])}
      />

      <ConfirmationDialog
        open={confirmDelete !== null}
        onClose={() => setConfirmDelete(null)}
        onConfirm={() => {
          if (confirmDelete) {
            const count = confirmDelete.length;
            deleteMutation.mutate(confirmDelete, {
              onSuccess: () =>
                toast({ variant: 'success', title: t('notifications.done.deleted', { count }) }),
              onError: () =>
                toast({
                  variant: 'error',
                  title: t('notifications.deleteFailed', { count }),
                  description: t('notifications.deleteFailed.body'),
                }),
            });
            setSelectedIds([]);
            if (detailId !== null && confirmDelete.includes(detailId)) setDetailId(null);
          }
          setConfirmDelete(null);
        }}
        title={t('notifications.delete.title', { count: confirmDelete?.length ?? 0 })}
        description={t('notifications.delete.body')}
        confirmLabel={t('notifications.bulk.delete')}
        tone="destructive"
      />

      <ConfirmationDialog
        open={confirmClearRead}
        onClose={() => setConfirmClearRead(false)}
        onConfirm={() => {
          archiveReadMutation.mutate(undefined, {
            onSuccess: (count) =>
              toast({
                variant: 'success',
                title: t('notifications.done.archivedRead', { count }),
              }),
            onError: () =>
              toast({
                variant: 'error',
                title: t('notifications.archiveReadFailed'),
                description: t('notifications.archiveReadFailed.body'),
              }),
          });
          setConfirmClearRead(false);
        }}
        title={t('notifications.clearRead.title')}
        description={t('notifications.clearRead.body')}
        confirmLabel={t('notifications.clearRead.confirm')}
        tone="primary"
      />
    </PageContainer>
  );
}
