import { useState } from 'react';

import { failureTitle, writeFailure } from '@/api/write-refusal';
import { useToast } from '@/app/providers';
import { Alert } from '@/components/feedback';
import { Stack } from '@/components/layout';
import { Button, Input, Modal, Radio, RadioGroup, Textarea } from '@/components/ui';
import { type TranslateFn, useT } from '@/i18n';
import { isApiError } from '@/types/api';

import { useAddAllergyMutation } from '../../api/usePatientProfileQuery';
import { ALLERGEN_MAX, ALLERGY_NOTES_MAX, ALLERGY_REACTION_MAX } from '../../model/profile-service';
import {
  ALLERGY_SEVERITY_META,
  type AllergyRecord,
  type AllergySeverity,
} from '../../model/profile-types';

/**
 * Record an allergy (API §4.6). What is recorded here is what the
 * prescription safety screen screens against — the server's list in a live
 * build, the directory store in the mock — which is why:
 *
 * - **Severity has no default.** Pre-selecting "mild" would put a clinical
 *   judgement on the chart that nobody made.
 * - **The write is pessimistic.** The dialog closes and the row appears only
 *   once the server holds it.
 * - **An allergen already on record is refused**, not merged: the server
 *   answers 409 so the chart can never say "severe" and "mild" about one
 *   substance, and the dialog says that in place of a generic failure.
 *
 * There is no edit or remove — correcting an allergy is its own clinical act.
 */
export interface RecordAllergyDialogProps {
  open: boolean;
  patientId: string;
  patientName: string;
  /** Already on the chart — checked here so the common duplicate never round-trips. */
  existing: readonly AllergyRecord[];
  onClose: () => void;
}

const SEVERITIES: readonly AllergySeverity[] = ['mild', 'moderate', 'severe'];

interface Draft {
  readonly allergen: string;
  readonly severity: AllergySeverity | null;
  readonly reaction: string;
  readonly notes: string;
}

const EMPTY: Draft = { allergen: '', severity: null, reaction: '', notes: '' };

function failureOf(t: TranslateFn, error: unknown): string {
  if (isApiError(error) && error.kind === 'conflict') {
    return error.detail ?? t('patients.allergyDialog.conflict');
  }
  return writeFailure(error, t('patients.error.nothingSaved'));
}

export function RecordAllergyDialog({
  open,
  patientId,
  patientName,
  existing,
  onClose,
}: RecordAllergyDialogProps) {
  const t = useT();
  const { toast } = useToast();
  const add = useAddAllergyMutation(patientId);
  const [draft, setDraft] = useState<Draft>(EMPTY);
  const [showIssues, setShowIssues] = useState(false);

  const allergen = draft.allergen.trim();
  const duplicate = existing.some(
    (allergy) => allergy.allergen.trim().toLowerCase() === allergen.toLowerCase(),
  );
  const issues = {
    allergen:
      allergen === ''
        ? t('patients.allergyDialog.issue.allergen')
        : duplicate
          ? t('patients.allergyDialog.issue.duplicate', { allergen })
          : undefined,
    severity: draft.severity === null ? t('patients.allergyDialog.issue.severity') : undefined,
    reaction: draft.reaction.trim() === '' ? t('patients.allergyDialog.issue.reaction') : undefined,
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
    if (!valid || draft.severity === null) return;
    add.mutate(
      {
        allergen,
        severity: draft.severity,
        reaction: draft.reaction.trim(),
        notes: draft.notes.trim(),
      },
      {
        onSuccess: (record) => {
          close();
          toast({
            variant: 'success',
            title: t('patients.allergyDialog.recorded', { allergen: record.allergen }),
            description: t('patients.allergyDialog.recordedBody'),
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
      title={t('patients.allergyDialog.title')}
      description={t('patients.allergyDialog.description', { name: patientName })}
      dismissible={!add.isPending}
      footer={
        <>
          <Button variant="ghost" onClick={close} disabled={add.isPending}>
            {t('ui.cancel')}
          </Button>
          <Button onClick={submit} loading={add.isPending}>
            {t('patients.allergies.record')}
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
          <Input
            label={t('patients.allergyDialog.allergen')}
            required
            maxLength={ALLERGEN_MAX}
            value={draft.allergen}
            onChange={(event) => setDraft({ ...draft, allergen: event.target.value })}
            error={issue('allergen')}
            placeholder={t('patients.allergyDialog.allergenPlaceholder')}
          />
          <RadioGroup
            label={t('patients.allergies.severity')}
            name="allergy-severity"
            required
            orientation="horizontal"
            value={draft.severity}
            onChange={(value) => setDraft({ ...draft, severity: value as AllergySeverity })}
            error={issue('severity')}
          >
            {SEVERITIES.map((severity) => (
              <Radio
                key={severity}
                value={severity}
                label={t(ALLERGY_SEVERITY_META[severity].labelKey)}
              />
            ))}
          </RadioGroup>
          <Input
            label={t('patients.allergies.reaction')}
            required
            maxLength={ALLERGY_REACTION_MAX}
            value={draft.reaction}
            onChange={(event) => setDraft({ ...draft, reaction: event.target.value })}
            error={issue('reaction')}
            placeholder={t('patients.allergyDialog.reactionPlaceholder')}
          />
          <Textarea
            label={t('patients.allergyDialog.notes')}
            rows={2}
            maxLength={ALLERGY_NOTES_MAX}
            value={draft.notes}
            onChange={(event) => setDraft({ ...draft, notes: event.target.value })}
          />
          {add.isError ? (
            <Alert
              variant="error"
              title={failureTitle(add.error, t('patients.allergyDialog.failed'))}
            >
              {failureOf(t, add.error)}
            </Alert>
          ) : null}
        </Stack>
      </form>
    </Modal>
  );
}
