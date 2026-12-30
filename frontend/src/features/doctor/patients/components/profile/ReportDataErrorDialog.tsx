import { useState } from 'react';

import { writeRefusal } from '@/api/write-refusal';
import { useToast } from '@/app/providers';
import { Button, Modal, Select, Textarea } from '@/components/ui';
import {
  DATA_ERROR_FIELDS,
  useFileDataErrorReportMutation,
  type DataErrorField,
} from '@/features/shared-domain/data-error-reports';
import type { Patient } from '@/features/shared-domain/patient-identity';
import { useT } from '@/i18n';

import { DATA_ERROR_FIELD_LABEL_KEY } from '../../model/data-error-labels';

/**
 * "Flag data error → routed to admin" — UX §2.3, D-07.
 *
 * **What this replaces.** The profile's More menu had "Report an issue with
 * this record", and it opened a `mailto:records@medora.health` with the
 * patient's name and MRN in the subject line. Three things wrong with that:
 * nothing was recorded in the app, so no one could tell whether a report had
 * ever been made; nothing reached an administrator, because a mailbox is not
 * a queue and that address is a fixture; and it pushed a patient's name and
 * MRN into whatever mail client the machine happens to have configured,
 * which is PHI leaving the application by the front door.
 *
 * **Where it goes now.** `shared-domain/data-error-reports`, which the admin
 * patients area folds into each account's support flags as a
 * `data-correction` — a `SupportFlagKind` that has always existed with
 * nothing producing it. That puts the report in `openWorkCount`, and through
 * it into the ADM-01 action queue's "Accounts with open issues" row and its
 * `/admin/patients?flag=open` destination. No new admin screen: the queue
 * D-07 was waiting for has been there since Phase C.
 *
 * **The description is required.** "The record is wrong" with no detail is a
 * ticket that gets closed unread, which is the same nothing as the mailto.
 * The store refuses an empty one too, so the rule is not only in this form.
 */
export function ReportDataErrorDialog({
  patient,
  reportedBy,
  open,
  onClose,
}: {
  patient: Patient;
  reportedBy: string;
  open: boolean;
  onClose: () => void;
}) {
  const t = useT();
  const { toast } = useToast();
  const [field, setField] = useState<DataErrorField>('name');
  const [description, setDescription] = useState('');
  const [touched, setTouched] = useState(false);
  const mutation = useFileDataErrorReportMutation();

  const trimmed = description.trim();
  const invalid = trimmed.length === 0;

  const close = () => {
    setField('name');
    setDescription('');
    setTouched(false);
    onClose();
  };

  const submit = () => {
    setTouched(true);
    if (invalid) return;

    mutation.mutate(
      {
        patientId: patient.id,
        patientName: patient.name,
        patientMrn: patient.mrn,
        field,
        description: trimmed,
        reportedBy,
      },
      {
        onSuccess: (report) => {
          // Names the reference and where it went. A bare "Reported" would
          // be the success toast D-16 was filed for — true only if the
          // write landed, and unfalsifiable to the doctor either way.
          toast({
            variant: 'success',
            title: t('patients.reportError.done', { id: report.id }),
            description: t('patients.reportError.doneBody'),
          });
          close();
        },
        onError: (error) => {
          toast({
            variant: 'error',
            title: t('patients.reportError.failed'),
            description: writeRefusal(error) ?? t('patients.reportError.failedBody'),
          });
        },
      },
    );
  };

  return (
    <Modal
      open={open}
      onClose={close}
      title={t('patients.header.flagError')}
      description={t('patients.reportError.description', {
        name: patient.name,
        mrn: patient.mrn,
      })}
      footer={
        <>
          <Button variant="secondary" onClick={close} disabled={mutation.isPending}>
            {t('ui.cancel')}
          </Button>
          <Button onClick={submit} loading={mutation.isPending}>
            {t('patients.reportError.submit')}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <Select
          label={t('patients.reportError.field')}
          value={field}
          onChange={(value) => setField(value as DataErrorField)}
          options={DATA_ERROR_FIELDS.map((id) => ({
            value: id,
            label: t(DATA_ERROR_FIELD_LABEL_KEY[id]),
          }))}
        />
        <Textarea
          label={t('patients.reportError.correction')}
          required
          rows={4}
          value={description}
          onChange={(event) => setDescription(event.target.value)}
          onBlur={() => setTouched(true)}
          placeholder={t('patients.reportError.placeholder')}
          error={touched && invalid ? t('patients.reportError.issue') : undefined}
          helperText={t('patients.reportError.verbatim')}
        />
      </div>
    </Modal>
  );
}
