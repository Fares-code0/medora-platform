import { useEffect, useState } from 'react';

import { ShieldAlert } from 'lucide-react';

import { Alert } from '@/components/feedback';
import { Button, Modal, Radio, RadioGroup, Textarea } from '@/components/ui';
import { useT } from '@/i18n';

import type { PhiJustificationCategory } from '../administration.types';

import { PHI_ELEVATION_MINUTES, PHI_JUSTIFICATION_CATEGORIES, validateReason } from './phi-access';

/**
 * The per-access justification prompt (UX §1.5.1 · §3.6).
 *
 * A closed category plus a written reason, in that order: the category is
 * what makes the log reviewable in aggregate, the sentence is what makes a
 * single entry defensible. The consequence line is not decoration — the
 * administrator should know their name is going on this before they choose,
 * not after.
 */
export function JustificationDialog({
  open,
  subjectLabel,
  submitting,
  error,
  onClose,
  onConfirm,
}: {
  open: boolean;
  subjectLabel: string;
  submitting: boolean;
  error: string | null;
  onClose: () => void;
  onConfirm: (category: PhiJustificationCategory, reason: string) => void;
}) {
  const t = useT();
  const [category, setCategory] = useState<PhiJustificationCategory>('clinical-review');
  const [reason, setReason] = useState('');
  const [reasonError, setReasonError] = useState<string | undefined>(undefined);

  // A fresh prompt every time: a reason typed for one record must never be
  // carried over to the next one.
  useEffect(() => {
    if (open) {
      setCategory('clinical-review');
      setReason('');
      setReasonError(undefined);
    }
  }, [open]);

  const submit = () => {
    const check = validateReason(reason);
    if (!check.ok) {
      setReasonError(check.message);
      return;
    }
    setReasonError(undefined);
    onConfirm(category, reason);
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      role="alertdialog"
      dismissible={false}
      title={t('adminx.phi.dialog.title')}
      description={t('adminx.phi.dialog.body', { subject: subjectLabel })}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={submitting}>
            {t('adminx.phi.dialog.keep')}
          </Button>
          <Button onClick={submit} loading={submitting} leadingIcon={ShieldAlert}>
            {t('adminx.phi.dialog.confirm')}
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
        {error ? (
          <Alert variant="error" title={t('adminx.phi.dialog.nothingRevealed')}>
            {error}
          </Alert>
        ) : null}

        <RadioGroup
          name="phi-justification-category"
          label={t('adminx.phi.dialog.category')}
          value={category}
          onChange={(next) => setCategory(next as PhiJustificationCategory)}
        >
          {PHI_JUSTIFICATION_CATEGORIES.map((entry) => (
            <Radio
              key={entry.id}
              value={entry.id}
              label={t(entry.labelKey)}
              description={t(entry.descriptionKey)}
            />
          ))}
        </RadioGroup>

        <Textarea
          label={t('adminx.phi.dialog.what')}
          placeholder={t('adminx.phi.dialog.placeholder')}
          rows={3}
          value={reason}
          onChange={(event) => setReason(event.target.value)}
          error={reasonError}
        />

        <p className="text-caption text-text-secondary">
          {t('adminx.phi.dialog.window', { minutes: PHI_ELEVATION_MINUTES })}
        </p>
      </form>
    </Modal>
  );
}
