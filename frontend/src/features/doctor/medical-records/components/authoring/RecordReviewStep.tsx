import type { ReactNode } from 'react';

import { Alert } from '@/components/feedback';
import { Stack } from '@/components/layout';
import { Fact, FactGrid, StatusBadge } from '@/components/patterns';
import { Card } from '@/components/ui';
import { useT, useTx } from '@/i18n';
import { cn } from '@/utils/cn';
import { formatDate } from '@/utils/dates';

import { bmiFor, type CompleteRecordDraft } from '../../model/authoring';
import { inline, visitTypeLabel } from '../../model/localize';
import { RECORD_ALLERGY_SEVERITY_META } from '../../model/types';

/**
 * Step 4 — Review. The whole record as it will be stored, and one honest
 * statement about what happens next.
 *
 * The note is shown **as unsigned**, because that is what creating produces:
 * signing is a separate act on the record itself. Saying "Create record"
 * rather than "Sign & file" is the difference between a button that describes
 * what it does and one that overstates it.
 */
export interface RecordReviewStepProps {
  draft: CompleteRecordDraft;
  /** The patient's recorded allergies, from the roster rather than the form. */
  allergies: readonly { readonly allergen: string; readonly severe: boolean }[];
  /** True when the patient's chart was not found, so an empty list is not "none recorded". */
  allergiesUnknown?: boolean;
  /** Whether vitals entered here are stored with the record (`RecordService.capabilities`). */
  attachesVitals: boolean;
  /** Whether creating sends the record to the records service, or keeps it in this tab. */
  persistsRecords: boolean;
}

/** A field caption on the review cards. */
function ReviewLabel({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <p
      className={cn(
        'text-caption font-semibold uppercase tracking-wider text-text-tertiary',
        className,
      )}
    >
      {children}
    </p>
  );
}

export function RecordReviewStep({
  draft,
  allergies,
  allergiesUnknown = false,
  attachesVitals,
  persistsRecords,
}: RecordReviewStepProps) {
  const t = useT();
  const tx = useTx();
  const bmi = bmiFor(draft.vitals);
  const primary = draft.diagnoses.find((diagnosis) => diagnosis.isPrimary) ?? draft.diagnoses[0];
  const hasVitals =
    draft.vitals.bloodPressure.trim() !== '' ||
    Object.values(draft.vitals).some((value) => typeof value === 'number' && value !== null);

  return (
    <Stack gap={5}>
      {allergiesUnknown && allergies.length === 0 ? (
        <Alert variant="warning" title={t('records.review.allergiesUnknown.title')}>
          {t('records.review.allergiesUnknown.body')}
        </Alert>
      ) : null}

      {allergies.length > 0 ? (
        <Alert
          variant={allergies.some((entry) => entry.severe) ? 'error' : 'warning'}
          critical={allergies.some((entry) => entry.severe)}
          title={t('records.review.allergies.title')}
        >
          <div className="flex flex-wrap items-center gap-2">
            {allergies.map((entry) => (
              <StatusBadge
                key={entry.allergen}
                status={
                  RECORD_ALLERGY_SEVERITY_META[entry.severe ? 'severe' : 'moderate'].kind
                }
                label={entry.allergen}
              />
            ))}
          </div>
          <p className="mt-2">{t('records.review.allergies.source')}</p>
        </Alert>
      ) : null}

      <Card title={t('records.new.step.visit')} headingAs="h3">
        <FactGrid>
          <Fact label={t('appointments.column.patient')}>
            {t('records.review.patient', {
              name: inline(draft.patient.name),
              mrn: inline(draft.patient.mrn),
            })}
          </Fact>
          <Fact label={t('records.review.date')}>{formatDate(draft.visit.visitDate)}</Fact>
          <Fact label={t('records.review.type')}>{visitTypeLabel(t, draft.visit.visitType)}</Fact>
          <Fact label={t('appointments.column.department')}>{draft.visit.department}</Fact>
        </FactGrid>
        <ReviewLabel className="mt-3">{t('records.field.chiefComplaint')}</ReviewLabel>
        <p className="mt-1 text-body-sm text-text-primary">{draft.chiefComplaint}</p>
        <ReviewLabel className="mt-3">{t('records.field.history')}</ReviewLabel>
        <p className="mt-1 whitespace-pre-wrap text-body-sm text-text-primary">
          {draft.historyOfPresentIllness}
        </p>
        <ReviewLabel className="mt-3">{t('records.field.examination')}</ReviewLabel>
        <p className="mt-1 whitespace-pre-wrap text-body-sm text-text-primary">
          {draft.physicalExamination}
        </p>
      </Card>

      <Card title={t('records.new.step.clinical')} headingAs="h3">
        <ReviewLabel>{t('records.field.diagnoses')}</ReviewLabel>
        <ul className="mt-1 flex flex-col gap-1">
          {draft.diagnoses.map((diagnosis) => (
            <li key={diagnosis.code} className="text-body-sm text-text-primary">
              <span className="font-mono">{diagnosis.code}</span> — {diagnosis.label}
              {diagnosis.code === primary?.code ? (
                <span className="ms-2 text-caption text-text-tertiary">
                  {t('records.review.primary')}
                </span>
              ) : null}
            </li>
          ))}
        </ul>

        {attachesVitals ? (
          <>
            <ReviewLabel className="mt-4">{t('records.field.vitals')}</ReviewLabel>
            {hasVitals ? (
              <FactGrid className="mt-1">
                {draft.vitals.bloodPressure.trim() !== '' ? (
                  <Fact label={t('records.vitals.bloodPressure')}>
                    <span dir="ltr">{draft.vitals.bloodPressure}</span>
                  </Fact>
                ) : null}
                {draft.vitals.heartRateBpm !== null ? (
                  <Fact label={t('records.vitals.heartRate')}>
                    <span dir="ltr">
                      {draft.vitals.heartRateBpm} bpm
                    </span>
                  </Fact>
                ) : null}
                {draft.vitals.temperatureC !== null ? (
                  <Fact label={t('records.vitals.temperature')}>
                    <span dir="ltr">
                      {draft.vitals.temperatureC} °C
                    </span>
                  </Fact>
                ) : null}
                {draft.vitals.respiratoryRate !== null ? (
                  <Fact label={t('records.vitals.respiratoryRate')}>
                    <span dir="ltr">
                      {draft.vitals.respiratoryRate} /min
                    </span>
                  </Fact>
                ) : null}
                {draft.vitals.oxygenSaturation !== null ? (
                  <Fact label={t('records.vitals.oxygenSaturation')}>
                    <span dir="ltr">
                      {draft.vitals.oxygenSaturation} %
                    </span>
                  </Fact>
                ) : null}
                {draft.vitals.weightKg !== null ? (
                  <Fact label={t('records.vitals.weight')}>
                    <span dir="ltr">
                      {draft.vitals.weightKg} kg
                    </span>
                  </Fact>
                ) : null}
                {draft.vitals.heightCm !== null ? (
                  <Fact label={t('records.vitals.height')}>
                    <span dir="ltr">
                      {draft.vitals.heightCm} cm
                    </span>
                  </Fact>
                ) : null}
                {bmi !== null ? <Fact label={t('records.vitals.bmiCalculated')}>{bmi}</Fact> : null}
              </FactGrid>
            ) : (
              <p className="mt-1 text-body-sm text-text-secondary">
                {t('records.review.noVitals')}
              </p>
            )}
          </>
        ) : null}
      </Card>

      <Card title={t('records.new.note.heading')} headingAs="h3" subtitle={draft.note.title}>
        <div className="flex flex-wrap items-center gap-2">
          <StatusBadge status="awaiting" label={t('records.review.unsigned')} />
        </div>
        <p className="mt-3 whitespace-pre-wrap text-body-sm text-text-primary">{draft.note.body}</p>
      </Card>

      <Alert variant="info" title={t('records.review.next.title')}>
        {tx('records.review.next.body', {
          draft: <strong>{t('records.review.next.draft')}</strong>,
          unsigned: <strong>{t('records.review.next.unsigned')}</strong>,
        })}{' '}
        {t(persistsRecords ? 'records.review.next.persisted' : 'records.review.next.session')}
      </Alert>
    </Stack>
  );
}
