import { useState } from 'react';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Flag, KeyRound, MessagesSquare } from 'lucide-react';
import { Link } from 'react-router-dom';

import { failureTitle } from '@/api/write-refusal';
import { useToast } from '@/app/providers';
import { Alert, EmptyState } from '@/components/feedback';
import { Badge, Button, Input, Modal, Pagination, Select, Textarea } from '@/components/ui';
import { formatDateTime, formatNumber, useT, type MessageKey } from '@/i18n';
import { routes } from '@/routes';
import { isApiError } from '@/types/api';

import { AsyncSection, Panel } from '../../components/primitives';
import { SectionShell } from '../../components/SectionShell';

import {
  FLAG_RESOLUTIONS,
  FLAG_STATUSES,
  PAGE_SIZE,
  oversightKeys,
  oversightService,
  type ConversationKind,
  type FlagResolution,
  type FlagStatus,
  type MessageFlag,
  type OversightConversation,
} from './oversight-service';
import { oversightRefusal } from './refusal';

/**
 * Communication Monitoring in a live build (ADM-06 over API §9.11).
 *
 * Read-only by construction: the conversations table is the server's
 * metadata projection — no message text, the patient's MRN already masked —
 * and the content of a thread is reached only through the viewer, behind a
 * justified grant a second administrator approves. The flags queue is the
 * one place a decision is recorded, and its note is mandatory.
 */

const KIND_LABEL: Record<ConversationKind, MessageKey> = {
  DIRECT: 'admin.oversight.kind.direct',
  GROUP: 'admin.oversight.kind.group',
  ANNOUNCEMENT: 'admin.oversight.kind.announcement',
  SYSTEM: 'admin.oversight.kind.system',
};

const FLAG_STATUS_LABEL: Record<FlagStatus, MessageKey> = {
  open: 'admin.oversight.flags.status.open',
  under_review: 'admin.oversight.flags.status.underReview',
  resolved: 'admin.oversight.flags.status.resolved',
};

const RESOLUTION_LABEL: Record<FlagResolution, MessageKey> = {
  dismissed: 'admin.oversight.flags.resolution.dismissed',
  warned: 'admin.oversight.flags.resolution.warned',
  escalated: 'admin.oversight.flags.resolution.escalated',
};

function isFlagStatus(value: string): value is FlagStatus {
  return (FLAG_STATUSES as readonly string[]).includes(value);
}

function isResolution(value: string): value is FlagResolution {
  return (FLAG_RESOLUTIONS as readonly string[]).includes(value);
}

export function LiveCommunicationsSection() {
  return (
    <SectionShell slug="communications">
      <div className="flex flex-col gap-4">
        <ConversationsPanel />
        <ApproveRequestPanel />
        <FlagsPanel />
      </div>
    </SectionShell>
  );
}

function ConversationsPanel() {
  const t = useT();
  const [page, setPage] = useState(1);
  const query = useQuery({
    queryKey: oversightKeys.conversations(page),
    queryFn: () => oversightService.listConversations(page),
  });

  return (
    <Panel
      title={t('admin.oversight.conversations.title')}
      description={t('admin.oversight.conversations.description')}
      icon={MessagesSquare}
    >
      <AsyncSection
        isLoading={query.isLoading}
        isError={query.isError}
        error={query.error}
        onRetry={() => void query.refetch()}
      >
        {query.data === undefined || query.data.items.length === 0 ? (
          <EmptyState title={t('admin.oversight.conversations.empty')} headingLevel="h3" />
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full text-body-sm">
                <thead>
                  <tr className="text-caption text-text-secondary">
                    <th scope="col" className="py-1.5 pe-3 text-start font-medium">
                      {t('admin.oversight.conversations.col.conversation')}
                    </th>
                    <th scope="col" className="py-1.5 pe-3 text-start font-medium">
                      {t('admin.oversight.conversations.col.patient')}
                    </th>
                    <th scope="col" className="py-1.5 pe-3 text-end font-medium">
                      {t('admin.oversight.conversations.col.participants')}
                    </th>
                    <th scope="col" className="py-1.5 pe-3 text-end font-medium">
                      {t('admin.oversight.conversations.col.messages')}
                    </th>
                    <th scope="col" className="py-1.5 pe-3 text-start font-medium">
                      {t('admin.oversight.conversations.col.lastActivity')}
                    </th>
                    <th scope="col" className="py-1.5 text-end font-medium">
                      <span className="sr-only">{t('admin.oversight.conversations.col.open')}</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {query.data.items.map((row) => (
                    <ConversationRow key={row.id} row={row} />
                  ))}
                </tbody>
              </table>
            </div>
            <Pagination
              className="mt-3"
              page={query.data.page}
              pageSize={PAGE_SIZE}
              totalItems={query.data.totalItems}
              onPageChange={setPage}
            />
          </>
        )}
      </AsyncSection>
    </Panel>
  );
}

function ConversationRow({ row }: { row: OversightConversation }) {
  const t = useT();
  return (
    <tr className="border-t border-border">
      <td className="py-1.5 pe-3">
        <span className="block text-text-primary">{t(KIND_LABEL[row.kind])}</span>
        <span className="block font-mono text-caption text-text-secondary" dir="ltr">
          {row.id.slice(0, 8)}
        </span>
        {row.readOnly ? (
          <Badge variant="neutral" className="mt-0.5">
            {t('admin.oversight.conversations.readOnly')}
          </Badge>
        ) : null}
      </td>
      <td className="py-1.5 pe-3 font-mono text-text-secondary" dir="ltr">
        {row.patientMrn ?? '—'}
      </td>
      <td className="py-1.5 pe-3 text-end">{formatNumber(row.participantCount)}</td>
      <td className="py-1.5 pe-3 text-end">{formatNumber(row.messageCount)}</td>
      <td className="py-1.5 pe-3">{formatDateTime(row.lastActivityAt)}</td>
      <td className="py-1.5 text-end">
        <Link
          to={routes.admin.conversation(row.id)}
          className="font-medium text-primary hover:underline"
          aria-label={t('admin.oversight.conversations.openLabel', { id: row.id.slice(0, 8) })}
        >
          {t('admin.oversight.conversations.col.open')}
        </Link>
      </td>
    </tr>
  );
}

/**
 * The second pair of eyes. The API serves no queue of pending requests, so
 * the requester hands their request id over and the approver enters it here;
 * the server refuses a self-approval (403) and a request no longer pending (409).
 */
function ApproveRequestPanel() {
  const t = useT();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [requestId, setRequestId] = useState('');
  const approve = useMutation({
    mutationFn: (id: string) => oversightService.approve(id),
    onSuccess: (grant) => {
      setRequestId('');
      toast({
        variant: 'success',
        title: t('admin.oversight.approve.done', { ref: grant.accessRef }),
      });
      void queryClient.invalidateQueries({ queryKey: oversightKeys.all });
    },
  });

  return (
    <Panel
      title={t('admin.oversight.approve.title')}
      description={t('admin.oversight.approve.description')}
      icon={KeyRound}
      tone="warning"
    >
      <form
        noValidate
        className="flex flex-col gap-3 sm:flex-row sm:items-end"
        onSubmit={(event) => {
          event.preventDefault();
          if (requestId.trim() !== '') approve.mutate(requestId.trim());
        }}
      >
        <Input
          label={t('admin.oversight.approve.requestId')}
          value={requestId}
          onChange={(event) => setRequestId(event.target.value)}
          containerClassName="sm:w-96"
          dir="ltr"
        />
        <Button type="submit" loading={approve.isPending} disabled={requestId.trim() === ''}>
          {t('admin.oversight.approve.submit')}
        </Button>
      </form>
      {approve.isError ? (
        <Alert variant="error" className="mt-3" title={failureTitle(approve.error, t('admin.oversight.notChanged'))}>
          {isApiError(approve.error) && approve.error.kind === 'forbidden'
            ? t('admin.oversight.approve.forbidden')
            : oversightRefusal(approve.error)}
        </Alert>
      ) : null}
    </Panel>
  );
}

function FlagsPanel() {
  const t = useT();
  const [status, setStatus] = useState<FlagStatus | 'all'>('open');
  const [page, setPage] = useState(1);
  const [resolving, setResolving] = useState<MessageFlag | null>(null);
  const query = useQuery({
    queryKey: oversightKeys.flags(status, page),
    queryFn: () => oversightService.listFlags(status, page),
  });

  const statusOptions = [
    { value: 'all', label: t('admin.oversight.flags.status.all') },
    ...FLAG_STATUSES.map((value) => ({ value, label: t(FLAG_STATUS_LABEL[value]) })),
  ];

  return (
    <Panel
      title={t('admin.oversight.flags.title')}
      description={t('admin.oversight.flags.description')}
      icon={Flag}
      tone="error"
      action={
        <Select
          aria-label={t('admin.oversight.flags.filter')}
          options={statusOptions}
          value={status}
          onChange={(value) => {
            setStatus(value === 'all' || isFlagStatus(value) ? value : 'open');
            setPage(1);
          }}
          containerClassName="w-44"
        />
      }
    >
      <AsyncSection
        isLoading={query.isLoading}
        isError={query.isError}
        error={query.error}
        onRetry={() => void query.refetch()}
      >
        {query.data === undefined || query.data.items.length === 0 ? (
          <EmptyState title={t('admin.oversight.flags.empty')} headingLevel="h3" />
        ) : (
          <>
            <ul className="flex flex-col divide-y divide-border">
              {query.data.items.map((flag) => (
                <li key={flag.id} className="flex flex-col gap-1 py-2.5 text-body-sm">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge variant={flag.status === 'resolved' ? 'neutral' : 'warning'}>
                      {isFlagStatus(flag.status) ? t(FLAG_STATUS_LABEL[flag.status]) : flag.status}
                    </Badge>
                    <span className="font-mono text-caption text-text-secondary" dir="ltr">
                      {flag.category} · {flag.source}
                    </span>
                    <span className="text-caption text-text-secondary">
                      {formatDateTime(flag.createdAt)}
                    </span>
                  </div>
                  <p className="text-text-primary">{flag.excerpt}</p>
                  {flag.resolution !== null ? (
                    <p className="text-caption text-text-secondary">
                      {t('admin.oversight.flags.resolvedAs', {
                        resolution: isResolution(flag.resolution)
                          ? t(RESOLUTION_LABEL[flag.resolution])
                          : flag.resolution,
                        note: flag.resolutionNote ?? '',
                      })}
                    </p>
                  ) : (
                    <div>
                      <Button size="sm" variant="secondary" onClick={() => setResolving(flag)}>
                        {t('admin.oversight.flags.resolve')}
                      </Button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
            <Pagination
              className="mt-3"
              page={query.data.page}
              pageSize={PAGE_SIZE}
              totalItems={query.data.totalItems}
              onPageChange={setPage}
            />
          </>
        )}
      </AsyncSection>
      <ResolveFlagDialog flag={resolving} onClose={() => setResolving(null)} />
    </Panel>
  );
}

const MIN_NOTE = 5;

function ResolveFlagDialog({ flag, onClose }: { flag: MessageFlag | null; onClose: () => void }) {
  const t = useT();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [resolution, setResolution] = useState<FlagResolution>('dismissed');
  const [note, setNote] = useState('');
  const [noteError, setNoteError] = useState<string | undefined>(undefined);
  const resolve = useMutation({
    mutationFn: (input: { flagId: string; resolution: FlagResolution; note: string }) =>
      oversightService.resolveFlag(input.flagId, input),
    onSuccess: () => {
      toast({ variant: 'success', title: t('admin.oversight.flags.resolved') });
      void queryClient.invalidateQueries({ queryKey: oversightKeys.all });
      close();
    },
  });

  function close() {
    setResolution('dismissed');
    setNote('');
    setNoteError(undefined);
    resolve.reset();
    onClose();
  }

  const submit = () => {
    if (flag === null) return;
    if (note.trim().length < MIN_NOTE) {
      setNoteError(t('admin.oversight.flags.noteTooShort', { min: MIN_NOTE }));
      return;
    }
    setNoteError(undefined);
    resolve.mutate({ flagId: flag.id, resolution, note: note.trim() });
  };

  return (
    <Modal
      open={flag !== null}
      onClose={close}
      title={t('admin.oversight.flags.resolveTitle')}
      description={t('admin.oversight.flags.resolveDescription')}
      footer={
        <>
          <Button variant="secondary" onClick={close} disabled={resolve.isPending}>
            {t('admin.oversight.cancel')}
          </Button>
          <Button loading={resolve.isPending} onClick={submit}>
            {t('admin.oversight.flags.resolve')}
          </Button>
        </>
      }
    >
      <form
        noValidate
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        {resolve.isError ? (
          <Alert variant="error" title={failureTitle(resolve.error, t('admin.oversight.notChanged'))}>
            {oversightRefusal(resolve.error)}
          </Alert>
        ) : null}
        <Select
          label={t('admin.oversight.flags.resolution')}
          options={FLAG_RESOLUTIONS.map((value) => ({ value, label: t(RESOLUTION_LABEL[value]) }))}
          value={resolution}
          onChange={(value) => {
            if (isResolution(value)) setResolution(value);
          }}
        />
        <Textarea
          label={t('admin.oversight.flags.note')}
          rows={3}
          value={note}
          onChange={(event) => setNote(event.target.value)}
          error={noteError}
        />
      </form>
    </Modal>
  );
}
