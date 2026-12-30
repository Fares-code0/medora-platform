import { Stack } from '@/components/layout';
import { Input, Select, Textarea } from '@/components/ui';
import { useT } from '@/i18n';

import type { DraftVisit, NarrativeField } from '../../model/authoring';
import { visitTypeLabel } from '../../model/localize';
import { RECORD_DEPARTMENTS, RECORD_VISIT_TYPES } from '../../model/types';

/**
 * Step 2 — Encounter. Date, type, department, the chief complaint in the
 * patient's own terms, and the history and examination findings — the three
 * narrative fields every record carries (API §6.3 requires them all, and a
 * record without an examination is one a reader cannot tell was examined).
 *
 * The date is capped at today: a record documents an encounter that happened,
 * and a future-dated one is either a typo or an appointment, which is a
 * different object in a different module.
 */
export interface RecordVisitStepProps {
  visit: DraftVisit;
  narrative: Readonly<Record<NarrativeField, string>>;
  onVisitChange: (field: 'visitDate' | 'visitType' | 'department', value: string | null) => void;
  onNarrativeChange: (field: NarrativeField, value: string) => void;
  showIssues: boolean;
}

function todayKey(): string {
  return new Date().toISOString().slice(0, 10);
}

export function RecordVisitStep({
  visit,
  narrative,
  onVisitChange,
  onNarrativeChange,
  showIssues,
}: RecordVisitStepProps) {
  const t = useT();
  const missing = (field: NarrativeField) => showIssues && narrative[field].trim() === '';
  return (
    <Stack gap={5}>
      <Input
        type="date"
        label={t('records.new.visit.date')}
        required
        max={todayKey()}
        value={visit.visitDate ?? ''}
        onChange={(event) =>
          onVisitChange('visitDate', event.target.value === '' ? null : event.target.value)
        }
        helperText={t('records.new.visit.dateHelp')}
        error={showIssues && visit.visitDate === null ? t('records.new.visit.dateRequired') : undefined}
      />

      <Select
        label={t('appointments.column.visitType')}
        required
        placeholder={t('records.new.visit.typePlaceholder')}
        options={RECORD_VISIT_TYPES.map((type) => ({
          value: type,
          label: visitTypeLabel(t, type),
        }))}
        value={visit.visitType}
        onChange={(value) => onVisitChange('visitType', value)}
        error={showIssues && visit.visitType === null ? t('records.new.visit.typeRequired') : undefined}
      />

      <Select
        label={t('appointments.column.department')}
        required
        placeholder={t('records.new.visit.departmentPlaceholder')}
        options={RECORD_DEPARTMENTS.map((department) => ({
          value: department,
          label: department,
        }))}
        value={visit.department}
        onChange={(value) => onVisitChange('department', value)}
        error={showIssues && visit.department === null ? t('records.new.visit.departmentRequired') : undefined}
      />

      <Textarea
        label={t('records.field.chiefComplaint')}
        required
        rows={2}
        value={narrative.chiefComplaint}
        onChange={(event) => onNarrativeChange('chiefComplaint', event.target.value)}
        placeholder={t('records.new.visit.complaintPlaceholder')}
        helperText={t('records.new.visit.complaintHelp')}
        error={missing('chiefComplaint') ? t('records.new.visit.complaintRequired') : undefined}
      />

      <Textarea
        label={t('records.field.history')}
        required
        rows={3}
        maxLength={20_000}
        value={narrative.historyOfPresentIllness}
        onChange={(event) => onNarrativeChange('historyOfPresentIllness', event.target.value)}
        placeholder={t('records.new.visit.historyPlaceholder')}
        error={
          missing('historyOfPresentIllness') ? t('records.new.visit.historyRequired') : undefined
        }
      />

      <Textarea
        label={t('records.field.examination')}
        required
        rows={3}
        maxLength={20_000}
        value={narrative.physicalExamination}
        onChange={(event) => onNarrativeChange('physicalExamination', event.target.value)}
        placeholder={t('records.new.visit.examinationPlaceholder')}
        error={missing('physicalExamination') ? t('records.new.visit.examinationRequired') : undefined}
      />
    </Stack>
  );
}
