import { useState } from 'react';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Eye, LockKeyhole } from 'lucide-react';
import { Link, useParams } from 'react-router-dom';

import { registerSessionMemoryReset } from '@/api/session-memory';
import { failureTitle } from '@/api/write-refusal';
import { useAuth, useToast } from '@/app/providers';
import { Alert, EmptyState } from '@/components/feedback';
import { Badge, Button, PasswordInput, Select, Textarea } from '@/components/ui';
import { formatDateTime, useT, type MessageKey } from '@/i18n';
import { routes } from '@/routes';

import { AsyncSection, Panel } from '../../components/primitives';
import { SectionShell } from '../../components/SectionShell';
import { WatermarkOverlay } from '../WatermarkOverlay';

import {
  JUSTIFICATIONS,
  isGrantRequired,
  oversightKeys,
  oversightService,
  type AccessGrant,
  type ConversationContent,
  type Justification,
} from './oversight-service';
import { oversightRefusal } from './refusal';

/**
 * The read-only conversation viewer in a live build (API §9.11, ADR-006).
 *
 * The server decides everything: without an active grant the content read
 * answers 403 `grant_required` and this page offers the access request
 * instead — justification, reason, password. A request is issued pending and
 * becomes a grant only when a different administrator approves it; until
 * then the page says so and shows the request id to hand over. With a grant,
 * the messages render under the server's watermark, and every read is
 * audited server-side with the grant's reference.
 */

const JUSTIFICATION_LABEL: Record<Justification, MessageKey> = {
  complaint: 'admin.oversight.justification.complaint',
  safety: 'admin.oversight.justification.safety',
  legal: 'admin.oversight.justification.legal',
  audit: 'admin.oversight.justification.audit',
};

const MIN_REASON = 10;

const REQUEST_KEY_PREFIX = 'medora.admin.oversight.request.';

/** The request one administrator made for a thread, kept for their session in this tab. */
function storageKey(adminId: string, conversationId: string): string {
  return `${REQUEST_KEY_PREFIX}${adminId}.${conversationId}`;
}

// A request belongs to the administrator who made it, and ends with their session.
registerSessionMemoryReset((sameAccount) => {
  if (sameAccount) return;
  try {
    Object.keys(window.sessionStorage)
      .filter((key) => key.startsWith(REQUEST_KEY_PREFIX))
      .forEach((key) => window.sessionStorage.removeItem(key));
  } catch {
    // Storage unavailable: nothing was kept.
  }
});

function readStoredRequest(adminId: string, conversationId: string): AccessGrant | null {
  try {
    const raw = window.sessionStorage.getItem(storageKey(adminId, conversationId));
    return raw === null ? null : (JSON.parse(raw) as AccessGrant);
  } catch {
    return null;
  }
}

function writeStoredRequest(
  adminId: string,
  conversationId: string,
  grant: AccessGrant | null,
): void {
  const key = storageKey(adminId, conversationId);
  try {
    if (grant === null) window.sessionStorage.removeItem(key);
    else window.sessionStorage.setItem(key, JSON.stringify(grant));
  } catch {
    // Storage unavailable: the request still exists server-side.
  }
}

export function LiveConversationViewerPage() {
  const t = useT();
  const adminId = useAuth().user?.id ?? '';
  const { conversationId = '' } = useParams<{ conversationId: string }>();
  const [request, setRequest] = useState<AccessGrant | null>(() =>
    readStoredRequest(adminId, conversationId),
  );
  const content = useQuery({
    queryKey: oversightKeys.content(conversationId),
    queryFn: () => oversightService.content(conversationId),
    retry: false,
  });

  const remember = (grant: AccessGrant | null) => {
    writeStoredRequest(adminId, conversationId, grant);
    setRequest(grant);
  };

  const grantRequired = content.isError && isGrantRequired(content.error);

  return (
    <SectionShell slug="communications">
      <div className="flex flex-col gap-4">
        <Link
          to={routes.admin.communications}
          className="inline-flex w-fit items-center gap-1.5 text-body-sm font-medium text-primary hover:underline"
        >
          <ArrowLeft aria-hidden="true" className="h-4 w-4 rtl:-scale-x-100" strokeWidth={1.75} />
          {t('admin.oversight.viewer.back')}
        </Link>
        {grantRequired ? (
          request !== null && request.status === 'pending' ? (
            <PendingRequestPanel
              request={request}
              onWithdrawn={() => remember(null)}
              onCheck={() => void content.refetch()}
              checking={content.isFetching}
            />
          ) : (
            <RequestAccessPanel conversationId={conversationId} onRequested={remember} />
          )
        ) : (
          <AsyncSection
            isLoading={content.isLoading}
            isError={content.isError}
            error={content.error}
            onRetry={() => void content.refetch()}
          >
            {content.data ? (
              <ContentPanel
                content={content.data}
                request={request}
                onEnded={() => {
                  remember(null);
                  void content.refetch();
                }}
              />
            ) : null}
          </AsyncSection>
        )}
      </div>
    </SectionShell>
  );
}

function RequestAccessPanel({
  conversationId,
  onRequested,
}: {
  conversationId: string;
  onRequested: (grant: AccessGrant) => void;
}) {
  const t = useT();
  const { toast } = useToast();
  const [category, setCategory] = useState<Justification>('complaint');
  const [reason, setReason] = useState('');
  const [password, setPassword] = useState('');
  const [reasonError, setReasonError] = useState<string | undefined>(undefined);
  const request = useMutation({
    mutationFn: () =>
      oversightService.requestAccess(conversationId, {
        justificationCategory: category,
        reason: reason.trim(),
        password,
      }),
    onSuccess: (grant) => {
      setPassword('');
      toast({
        variant: 'success',
        title: t('admin.oversight.request.sent', { ref: grant.accessRef }),
      });
      onRequested(grant);
    },
    onError: () => setPassword(''),
  });

  const submit = () => {
    if (reason.trim().length < MIN_REASON) {
      setReasonError(t('admin.oversight.request.reasonTooShort', { min: MIN_REASON }));
      return;
    }
    setReasonError(undefined);
    if (password === '' || request.isPending) return;
    request.mutate();
  };

  return (
    <Panel
      title={t('admin.oversight.request.title')}
      description={t('admin.oversight.request.description')}
      icon={LockKeyhole}
      tone="warning"
    >
      <form
        noValidate
        className="flex max-w-xl flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        {request.isError ? (
          <Alert variant="error" title={failureTitle(request.error, t('admin.oversight.notChanged'))}>
            {oversightRefusal(request.error)}
          </Alert>
        ) : null}
        <Select
          label={t('admin.oversight.request.category')}
          options={JUSTIFICATIONS.map((value) => ({
            value,
            label: t(JUSTIFICATION_LABEL[value]),
          }))}
          value={category}
          onChange={(value) => {
            const match = JUSTIFICATIONS.find((entry) => entry === value);
            if (match !== undefined) setCategory(match);
          }}
        />
        <Textarea
          label={t('admin.oversight.request.reason')}
          helperText={t('admin.oversight.request.reasonHelp')}
          rows={3}
          value={reason}
          onChange={(event) => setReason(event.target.value)}
          error={reasonError}
        />
        <PasswordInput
          label={t('admin.oversight.request.password')}
          value={password}
          autoComplete="current-password"
          onChange={(event) => setPassword(event.target.value)}
        />
        <div>
          <Button type="submit" loading={request.isPending} disabled={password === ''}>
            {t('admin.oversight.request.submit')}
          </Button>
        </div>
      </form>
    </Panel>
  );
}

function PendingRequestPanel({
  request,
  onWithdrawn,
  onCheck,
  checking,
}: {
  request: AccessGrant;
  onWithdrawn: () => void;
  onCheck: () => void;
  checking: boolean;
}) {
  const t = useT();
  const withdraw = useWithdraw(request.id, onWithdrawn);

  return (
    <Panel
      title={t('admin.oversight.pending.title')}
      description={t('admin.oversight.pending.description')}
      icon={LockKeyhole}
      tone="info"
    >
      <dl className="mb-3 grid grid-cols-1 gap-2 text-body-sm sm:grid-cols-2">
        <div>
          <dt className="text-caption text-text-secondary">
            {t('admin.oversight.pending.requestId')}
          </dt>
          <dd className="break-all font-mono text-text-primary" dir="ltr">
            {request.id}
          </dd>
        </div>
        <div>
          <dt className="text-caption text-text-secondary">{t('admin.oversight.accessRef')}</dt>
          <dd className="font-mono text-text-primary" dir="ltr">
            {request.accessRef}
          </dd>
        </div>
      </dl>
      {withdraw.isError ? (
        <Alert variant="error" className="mb-3" title={failureTitle(withdraw.error, t('admin.oversight.notChanged'))}>
          {oversightRefusal(withdraw.error)}
        </Alert>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" onClick={onCheck} loading={checking}>
          {t('admin.oversight.pending.check')}
        </Button>
        <Button
          size="sm"
          variant="secondary"
          loading={withdraw.isPending}
          onClick={() => withdraw.mutate()}
        >
          {t('admin.oversight.pending.withdraw')}
        </Button>
      </div>
    </Panel>
  );
}

function useWithdraw(requestId: string, onDone: () => void) {
  const t = useT();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => oversightService.revoke(requestId),
    onSuccess: () => {
      toast({ variant: 'success', title: t('admin.oversight.ended') });
      void queryClient.invalidateQueries({ queryKey: oversightKeys.all });
      onDone();
    },
  });
}

function ContentPanel({
  content,
  request,
  onEnded,
}: {
  content: ConversationContent;
  request: AccessGrant | null;
  onEnded: () => void;
}) {
  const t = useT();
  const end = useWithdraw(request?.id ?? '', onEnded);

  return (
    <Panel
      title={t('admin.oversight.viewer.title')}
      description={t('admin.oversight.viewer.description')}
      icon={Eye}
      tone="warning"
      action={
        <Badge variant="warning" dot>
          {t('admin.oversight.viewer.readOnly')}
        </Badge>
      }
    >
      <Alert variant="warning" className="mb-3" title={t('admin.oversight.viewer.audited')}>
        {t('admin.oversight.viewer.grant', {
          ref: content.accessRef,
          expires:
            content.expiresAt === null
              ? t('admin.oversight.viewer.noExpiry')
              : formatDateTime(content.expiresAt),
        })}
      </Alert>
      {end.isError ? (
        <Alert variant="error" className="mb-3" title={failureTitle(end.error, t('admin.oversight.notChanged'))}>
          {oversightRefusal(end.error)}
        </Alert>
      ) : null}
      {request !== null ? (
        <div className="mb-3">
          <Button
            size="sm"
            variant="secondary"
            loading={end.isPending}
            onClick={() => end.mutate()}
          >
            {t('admin.oversight.viewer.end')}
          </Button>
        </div>
      ) : null}
      <div className="relative overflow-hidden rounded-surface border border-border bg-background p-3">
        <WatermarkOverlay name={content.watermark} at={content.accessRef} />
        {content.messages.length === 0 ? (
          <EmptyState title={t('admin.oversight.viewer.empty')} headingLevel="h3" />
        ) : (
          <ol className="relative flex flex-col gap-2">
            {content.messages.map((message) => (
              <li
                key={message.id}
                className="rounded-surface border border-border bg-surface p-2.5"
              >
                <p className="text-caption text-text-secondary">
                  <span className="font-mono" dir="ltr">
                    {message.authorId === null
                      ? t('admin.oversight.viewer.system')
                      : message.authorId.slice(0, 8)}
                  </span>
                  {' · '}
                  {formatDateTime(message.sentAt)}
                  {message.editedAt === null ? '' : ` · ${t('admin.oversight.viewer.edited')}`}
                </p>
                <p className="whitespace-pre-wrap text-body-sm text-text-primary">{message.body}</p>
              </li>
            ))}
          </ol>
        )}
      </div>
    </Panel>
  );
}
