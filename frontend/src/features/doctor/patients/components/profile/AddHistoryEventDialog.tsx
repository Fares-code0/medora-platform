import { useState } from 'react';

import { failureTitle, writeRefusal } from '@/api/write-refusal';
import { useToast } from '@/app/providers';
import { Alert } from '@/components/feedback';
import { Stack } from '@/components/layout';
import { Button, Input, Modal, Select, Textarea } from '@/components/ui';
import { type TranslateFn, useT } from '@/i18n';

import { useAddHistoryEventMutation } from '../../api/usePatientProfileQuery';
import {
  HISTORY_DETAIL_MAX,
  HISTORY_FACILITY_MAX,
  HISTORY_TITLE_MAX,
  latestHistoryDay,
} from '../../model/profile-service';
import { HISTORY_KIND_META, type HistoryEventKind } from '../../model/profile-types';

/**
 * Add an event to the medical-history timeline (API §4.6).
 *
 * The kind has no default: "diagnosis" pre-selected would file a surgery as
 * a diagnosis whenever someone forgot to change it. The date cannot be in the
 * future — the server refuses it, and the picker's maximum is the latest day
 * the server will accept (`latestHistoryDay`). Pessimistic: the event is
 * announced once the timeline has refetched with it.
 *
 * Removing an event is not offered: deleting clinical history is an owner
 * decision (DEC-003).
 */
export interface AddHistoryEventDialogProps {
  open: boolean;
  patientId: string;
  patientName: string;
  onClose: () => void;
}

const KINDS = Object.keys(HISTORY_KIND_META) as HistoryEventKind[];

interface Draft {
  readonly kind: HistoryEventKind | null;
  readonly title: string;
  readonly occurredOn: string;
  readonly facility: string;
  readonly detail: string;
}

const EMPTY: Draft = { kind: null, title: '', occurredOn: '', facility: '', detail: '' };

function failureOf(t: TranslateFn, error: unknown): string {
  if (typeof error === 'object' && error !== null && 'detail' in error) {
    const { detail } = error as { readonly detail?: unknown };
    if (typeof detail === 'string' && detail !== '') return detail;
  }
  return writeRefusal(error) ?? t('patients.error.nothingSaved');
}

export function AddHistoryEventDialog({
  open,
  patientId,
  patientName,
  onClose,
}: AddHistoryEventDialogProps) {
  const t = useT();
  const { toast } = useToast();
  const add = useAddHistoryEventMutation(patientId);
  const [draft, setDraft] = useState<Draft>(EMPTY);
  const [showIssues, setShowIssues] = useState(false);
  const latest = latestHistoryDay();

  const title = draft.title.trim();
  const issues = {
    kind: draft.kind === null ? t('patients.historyDialog.issue.kind') : undefined,
    title: title === '' ? t('patients.historyDialog.issue.title') : undefined,
    occurredOn:
      draft.occurredOn === ''
        ? t('patients.historyDialog.issue.date')
        : draft.occurredOn > latest
          ? t('patients.historyDialog.issue.future')
          : undefined,
  };
  const valid = Object.values(issues).every((issue) => issue === undefined);

  const close = () => {
    setDraft(EMPTY);
    setShowIssues(false);
    add.reset();
    onClose();
  };

  const submit = () => {
    setShowIssues(true);
    if (!valid || draft.kind === null) return;
    add.mutate(
      {
        kind: draft.kind,
        title,
        occurredOn: draft.occurredOn,
        detail: draft.detail,
        facility: draft.facility,
      },
      {
        onSuccess: (event) => {
          close();
          toast({
            variant: 'success',
            title: t('patients.historyDialog.added', { title: event.title }),
            description: t('patients.historyDialog.addedBody', {
              kind: t(HISTORY_KIND_META[event.kind].labelKey),
              name: patientName,
            }),
          });
        },
      },
    );
  };

  const issue = (field: keyof typeof issues) => (showIssues ? issues[field] : undefined);

  return (
    <Modal
      open={open}
      onClose={close}
      size="md"
      title={t('patients.historyDialog.title')}
      description={t('patients.forPatient', { name: patientName })}
      dismissible={!add.isPending}
      footer={
        <>
          <Button variant="ghost" onClick={close} disabled={add.isPending}>
            {t('ui.cancel')}
          </Button>
          <Button onClick={submit} loading={add.isPending}>
            {t('patients.history.add')}
          </Button>
        </>
      }
    >
      <form
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <Stack gap={4}>
          <div className="grid grid-cols-[minmax(0,1fr)] gap-3 sm:grid-cols-[repeat(2,minmax(0,1fr))]">
            <Select
              label={t('patients.historyDialog.kind')}
              required
              value={draft.kind}
              placeholder={t('patients.choose')}
              onChange={(value) => setDraft({ ...draft, kind: value as HistoryEventKind })}
              options={KINDS.map((kind) => ({
                value: kind,
                label: t(HISTORY_KIND_META[kind].labelKey),
              }))}
              error={issue('kind')}
            />
            <Input
              type="date"
              label={t('patients.historyDialog.date')}
              required
              max={latest}
              value={draft.occurredOn}
              onChange={(event) => setDraft({ ...draft, occurredOn: event.target.value })}
              error={issue('occurredOn')}
            />
          </div>
          <Input
            label={t('patients.historyDialog.event')}
            required
            maxLength={HISTORY_TITLE_MAX}
            value={draft.title}
            onChange={(event) => setDraft({ ...draft, title: event.target.value })}
            error={issue('title')}
            placeholder={t('patients.historyDialog.eventPlaceholder')}
          />
          <Input
            label={t('patients.historyDialog.facility')}
            maxLength={HISTORY_FACILITY_MAX}
            value={draft.facility}
            onChange={(event) => setDraft({ ...draft, facility: event.target.value })}
          />
          <Textarea
            label={t('patients.historyDialog.detail')}
            rows={3}
            maxLength={HISTORY_DETAIL_MAX}
            value={draft.detail}
            onChange={(event) => setDraft({ ...draft, detail: event.target.value })}
          />
          {add.isError ? (
            <Alert
              variant="error"
              title={failureTitle(add.error, t('patients.historyDialog.failed'))}
            >
              {failureOf(t, add.error)}
            </Alert>
          ) : null}
        </Stack>
      </form>
    </Modal>
  );
}
