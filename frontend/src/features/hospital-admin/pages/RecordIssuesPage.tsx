import { useEffect, useRef, useState } from 'react';

import { useToast } from '@/app/providers';
import { Alert, EmptyState } from '@/components/feedback';
import { ContentHeader, PageContainer, PageSections } from '@/components/layout';
import { StatusBadge, type StatusKind } from '@/components/patterns';
import {
  Button,
  ConfirmationDialog,
  DataTable,
  Pagination,
  Select,
  type DataTableColumn,
} from '@/components/ui';
import { formatDate, formatDateTime, useT, type MessageKey } from '@/i18n';
import { isApiError } from '@/types/api';

import { useScopedHospital } from '../api/queries';
import { useMoveRecordIssue, useRecordIssues } from '../api/record-issue-queries';
import { RefusalAlert } from '../components/RefusalAlert';
import { isRetryable, refusalText } from '../model/errors';
import {
  RECORD_ISSUE_PAGE_SIZE,
  RECORD_ISSUE_STATUSES,
  type RecordIssue,
  type RecordIssueMove,
  type RecordIssueStatus,
} from '../model/record-issues';

const ALL = 'all';
type StatusFilter = RecordIssueStatus | typeof ALL;

const STATUS_LABEL: Readonly<Record<RecordIssueStatus, MessageKey>> = {
  open: 'hospitalAdmin.recordIssues.status.open',
  investigating: 'hospitalAdmin.recordIssues.status.investigating',
  resolved: 'hospitalAdmin.recordIssues.status.resolved',
};
const STATUS_KIND: Readonly<Record<RecordIssueStatus, StatusKind>> = {
  open: 'pending',
  investigating: 'info',
  resolved: 'completed',
};

interface MoveCopy {
  readonly action: MessageKey;
  readonly named: MessageKey;
  readonly title: MessageKey;
  readonly body: MessageKey;
  readonly done: MessageKey;
}
const MOVE: Readonly<Record<RecordIssueMove, MoveCopy>> = {
  investigating: {
    action: 'hospitalAdmin.recordIssues.investigate',
    named: 'hospitalAdmin.recordIssues.investigateNamed',
    title: 'hospitalAdmin.recordIssues.investigateTitle',
    body: 'hospitalAdmin.recordIssues.investigateBody',
    done: 'hospitalAdmin.recordIssues.investigated',
  },
  resolved: {
    action: 'hospitalAdmin.recordIssues.resolve',
    named: 'hospitalAdmin.recordIssues.resolveNamed',
    title: 'hospitalAdmin.recordIssues.resolveTitle',
    body: 'hospitalAdmin.recordIssues.resolveBody',
    done: 'hospitalAdmin.recordIssues.resolved',
  },
};

/**
 * The record issues doctors report from a medical record (API §6.9), worked
 * oldest first. Closing one records that it was handled; correcting the
 * record stays with its author, and this screen holds no clinical content
 * beyond the reporter's own description. The server decides which moves each
 * issue allows. Keyed by the hospital, so nothing outlives a change of scope.
 */
export function RecordIssuesPage() {
  const hospital = useScopedHospital();
  return <RecordIssueQueue key={hospital?.id ?? ''} />;
}

function RecordIssueQueue() {
  const t = useT();
  const { toast } = useToast();
  const [status, setStatus] = useState<StatusFilter>('open');
  const [page, setPage] = useState(1);
  const [moving, setMoving] = useState<{
    readonly issue: RecordIssue;
    readonly to: RecordIssueMove;
  } | null>(null);
  /** One write per press: `isPending` turns on only at the next render. */
  const inFlight = useRef(false);

  const list = useRecordIssues({ page, ...(status === ALL ? {} : { status }) });
  const move = useMoveRecordIssue();

  // A page emptied by the last move steps back rather than showing nothing.
  const totalPages = list.data?.totalPages;
  useEffect(() => {
    if (totalPages !== undefined && page > Math.max(1, totalPages)) {
      setPage(Math.max(1, totalPages));
    }
  }, [page, totalPages]);

  const confirm = () => {
    if (moving === null || inFlight.current) return;
    inFlight.current = true;
    const { done } = MOVE[moving.to];
    move.mutate(
      { id: moving.issue.id, status: moving.to },
      {
        onSuccess: () => {
          setMoving(null);
          toast({ variant: 'success', title: t(done, { record: moving.issue.record.id }) });
        },
        onSettled: () => {
          inFlight.current = false;
        },
      },
    );
  };

  const columns: readonly DataTableColumn<RecordIssue>[] = [
    {
      id: 'record',
      header: t('hospitalAdmin.recordIssues.field.record'),
      rowHeader: true,
      cell: ({ record, patientId }) => (
        <div className="min-w-0">
          <span className="block font-medium text-text-primary">
            <bdi>{record.id}</bdi>
          </span>
          <span className="block text-caption font-normal text-text-secondary">
            {t('hospitalAdmin.recordIssues.visit', { date: formatDate(record.visitDate) })}
          </span>
          {record.department === null ? null : (
            <span className="block text-caption font-normal text-text-secondary">
              {record.department}
            </span>
          )}
          <span className="block text-caption font-normal text-text-secondary">
            {t('hospitalAdmin.recordIssues.patient')} <bdi>{patientId}</bdi>
          </span>
        </div>
      ),
    },
    {
      id: 'description',
      header: t('hospitalAdmin.recordIssues.field.description'),
      cell: (issue) => (
        <p dir="auto" className="min-w-48 max-w-prose whitespace-pre-wrap break-words">
          {issue.description}
        </p>
      ),
    },
    {
      id: 'reported',
      header: t('hospitalAdmin.recordIssues.field.reported'),
      cell: (issue) => <Stamp at={issue.reportedAt} by={issue.reportedBy} />,
    },
    {
      id: 'status',
      header: t('hospitalAdmin.field.status'),
      cell: (issue) => (
        <div className="flex flex-col items-start gap-1">
          <StatusBadge status={STATUS_KIND[issue.status]} label={t(STATUS_LABEL[issue.status])} />
          {issue.resolvedAt === null ? null : <Stamp at={issue.resolvedAt} by={issue.resolvedBy} />}
        </div>
      ),
    },
    {
      id: 'actions',
      header: t('hospitalAdmin.recordIssues.field.actions'),
      cell: (issue) => (
        <div className="flex flex-wrap gap-1">
          {issue.moves.map((to) => (
            <Button
              key={to}
              size="sm"
              variant="ghost"
              aria-label={t(MOVE[to].named, { record: issue.record.id })}
              onClick={() => {
                move.reset();
                setMoving({ issue, to });
              }}
            >
              {t(MOVE[to].action)}
            </Button>
          ))}
        </div>
      ),
    },
  ];

  return (
    <PageContainer width="xl">
      <PageSections>
        <ContentHeader
          title={t('hospitalAdmin.recordIssues.title')}
          caption={t('hospitalAdmin.recordIssues.caption')}
          showCaption
        />

        <Select
          label={t('hospitalAdmin.field.status')}
          value={status}
          onChange={(value) => {
            setStatus(RECORD_ISSUE_STATUSES.find((known) => known === value) ?? ALL);
            setPage(1);
          }}
          options={[
            ...RECORD_ISSUE_STATUSES.map((value) => ({ value, label: t(STATUS_LABEL[value]) })),
            { value: ALL, label: t('hospitalAdmin.status.all') },
          ]}
          containerClassName="sm:w-48"
        />

        {list.isError && !isRetryable(list.error) ? (
          <RefusalAlert titleKey="hospitalAdmin.list.error" error={list.error} />
        ) : (
          <DataTable
            columns={columns}
            rows={list.data?.items ?? []}
            getRowId={(issue) => issue.id}
            caption={t('hospitalAdmin.recordIssues.title')}
            loading={list.isPending && list.fetchStatus !== 'idle'}
            error={
              list.isError
                ? {
                    title: t('hospitalAdmin.list.error'),
                    onRetry: () => void list.refetch(),
                    error: list.error,
                  }
                : undefined
            }
            emptyState={
              <EmptyState
                title={t(
                  status === ALL
                    ? 'hospitalAdmin.recordIssues.empty'
                    : 'hospitalAdmin.recordIssues.emptyFiltered',
                )}
                description={t('hospitalAdmin.recordIssues.emptyBody')}
                headingLevel="h3"
              />
            }
          />
        )}

        {list.data === undefined || list.data.totalItems <= RECORD_ISSUE_PAGE_SIZE ? null : (
          <Pagination
            page={page}
            pageSize={RECORD_ISSUE_PAGE_SIZE}
            totalItems={list.data.totalItems}
            onPageChange={setPage}
            disabled={list.isFetching}
          />
        )}
      </PageSections>

      {moving === null ? null : (
        <ConfirmationDialog
          open
          onClose={() => setMoving(null)}
          onConfirm={confirm}
          title={t(MOVE[moving.to].title, { record: moving.issue.record.id })}
          description={t(MOVE[moving.to].body)}
          confirmLabel={t(MOVE[moving.to].action)}
          cancelLabel={t('hospitalAdmin.action.cancel')}
          tone="primary"
          loading={move.isPending}
        >
          {move.error === null ? null : <MoveFailure error={move.error} />}
        </ConfirmationDialog>
      )}
    </PageContainer>
  );
}

function Stamp({ at, by }: { at: string; by: string | null }) {
  return (
    <div className="text-caption text-text-secondary">
      <span className="block">{formatDateTime(at)}</span>
      {by === null ? null : (
        <span className="block">
          <bdi>{by}</bdi>
        </span>
      )}
    </div>
  );
}

function MoveFailure({ error }: { error: unknown }) {
  const t = useT();
  // No answer, or one that is not a refusal: the move may have been applied.
  if (isRetryable(error)) {
    return (
      <Alert variant="error" title={t('hospitalAdmin.insurance.outcomeUnknown')}>
        {t('hospitalAdmin.insurance.outcomeUnknownBody')}
      </Alert>
    );
  }
  return (
    <Alert variant="error" title={t('hospitalAdmin.recordIssues.notChanged')}>
      {isApiError(error) && error.kind === 'conflict'
        ? t('hospitalAdmin.recordIssues.conflict')
        : refusalText(error, t)}
    </Alert>
  );
}
