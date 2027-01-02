import { useMemo, useState, type ReactNode } from 'react';

import { BookOpen } from 'lucide-react';

import { Alert } from '@/components/feedback';
import { Stack } from '@/components/layout';
import { SearchBar, StatusBadge } from '@/components/patterns';
import { Button, Radio, RadioGroup, Select } from '@/components/ui';
import { useT } from '@/i18n';

import {
  MEDICATION_SEARCH_MIN_LENGTH,
  useMedicationSearchQuery,
} from '../../api/usePrescriptionsQuery';
import { findMedicationSpec, issueMessage, type StepValidation } from '../../model/authoring';
import type { Formulary } from '../../model/catalogue';
import { SAFETY_EVIDENCE_META, type SafetyEvidenceSource } from '../../model/safety-check';
import {
  MEDICATION_CATEGORY_KEY,
  MEDICATION_FORM_KEY,
  MEDICATION_ROUTE_KEY,
} from '../../model/vocabulary';

import { MonographDrawer } from './MonographDrawer';

/**
 * Step 2 — Medication.
 *
 * A picker over the formulary, with D-18's typeahead: typing two or more
 * characters asks the server (`GET /medications?q=`, through the port) for
 * the entries whose brand or generic name contains them, and the list
 * narrows to those. A selected medication stays on screen while a search
 * that does not match it is shown, so a choice is never hidden by a filter.
 *
 * What the typeahead is *not* is a drug reference: it searches whatever
 * formulary the server holds, which in the demo is five medications, and a
 * licensed drug reference dataset still does not exist (§9 row 6). The scope
 * on offer is therefore stated from the data — the count and the provenance
 * line come from the catalogue and the evidence metadata, not from a
 * hand-written badge that could outlive the list it describes.
 *
 * Live (FE-10.6), the list is the clinic formulary the server returns
 * (`GET /medications`) and the demo notice is not shown — it would describe
 * a dataset this screen is no longer reading. Live builds also offer the
 * selected medication's monograph (API §7.2), the half of D-18 the server
 * now serves; the demo formulary has none, so the control is absent there.
 */

export interface MedicationStepProps {
  /** The formulary to choose from — the service's, already loaded. */
  formulary: Formulary;
  /** Where it and its safety screen come from (`capabilities.safetySource`). */
  source: SafetyEvidenceSource;
  /** Whether the formulary carries monographs (`capabilities.monographs`). */
  monographs: boolean;
  genericName: string | null;
  strength: string | null;
  /** Shown directly above the strength, e.g. what a renewed prescription says. */
  strengthNotice?: ReactNode;
  onSelectMedication: (genericName: string) => void;
  onSelectStrength: (strength: string) => void;
  validation: StepValidation;
  showIssues: boolean;
}

export function MedicationStep({
  formulary,
  source,
  monographs,
  genericName,
  strength,
  strengthNotice = null,
  onSelectMedication,
  onSelectStrength,
  validation,
  showIssues,
}: MedicationStepProps) {
  const t = useT();
  const spec = genericName === null ? null : findMedicationSpec(genericName, formulary);
  const evidence = SAFETY_EVIDENCE_META[source];
  const [monographOpen, setMonographOpen] = useState(false);

  const [query, setQuery] = useState('');
  const [term, setTerm] = useState('');
  const search = useMedicationSearchQuery(term);
  const searching = term.trim().length >= MEDICATION_SEARCH_MIN_LENGTH;
  const tooShort = query.trim().length > 0 && query.trim().length < MEDICATION_SEARCH_MIN_LENGTH;

  /*
   * The matches, as entries of the loaded formulary: a selection resolves
   * against that list (the authoring flow's `findMedicationSpec`), and the
   * server's search runs over the same formulary, so the intersection is the
   * search. The selected entry is kept first when the search does not match
   * it, so filtering never hides the choice already made.
   */
  const { shown, matchCount } = useMemo(() => {
    // A failed search filters nothing: the whole formulary, said so below.
    if (!searching || !search.isSuccess) return { shown: formulary, matchCount: null };
    const matches = new Set(search.data.map((entry) => entry.genericName));
    const found = formulary.filter((entry) => matches.has(entry.genericName));
    const pinned = spec !== null && !matches.has(spec.genericName) ? [spec] : [];
    return { shown: [...pinned, ...found], matchCount: found.length };
  }, [searching, search.isSuccess, search.data, formulary, spec]);

  const issueFor = (field: string) =>
    showIssues ? issueMessage(t, validation, field) : undefined;

  return (
    <Stack gap={4}>
      {evidence.isDemo ? (
        <Alert
          variant="info"
          title={t('pharmacy.medicationStep.demoTitle', {
            label: t(evidence.labelKey),
            count: formulary.length,
          })}
        >
          {t(evidence.detailKey)} {t('pharmacy.medicationStep.demoScope')}
        </Alert>
      ) : (
        <p className="text-body-sm text-text-secondary">
          {t('pharmacy.medicationStep.clinicFormulary', { count: formulary.length })}
        </p>
      )}

      <SearchBar
        label={t('pharmacy.medicationStep.search')}
        placeholder={t('pharmacy.medicationStep.placeholder')}
        value={query}
        onValueChange={setQuery}
        onDebouncedChange={setTerm}
        debounceMs={250}
        resultCount={matchCount}
      />

      {tooShort ? (
        <p className="text-caption text-text-tertiary">
          {t('pharmacy.medicationStep.tooShort', { count: MEDICATION_SEARCH_MIN_LENGTH })}
        </p>
      ) : null}

      {searching && search.isPending ? (
        <p role="status" className="text-body-sm text-text-secondary">
          {t('pharmacy.medicationStep.searching')}
        </p>
      ) : null}

      {searching && search.isError ? (
        <Alert
          variant="error"
          title={t('pharmacy.medicationStep.searchFailed')}
          actions={
            <Button variant="secondary" size="sm" onClick={() => void search.refetch()}>
              {t('ui.retry')}
            </Button>
          }
        >
          {t('pharmacy.medicationStep.searchFailedBody')}
        </Alert>
      ) : null}

      {matchCount === 0 ? (
        <p className="text-body-sm text-text-secondary">
          {t('pharmacy.medicationStep.noMatch', { term: term.trim() })}
        </p>
      ) : null}

      <RadioGroup
        label={t('pharmacy.field.medication')}
        name="prescription-medication"
        required
        value={genericName}
        error={issueFor('medication')}
        onChange={onSelectMedication}
      >
        {shown.map((entry) => (
          <Radio
            key={entry.genericName}
            value={entry.genericName}
            label={`${entry.name} (${entry.genericName})`}
            description={[
              t(MEDICATION_CATEGORY_KEY[entry.category]),
              t(MEDICATION_FORM_KEY[entry.form]),
              t(MEDICATION_ROUTE_KEY[entry.route]),
              entry.manufacturer,
            ].join(' · ')}
          />
        ))}
      </RadioGroup>

      {spec !== null ? (
        <>
          <div className="flex flex-wrap items-center gap-2">
            {spec.isHighRisk ? (
              <StatusBadge status="critical" label={t('pharmacy.flag.highAlertMedication')} />
            ) : null}
            {spec.isControlled ? (
              <StatusBadge status="expiring" label={t('pharmacy.flag.controlledSubstance')} />
            ) : null}
            {spec.allergyClass !== null ? (
              <StatusBadge
                status="info"
                label={t('pharmacy.flag.allergyClass', { allergyClass: spec.allergyClass })}
              />
            ) : null}
            {monographs ? (
              <Button
                variant="ghost"
                size="sm"
                leadingIcon={BookOpen}
                onClick={() => setMonographOpen(true)}
                aria-label={t('pharmacy.medicationStep.viewMonographFor', { name: spec.name })}
              >
                {t('pharmacy.medicationStep.viewMonograph')}
              </Button>
            ) : null}
          </div>

          {strengthNotice}

          <Select
            label={t('pharmacy.field.strength')}
            required
            value={strength}
            placeholder={t('pharmacy.medicationStep.strengthPlaceholder')}
            onChange={onSelectStrength}
            error={issueFor('strength')}
            options={spec.strengths.map((value) => ({ value, label: value }))}
            helperText={t('pharmacy.medicationStep.strengthHint', { name: spec.name })}
          />

          {spec.interactionNote !== null ? (
            <p className="text-caption text-text-secondary">
              <span className="font-medium text-text-primary">
                {t('pharmacy.medicationStep.formularyNote')}
              </span>{' '}
              {spec.interactionNote} {t('pharmacy.medicationStep.formularyNoteScreened')}
            </p>
          ) : null}
        </>
      ) : null}

      {/* Mounted only once asked for: nothing is fetched for a drawer never opened. */}
      {monographs && monographOpen && spec !== null ? (
        <MonographDrawer medication={spec} onClose={() => setMonographOpen(false)} />
      ) : null}
    </Stack>
  );
}
