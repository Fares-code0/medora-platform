import { Stack } from '@/components/layout';
import { Input, Select, Textarea } from '@/components/ui';
import { useT } from '@/i18n';

import {
  findMedicationSpec,
  issueMessage,
  type DraftDosage,
  type StepValidation,
} from '../../model/authoring';
import type { Formulary } from '../../model/catalogue';
import { MEDICATION_ROUTE_KEY } from '../../model/vocabulary';

/**
 * Step 3 — Dosage & instructions. The strength, schedule and duration
 * vocabularies come from the catalogue entry rather than from free text, so
 * a dosage cannot name a schedule the medication is not offered on.
 * Quantity and instructions are proposed from the schedule and stay
 * editable — a proposal a doctor can overrule, not a value they must accept.
 */

export interface DosageStepProps {
  formulary: Formulary;
  genericName: string | null;
  strength: string | null;
  dosage: DraftDosage;
  onChange: <K extends keyof DraftDosage>(key: K, value: DraftDosage[K]) => void;
  validation: StepValidation;
  showIssues: boolean;
}

function toNumberOrNull(raw: string): number | null {
  if (raw.trim() === '') return null;
  const value = Number(raw);
  return Number.isFinite(value) ? value : null;
}

export function DosageStep({
  formulary,
  genericName,
  strength,
  dosage,
  onChange,
  validation,
  showIssues,
}: DosageStepProps) {
  const t = useT();
  const spec = genericName === null ? null : findMedicationSpec(genericName, formulary);

  const issueFor = (field: string) =>
    showIssues ? issueMessage(t, validation, field) : undefined;

  return (
    <Stack gap={4}>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Input
          label={t('pharmacy.field.dose')}
          value={strength ?? ''}
          readOnly
          helperText={t('pharmacy.dosageStep.doseHint')}
        />
        <Input
          label={t('pharmacy.field.route')}
          value={spec === null ? '' : t(MEDICATION_ROUTE_KEY[spec.route])}
          readOnly
          helperText={t('pharmacy.dosageStep.routeHint')}
        />
      </div>

      <Select
        label={t('pharmacy.field.frequency')}
        required
        value={dosage.frequency}
        placeholder={t('pharmacy.dosageStep.frequencyPlaceholder')}
        onChange={(value) => onChange('frequency', value)}
        error={issueFor('frequency')}
        options={(spec?.frequencies ?? []).map((value) => ({ value, label: value }))}
        helperText={
          spec === null
            ? t('pharmacy.dosageStep.chooseMedicationFirst')
            : t('pharmacy.dosageStep.schedulesFor', { name: spec.name })
        }
      />

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Input
          type="number"
          inputMode="numeric"
          min={1}
          max={365}
          label={t('pharmacy.dosageStep.durationDays')}
          required
          value={dosage.durationDays === null ? '' : String(dosage.durationDays)}
          onChange={(event) => onChange('durationDays', toNumberOrNull(event.target.value))}
          error={issueFor('durationDays')}
        />
        <Input
          type="number"
          inputMode="numeric"
          min={1}
          max={1000}
          label={t('pharmacy.field.quantity')}
          required
          value={dosage.quantity === null ? '' : String(dosage.quantity)}
          onChange={(event) => onChange('quantity', toNumberOrNull(event.target.value))}
          error={issueFor('quantity')}
          helperText={t('pharmacy.dosageStep.quantityHint')}
        />
        <Input
          type="number"
          inputMode="numeric"
          min={0}
          max={11}
          label={t('pharmacy.field.refills')}
          value={String(dosage.refillsAllowed)}
          onChange={(event) => onChange('refillsAllowed', toNumberOrNull(event.target.value) ?? 0)}
          error={issueFor('refillsAllowed')}
          disabled={spec?.isControlled === true}
          helperText={
            spec?.isControlled === true
              ? t('pharmacy.dosageStep.noRefills')
              : t('pharmacy.dosageStep.refillsRange')
          }
        />
      </div>

      <Textarea
        label={t('pharmacy.dosageStep.instructions')}
        required
        rows={3}
        value={dosage.instructions}
        onChange={(event) => onChange('instructions', event.target.value)}
        error={issueFor('instructions')}
        placeholder={t('pharmacy.dosageStep.instructionsPlaceholder')}
        helperText={t('pharmacy.dosageStep.instructionsHint')}
      />
    </Stack>
  );
}
