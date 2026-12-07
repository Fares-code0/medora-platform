import { useEffect, useState, type ReactNode } from 'react';

import { useMutation } from '@tanstack/react-query';
import { Link2, Unlink } from 'lucide-react';

import { useCan, useToast } from '@/app/providers';
import { Alert } from '@/components/feedback';
import { Stack } from '@/components/layout';
import { Button, Card, Checkbox, ConfirmationDialog, Input, Modal, Select } from '@/components/ui';
import { formatDateTime, useT, type MessageKey, type TranslateFn } from '@/i18n';
import { isApiError } from '@/types/api';

import {
  formatLinkCodeInput,
  ID_DOCUMENT_TYPES,
  isLinkCode,
  type AccountLinked,
  type AccountUnlinked,
  type IdDocumentType,
} from './account-link';
import { accountLinkService } from './service';

/**
 * Link or unlink a patient's Medora app account at the desk (ADR-048).
 *
 * Two proofs, as the server requires: the **code** the patient shows in the
 * app (possession of the account) and the staff member's **attestation**
 * that they checked an identity document in person (the person). The
 * document's type is recorded, never its number — there is no field for one.
 *
 * Rendered only for `patients.manageAccounts`, the capability both routes
 * require. The patient payload does not say whether the record is linked,
 * so the panel does not claim either way; it reports what the link or unlink
 * it just made answered.
 */

const DOCUMENT_KEY: Readonly<Record<IdDocumentType, MessageKey>> = {
  national_id: 'accountLink.document.nationalId',
  passport: 'accountLink.document.passport',
  residence_permit: 'accountLink.document.residencePermit',
  driving_licence: 'accountLink.document.drivingLicence',
};

function isDocumentType(value: string): value is IdDocumentType {
  return (ID_DOCUMENT_TYPES as readonly string[]).includes(value);
}

function linkFailure(t: TranslateFn, error: unknown): string {
  if (isApiError(error)) {
    switch (error.code) {
      // One answer for every code that cannot link this record (D3, #96):
      // the response never says which, so neither does the desk.
      case 'link_code_invalid':
        return t('accountLink.error.codeInvalid');
      case 'rate_limit_unavailable':
        // `Retry-After` when the server sent one (it does, #96); without it, "a few seconds".
        return error.kind === 'server' && (error.retryAfterSeconds ?? 0) > 0
          ? t('accountLink.error.limiterUnavailableFor', { seconds: error.retryAfterSeconds ?? 0 })
          : t('accountLink.error.limiterUnavailable');
    }
    if (error.kind === 'not_found') return t('accountLink.error.notFound');
    if (error.kind === 'rate_limited') {
      // `Retry-After` when the server sent one; without it, "a moment".
      return error.retryAfterSeconds > 0
        ? t('accountLink.error.rateLimitedFor', { seconds: error.retryAfterSeconds })
        : t('accountLink.error.rateLimited');
    }
    if (error.kind === 'forbidden') return t('accountLink.error.forbidden');
  }
  return t('accountLink.error.linkGeneric');
}

/**
 * Seconds the server asked the desk to wait before linking again: 429
 * `rate_limited` and 503 `rate_limit_unavailable` both send `Retry-After`.
 * `0` for any other failure, or when no usable value came with it.
 */
function retryAfterOf(error: unknown): number {
  if (!isApiError(error)) return 0;
  if (error.kind === 'rate_limited') return error.retryAfterSeconds;
  if (error.kind === 'server' && error.code === 'rate_limit_unavailable') {
    return error.retryAfterSeconds ?? 0;
  }
  return 0;
}

function unlinkFailure(t: TranslateFn, error: unknown): string {
  if (isApiError(error)) {
    if (error.code === 'patient_account_not_linked') return t('accountLink.error.notLinked');
    if (error.code === 'rate_limit_unavailable') return t('accountLink.error.limiterUnavailable');
    if (error.kind === 'not_found') return t('accountLink.error.notFound');
    if (error.kind === 'forbidden') return t('accountLink.error.forbidden');
  }
  return t('accountLink.error.unlinkGeneric');
}

type Outcome =
  | { readonly kind: 'linked'; readonly result: AccountLinked }
  | { readonly kind: 'unlinked'; readonly result: AccountUnlinked };

export function AccountLinkPanel({
  patientId,
  subject,
}: {
  readonly patientId: string;
  /**
   * The record being linked, as the desk identified it (masked). Shown in the
   * link and unlink dialogs so the final confirmation names the record and a
   * desk cannot act on the wrong patient by mistake (#125).
   */
  readonly subject?: ReactNode;
}) {
  const t = useT();
  const can = useCan();
  const { toast } = useToast();

  const [linking, setLinking] = useState(false);
  const [unlinking, setUnlinking] = useState(false);
  const [code, setCode] = useState('');
  const [codeTouched, setCodeTouched] = useState(false);
  const [documentType, setDocumentType] = useState<IdDocumentType | null>(null);
  const [attested, setAttested] = useState(false);
  const [linkError, setLinkError] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  /** While set, the server has asked for a wait (`Retry-After`): Link stays disabled. */
  const [retryAt, setRetryAt] = useState<number | null>(null);

  useEffect(() => {
    if (retryAt === null) return undefined;
    const timer = window.setTimeout(() => setRetryAt(null), Math.max(0, retryAt - Date.now()));
    return () => window.clearTimeout(timer);
  }, [retryAt]);

  const link = useMutation({
    mutationFn: (input: { code: string; documentType: IdDocumentType }) =>
      accountLinkService.link(patientId, input),
  });
  const unlink = useMutation({ mutationFn: () => accountLinkService.unlink(patientId) });

  if (!can('patients.manageAccounts')) return null;

  const codeValid = isLinkCode(code);
  const canSubmit =
    codeValid && documentType !== null && attested && !link.isPending && retryAt === null;

  const closeLink = () => {
    if (link.isPending) return;
    setLinking(false);
    setCode('');
    setCodeTouched(false);
    setDocumentType(null);
    setAttested(false);
    setLinkError(null);
  };

  const submitLink = () => {
    setCodeTouched(true);
    if (!canSubmit || documentType === null) return;
    link.mutate(
      { code, documentType },
      {
        onSuccess: (result) => {
          setOutcome({ kind: 'linked', result });
          setLinking(false);
          setCode('');
          setCodeTouched(false);
          setDocumentType(null);
          setAttested(false);
          setLinkError(null);
          toast({ variant: 'success', title: t('accountLink.toast.linked') });
        },
        onError: (error) => {
          setLinkError(linkFailure(t, error));
          const wait = retryAfterOf(error);
          if (wait > 0) setRetryAt(Date.now() + wait * 1000);
          // A refused code is spent or never was one (D3, R-17): clear it so
          // the desk asks the patient for a new one rather than resending it.
          if (isApiError(error) && error.code === 'link_code_invalid') {
            setCode('');
            setCodeTouched(false);
          }
        },
      },
    );
  };

  const confirmUnlink = () => {
    if (unlink.isPending) return;
    unlink.mutate(undefined, {
      onSuccess: (result) => {
        setOutcome({ kind: 'unlinked', result });
        setUnlinking(false);
        toast({ variant: 'success', title: t('accountLink.toast.unlinked') });
      },
      onError: (error) => {
        setUnlinking(false);
        toast({
          variant: 'error',
          title: t('accountLink.toast.unlinkFailed'),
          description: unlinkFailure(t, error),
        });
      },
    });
  };

  return (
    <Card>
      <section aria-labelledby="account-link-heading" className="flex flex-col gap-4">
        <div>
          <h2 id="account-link-heading" className="text-body font-semibold text-text-primary">
            {t('accountLink.title')}
          </h2>
          <p className="mt-1 text-body-sm text-text-secondary">{t('accountLink.description')}</p>
          <p className="mt-1 text-caption text-text-secondary">{t('accountLink.stateUnknown')}</p>
        </div>

        {outcome?.kind === 'linked' ? (
          <Alert variant="success" title={t('accountLink.linked.title')}>
            {t('accountLink.linked.body', { time: formatDateTime(outcome.result.linkedAt) })}{' '}
            {/* The reference is the server's answer, not the row the desk clicked. */}
            <span data-testid="account-link-reference">
              {t('accountLink.linked.reference')}{' '}
              <span className="font-mono" dir="ltr">
                {outcome.result.patientId}
              </span>
            </span>
          </Alert>
        ) : null}
        {outcome?.kind === 'unlinked' ? (
          <Alert variant="success" title={t('accountLink.unlinked.title')}>
            {t('accountLink.unlinked.body', {
              time: formatDateTime(outcome.result.unlinkedAt),
              count: outcome.result.sessionsRevoked,
            })}
          </Alert>
        ) : null}

        <div className="flex flex-wrap gap-2">
          {/* What this session just did is known; before that, both are offered. */}
          {outcome?.kind === 'linked' ? null : (
            <Button leadingIcon={Link2} onClick={() => setLinking(true)}>
              {t('accountLink.link')}
            </Button>
          )}
          {outcome?.kind === 'unlinked' ? null : (
            <Button variant="secondary" leadingIcon={Unlink} onClick={() => setUnlinking(true)}>
              {t('accountLink.unlink')}
            </Button>
          )}
        </div>
      </section>

      <Modal
        open={linking}
        onClose={closeLink}
        size="sm"
        title={t('accountLink.linkDialog.title')}
        description={t('accountLink.linkDialog.body')}
        dismissible={!link.isPending}
        footer={
          <>
            <Button variant="ghost" onClick={closeLink} disabled={link.isPending}>
              {t('accountLink.linkDialog.cancel')}
            </Button>
            <Button
              leadingIcon={Link2}
              disabled={!canSubmit}
              loading={link.isPending}
              onClick={submitLink}
            >
              {t('accountLink.linkDialog.confirm')}
            </Button>
          </>
        }
      >
        <Stack gap={4}>
          {subject}
          {linkError === null ? null : (
            <Alert variant="error" title={t('accountLink.linkDialog.failed')}>
              {linkError}
            </Alert>
          )}
          <Input
            label={t('accountLink.code.label')}
            helperText={t('accountLink.code.hint')}
            error={codeTouched && !codeValid ? t('accountLink.code.invalid') : undefined}
            value={code}
            onChange={(event) => {
              setCode(formatLinkCodeInput(event.target.value));
              setLinkError(null);
            }}
            onBlur={() => setCodeTouched(true)}
            placeholder={t('accountLink.code.placeholder')}
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
            inputMode="text"
            dir="ltr"
            className="font-mono tracking-widest"
            required
          />
          <Select
            label={t('accountLink.document.label')}
            placeholder={t('accountLink.document.placeholder')}
            required
            options={ID_DOCUMENT_TYPES.map((type) => ({
              value: type,
              label: t(DOCUMENT_KEY[type]),
            }))}
            value={documentType}
            onChange={(value) => {
              if (isDocumentType(value)) setDocumentType(value);
            }}
          />
          <Checkbox
            label={t('accountLink.attest.label')}
            description={t('accountLink.attest.description')}
            checked={attested}
            onChange={(event) => setAttested(event.target.checked)}
            required
          />
        </Stack>
      </Modal>

      <ConfirmationDialog
        open={unlinking}
        onClose={() => {
          if (!unlink.isPending) setUnlinking(false);
        }}
        onConfirm={confirmUnlink}
        title={t('accountLink.unlinkDialog.title')}
        description={t('accountLink.unlinkDialog.body')}
        confirmLabel={t('accountLink.unlinkDialog.confirm')}
        cancelLabel={t('accountLink.unlinkDialog.cancel')}
        tone="destructive"
        loading={unlink.isPending}
      >
        {subject}
      </ConfirmationDialog>
    </Card>
  );
}
