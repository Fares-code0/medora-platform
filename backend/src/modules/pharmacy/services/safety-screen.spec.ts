import { describe, expect, it } from 'vitest';

import { signPrescriptionSchema } from '../dto/prescription.schema';
import {
  NOT_CHECKED,
  blockingWarnings,
  LEGACY_MARK,
  screenPrescription,
  warningsNeedingAcknowledgment,
  type CurrentMedication,
  type InteractionFinding,
  type PatientAllergy,
  type ScreenSubject,
} from './safety-screen';

/**
 * The safety screen, exhaustively (RM M13.2, and the M13 exit gate's
 * "safety service coverage report = 100%").
 *
 * The screen is pure, so every branch is reachable from a table of
 * inputs — which is the whole reason it is pure. What follows drives
 * each of the three rules through its positive case, its negative case
 * and every grading boundary, plus the ordering and the two selectors
 * M13.3 signs against.
 *
 * **Nothing here is relaxed to make a case pass.** Where a rule
 * surprised me while writing these, the assertion records the rule and
 * the comment records where it came from — `safety-check.ts` in the
 * frontend for the clinical grading, RM M13.2 for the interaction
 * source, API §7.5 for `blocking`.
 */

const NO_ALLERGIES: readonly PatientAllergy[] = [];
const NO_MEDICATIONS: readonly CurrentMedication[] = [];
const NO_INTERACTIONS: readonly InteractionFinding[] = [];

function subject(overrides: Partial<ScreenSubject> = {}): ScreenSubject {
  return {
    patientId: 'PT-100001',
    patientName: 'Layla Morsi',
    allergies: NO_ALLERGIES,
    visitAllergens: [],
    medicationId: 'med-amoxil',
    brandName: 'Amoxil',
    genericName: 'Amoxicillin',
    category: 'Antibiotics',
    allergyClass: 'Penicillin',
    currentMedications: NO_MEDICATIONS,
    interactions: NO_INTERACTIONS,
    ...overrides,
  };
}

function medication(overrides: Partial<CurrentMedication> = {}): CurrentMedication {
  return {
    prescriptionId: 'RX-200001',
    medicationId: 'med-warfarin',
    name: 'Coumadin',
    genericName: 'Warfarin',
    category: 'Anticoagulants',
    isHighRisk: true,
    ...overrides,
  };
}

/** What stands in for a clear result when an allergy could not be matched. */
const UNMATCHED = { id: expect.stringMatching(/^safety-allergy-unmatched-/) as string, kind: 'allergy', severity: 'info', blocking: false };

describe('a clear prescription', () => {
  it('returns no warnings and does not block', () => {
    const result = screenPrescription(subject());

    expect(result.warnings).toEqual([]);
    expect(result.blocking).toBe(false);
  });
});

describe('rule 1 — allergy', () => {
  it('blocks on an allergy-class match, and grades it critical when severe', () => {
    // RM M13.2's verify step, as a unit: a penicillin-allergic patient
    // and Amoxil must produce a blocking critical allergy warning.
    const result = screenPrescription(
      subject({
        allergies: [{ allergen: 'Penicillin', severity: 'severe' }],
      }),
    );

    expect(result.blocking).toBe(true);
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]?.kind).toBe('allergy');
    expect(result.warnings[0]?.severity).toBe('critical');
    expect(result.warnings[0]?.blocking).toBe(true);
    expect(result.warnings[0]?.title).toBe('Allergy conflict — Penicillin');
    expect(result.warnings[0]?.detail).toContain('flagged severe');
    expect(result.warnings[0]?.detail).toContain('cannot be overridden');
    expect(result.warnings[0]?.against).toEqual(['Recorded allergy: Penicillin']);
  });

  it('still blocks when the recorded allergy is not severe', () => {
    // The frontend's coded screen grades *severity* by `hasSevereAllergy`
    // but marks the warning `blocking: true` unconditionally, and §7.5
    // says an allergy match blocks without qualifying it. A moderate
    // allergy therefore stops the prescription too.
    const result = screenPrescription(
      subject({ allergies: [{ allergen: 'Penicillin', severity: 'moderate' }] }),
    );

    expect(result.blocking).toBe(true);
    expect(result.warnings[0]?.severity).toBe('warning');
    expect(result.warnings[0]?.blocking).toBe(true);
    expect(result.warnings[0]?.detail).not.toContain('flagged severe');
  });

  it('grades critical from any severe allergy on file, not only the matched one', () => {
    // `hasSevereAllergy` is a property of the patient (the frontend
    // computes it across every row), so a patient with a severe latex
    // allergy and a mild penicillin one is still flagged severe. One
    // patient must not get two answers from two surfaces.
    const result = screenPrescription(
      subject({
        allergies: [
          { allergen: 'Penicillin', severity: 'mild' },
          { allergen: 'Latex', severity: 'severe' },
        ],
      }),
    );

    expect(result.warnings[0]?.severity).toBe('critical');
  });

  it('matches case- and whitespace-insensitively', () => {
    const result = screenPrescription(
      subject({ allergies: [{ allergen: '  penicillin ', severity: 'severe' }] }),
    );

    expect(result.blocking).toBe(true);
  });

  it('matches a recorded allergy to the generic name', () => {
    // Identity, not a clinical rule: a patient allergic to "Amoxicillin"
    // is allergic to the drug called Amoxicillin. Without this, a
    // catalogue row with a null `allergy_class` — which is four of the
    // five seeded medications — would let the allergy pass unremarked.
    const result = screenPrescription(
      subject({
        allergyClass: null,
        allergies: [{ allergen: 'Amoxicillin', severity: 'severe' }],
      }),
    );

    expect(result.blocking).toBe(true);
    expect(result.warnings[0]?.title).toBe('Allergy conflict — Amoxicillin');
  });

  it('matches a recorded allergy to the brand name', () => {
    const result = screenPrescription(
      subject({
        allergyClass: null,
        allergies: [{ allergen: 'Amoxil', severity: 'mild' }],
      }),
    );

    expect(result.blocking).toBe(true);
  });

  it('does not match a different allergen', () => {
    const result = screenPrescription(
      subject({ allergies: [{ allergen: 'Sulfa', severity: 'severe' }] }),
    );

    expect(result.warnings).toMatchObject([UNMATCHED]);
    expect(result.blocking).toBe(false);
  });

  it('does not substring-match one allergen inside another', () => {
    // `includes` here would be a false allergy block, and an allergy
    // block has no override — it is a refusal to treat.
    const result = screenPrescription(
      subject({
        allergyClass: 'Penicillin',
        allergies: [{ allergen: 'Semi-synthetic penicillins', severity: 'severe' }],
      }),
    );

    expect(result.warnings).toMatchObject([UNMATCHED]);
    expect(result.blocking).toBe(false);
  });

  it('reports every matching allergen when more than one matches', () => {
    const result = screenPrescription(
      subject({
        allergyClass: 'Penicillin',
        allergies: [
          { allergen: 'Penicillin', severity: 'severe' },
          { allergen: 'Amoxicillin', severity: 'moderate' },
        ],
      }),
    );

    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]?.against).toEqual([
      'Recorded allergy: Penicillin',
      'Recorded allergy: Amoxicillin',
    ]);
  });

  it('ignores a null allergy class with no name match', () => {
    const result = screenPrescription(
      subject({ allergyClass: null, allergies: [{ allergen: 'Iodine', severity: 'mild' }] }),
    );

    expect(result.warnings).toMatchObject([UNMATCHED]);
  });

  it('ignores a blank allergy class rather than matching a blank allergen', () => {
    const result = screenPrescription(
      subject({
        allergyClass: '   ',
        brandName: 'Amoxil',
        genericName: 'Amoxicillin',
        allergies: [{ allergen: '', severity: 'mild' }],
      }),
    );

    expect(result.warnings).toMatchObject([UNMATCHED]);
    expect(result.blocking).toBe(false);
  });
});

describe('rule 2 — drug–drug interaction', () => {
  const warfarin = medication();

  it('reports a finding graded by the pair, not by the drug', () => {
    // RM M13.2: "severity-graded from `drug_interactions`". The row's own
    // severity is used — a canned per-drug note cannot grade a pair.
    const result = screenPrescription(
      subject({
        currentMedications: [warfarin],
        interactions: [
          {
            partnerMedicationId: 'med-warfarin',
            severity: 'critical',
            title: 'Warfarin × Amoxicillin',
            detail: 'Broad-spectrum antibiotics raise INR.',
            management: 'Check INR within 3–5 days.',
          },
        ],
      }),
    );

    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]?.kind).toBe('interaction');
    expect(result.warnings[0]?.severity).toBe('critical');
    expect(result.warnings[0]?.title).toBe('Warfarin × Amoxicillin');
    expect(result.warnings[0]?.against).toEqual(['Coumadin (Warfarin)']);
    // Never blocking: only an allergy has no override (§7.5, UX §2.7).
    expect(result.warnings[0]?.blocking).toBe(false);
    expect(result.blocking).toBe(false);
  });

  it('appends the management advice and flags a high-alert partner', () => {
    const result = screenPrescription(
      subject({
        currentMedications: [warfarin],
        interactions: [
          {
            partnerMedicationId: 'med-warfarin',
            severity: 'warning',
            title: 'Pair',
            detail: 'Mechanism.',
            management: 'Recheck INR.',
          },
        ],
      }),
    );

    expect(result.warnings[0]?.detail).toBe(
      'Mechanism. The patient is currently taking Coumadin (Warfarin), a high-alert medication. Recheck INR.',
    );
  });

  it('omits the management clause when the row has none', () => {
    const result = screenPrescription(
      subject({
        currentMedications: [medication({ isHighRisk: false })],
        interactions: [
          {
            partnerMedicationId: 'med-warfarin',
            severity: 'info',
            title: 'Pair',
            detail: 'Mechanism.',
            management: null,
          },
        ],
      }),
    );

    expect(result.warnings[0]?.detail).toBe(
      'Mechanism. The patient is currently taking Coumadin (Warfarin).',
    );
  });

  it('raises one warning per interacting pair', () => {
    const levothyroxine = medication({
      prescriptionId: 'RX-200002',
      medicationId: 'med-eltroxin',
      name: 'Eltroxin',
      genericName: 'Levothyroxine',
      category: 'Thyroid',
      isHighRisk: false,
    });

    const result = screenPrescription(
      subject({
        currentMedications: [warfarin, levothyroxine],
        interactions: [
          {
            partnerMedicationId: 'med-warfarin',
            severity: 'critical',
            title: 'A',
            detail: 'a.',
            management: null,
          },
          {
            partnerMedicationId: 'med-eltroxin',
            severity: 'info',
            title: 'B',
            detail: 'b.',
            management: null,
          },
        ],
      }),
    );

    // Collapsing them would have to pick one severity for both and lose
    // the per-pair management advice.
    expect(result.warnings.map((warning) => warning.title)).toEqual(['A', 'B']);
    expect(result.warnings.map((warning) => warning.id)).toEqual([
      expect.stringMatching(/^safety-interaction-med-warfarin-[0-9a-f]{32}$/),
      expect.stringMatching(/^safety-interaction-med-eltroxin-[0-9a-f]{32}$/),
    ]);
  });

  it('drops a finding whose partner is not on the current list', () => {
    // Guard, not a path: the repository only returns pairs drawn from
    // that list. Rendering it would produce "interacts with — ?".
    const result = screenPrescription(
      subject({
        currentMedications: [warfarin],
        interactions: [
          {
            partnerMedicationId: 'med-not-listed',
            severity: 'critical',
            title: 'Orphan',
            detail: 'x.',
            management: null,
          },
        ],
      }),
    );

    expect(result.warnings.filter((warning) => warning.kind === 'interaction')).toEqual([]);
  });

  it('reports nothing when the source found no pairs', () => {
    const result = screenPrescription(
      subject({ currentMedications: [warfarin], interactions: [] }),
    );

    expect(result.warnings.filter((warning) => warning.kind === 'interaction')).toEqual([]);
  });
});

describe('rule 3 — duplicate therapy', () => {
  it('grades an exact generic match critical, and does not block', () => {
    const result = screenPrescription(
      subject({
        currentMedications: [
          medication({
            prescriptionId: 'RX-200007',
            medicationId: 'med-other-amox',
            name: 'Trimox',
            genericName: 'Amoxicillin',
            category: 'Antibiotics',
            isHighRisk: false,
          }),
        ],
      }),
    );

    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]?.kind).toBe('duplicate');
    expect(result.warnings[0]?.severity).toBe('critical');
    expect(result.warnings[0]?.blocking).toBe(false);
    expect(result.warnings[0]?.title).toBe(
      'Duplicate therapy — Amoxicillin is already active',
    );
    expect(result.warnings[0]?.detail).toContain('doubles the dose');
    expect(result.warnings[0]?.against).toEqual(['Trimox · RX-200007']);
    expect(result.blocking).toBe(false);
  });

  it('grades a same-class match warning', () => {
    const result = screenPrescription(
      subject({
        currentMedications: [
          medication({
            medicationId: 'med-other-antibiotic',
            name: 'Zithromax',
            genericName: 'Azithromycin',
            category: 'Antibiotics',
            isHighRisk: false,
          }),
        ],
      }),
    );

    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]?.severity).toBe('warning');
    expect(result.warnings[0]?.title).toBe(
      'Duplicate therapy — another antibiotics is active',
    );
    expect(result.warnings[0]?.against).toEqual(['Zithromax (Azithromycin)']);
  });

  it('suppresses the class warning when the exact drug already matched', () => {
    // The specific finding wins; reporting both would put one
    // prescription in two warnings.
    const result = screenPrescription(
      subject({
        currentMedications: [
          medication({
            name: 'Trimox',
            genericName: 'Amoxicillin',
            category: 'Antibiotics',
            isHighRisk: false,
          }),
          medication({
            prescriptionId: 'RX-200008',
            medicationId: 'med-zith',
            name: 'Zithromax',
            genericName: 'Azithromycin',
            category: 'Antibiotics',
            isHighRisk: false,
          }),
        ],
      }),
    );

    const duplicates = result.warnings.filter((warning) => warning.kind === 'duplicate');
    expect(duplicates).toHaveLength(1);
    expect(duplicates[0]?.severity).toBe('critical');
  });

  it('lists every same-drug prescription in one warning', () => {
    const result = screenPrescription(
      subject({
        currentMedications: [
          medication({
            prescriptionId: 'RX-1',
            medicationId: 'a',
            name: 'Trimox',
            genericName: 'Amoxicillin',
            category: 'Antibiotics',
            isHighRisk: false,
          }),
          medication({
            prescriptionId: 'RX-2',
            medicationId: 'b',
            name: 'Amoxil',
            genericName: 'Amoxicillin',
            category: 'Antibiotics',
            isHighRisk: false,
          }),
        ],
      }),
    );

    expect(result.warnings[0]?.against).toEqual(['Trimox · RX-1', 'Amoxil · RX-2']);
  });

  it('reports nothing when nothing overlaps', () => {
    const result = screenPrescription(
      subject({
        currentMedications: [
          medication({ genericName: 'Warfarin', category: 'Anticoagulants' }),
        ],
      }),
    );

    expect(result.warnings.filter((warning) => warning.kind === 'duplicate')).toEqual([]);
  });

  it('reports nothing for an empty current list', () => {
    const result = screenPrescription(subject({ currentMedications: [] }));

    expect(result.warnings).toEqual([]);
  });
});

describe('composition and ordering', () => {
  it('announces the most severe finding first', () => {
    const result = screenPrescription(
      subject({
        allergies: [{ allergen: 'Penicillin', severity: 'mild' }],
        currentMedications: [
          medication({
            medicationId: 'med-zith',
            name: 'Zithromax',
            genericName: 'Azithromycin',
            category: 'Antibiotics',
            isHighRisk: false,
          }),
        ],
        interactions: [
          {
            partnerMedicationId: 'med-zith',
            severity: 'critical',
            title: 'Pair',
            detail: 'x.',
            management: null,
          },
        ],
      }),
    );

    // allergy is `warning` here (no severe allergy on file), the
    // interaction is `critical`, the class duplicate is `warning`.
    expect(result.warnings.map((warning) => warning.severity)).toEqual([
      'critical',
      'warning',
      'warning',
    ]);
    expect(result.warnings[0]?.kind).toBe('interaction');
    // Ties keep the source order — allergy before duplicate.
    expect(result.warnings[1]?.kind).toBe('allergy');
    expect(result.warnings[2]?.kind).toBe('duplicate');
  });

  it('blocks whenever an allergy is present, whatever else is found', () => {
    const result = screenPrescription(
      subject({
        allergies: [{ allergen: 'Penicillin', severity: 'severe' }],
        currentMedications: [medication()],
        interactions: [
          {
            partnerMedicationId: 'med-warfarin',
            severity: 'info',
            title: 'Pair',
            detail: 'x.',
            management: null,
          },
        ],
      }),
    );

    expect(result.blocking).toBe(true);
  });

  it('never raises a dosage warning — no source states a dosing rule', () => {
    // The enum has a fourth kind and API §7.5 lists it. Implementing it
    // would mean inventing a threshold nobody clinically approved. See
    // the "what is NOT screened" note in `safety-screen.ts` and PD-13.2.
    const result = screenPrescription(
      subject({
        allergies: [{ allergen: 'Penicillin', severity: 'severe' }],
        currentMedications: [medication()],
        interactions: [
          {
            partnerMedicationId: 'med-warfarin',
            severity: 'critical',
            title: 'Pair',
            detail: 'x.',
            management: null,
          },
        ],
      }),
    );

    expect(result.warnings.some((warning) => warning.kind === 'dosage')).toBe(false);
    // And the response says so, so that silence is not read as a checked dose.
    expect(NOT_CHECKED).toEqual(['dosage']);
  });
});

describe('the selectors M13.3 signs against', () => {
  it('requires acknowledgment for everything above info that is not blocking', () => {
    const warnings = screenPrescription(
      subject({
        currentMedications: [medication()],
        interactions: [
          {
            partnerMedicationId: 'med-warfarin',
            severity: 'critical',
            title: 'Pair',
            detail: 'x.',
            management: null,
          },
        ],
      }),
    ).warnings;

    expect(warningsNeedingAcknowledgment(warnings).map((warning) => warning.title)).toEqual(['Pair']);
  });

  it('excludes an `info` finding from the tick list', () => {
    const warnings = screenPrescription(
      subject({
        currentMedications: [medication({ isHighRisk: false })],
        interactions: [
          {
            partnerMedicationId: 'med-warfarin',
            severity: 'info',
            title: 'Pair',
            detail: 'x.',
            management: null,
          },
        ],
      }),
    ).warnings;

    expect(warningsNeedingAcknowledgment(warnings)).toEqual([]);
  });

  it('excludes a blocking warning from the tick list', () => {
    // A tick box for an allergy would suggest the prescription becomes
    // signable. It never does.
    const warnings = screenPrescription(
      subject({ allergies: [{ allergen: 'Penicillin', severity: 'severe' }] }),
    ).warnings;

    expect(warningsNeedingAcknowledgment(warnings)).toEqual([]);
    expect(blockingWarnings(warnings).map((warning) => warning.kind)).toEqual(['allergy']);
  });

  it('reports no blocking warnings on a clear screen', () => {
    expect(blockingWarnings(screenPrescription(subject()).warnings)).toEqual([]);
  });
});

describe('H2 — a legacy row is screened like any other, and marked where it is named', () => {
  // Legacy rows (`hospital_id IS NULL`, source hospital unknown) take part
  // in every rule exactly as current rows do. The mark only names them; it
  // changes no severity, no blocking decision and no match.
  it('marks a legacy allergy in the detail and on its own `against` line, and still blocks', () => {
    const result = screenPrescription(
      subject({
        allergies: [
          { allergen: 'Penicillin', severity: 'moderate', legacy: true },
          { allergen: 'Amoxicillin', severity: 'mild' },
        ],
      }),
    );

    expect(result.blocking).toBe(true);
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]?.kind).toBe('allergy');
    expect(result.warnings[0]?.severity).toBe('warning');
    expect(result.warnings[0]?.blocking).toBe(true);
    expect(result.warnings[0]?.detail).toContain(
      `At least one matching allergy is a ${LEGACY_MARK}.`,
    );
    expect(result.warnings[0]?.against).toEqual([
      `Recorded allergy: Penicillin (${LEGACY_MARK})`,
      'Recorded allergy: Amoxicillin',
    ]);
  });

  it('carries no legacy sentence when no matching allergy is legacy', () => {
    const result = screenPrescription(
      subject({
        allergies: [
          { allergen: 'Penicillin', severity: 'severe', legacy: false },
          // A legacy row that does not match is not named in the warning.
          { allergen: 'Latex', severity: 'mild', legacy: true },
        ],
      }),
    );

    expect(result.warnings[0]?.severity).toBe('critical');
    expect(result.warnings[0]?.detail).not.toContain(LEGACY_MARK);
    expect(result.warnings[0]?.against).toEqual(['Recorded allergy: Penicillin']);
  });

  it('names a legacy interaction partner as legacy, with the pair’s own grading', () => {
    const result = screenPrescription(
      subject({
        currentMedications: [medication({ legacy: true })],
        interactions: [
          {
            partnerMedicationId: 'med-warfarin',
            severity: 'critical',
            title: 'Bleeding risk',
            detail: 'Amoxicillin can raise the INR.',
            management: null,
          },
        ],
      }),
    );

    expect(result.blocking).toBe(false);
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]?.severity).toBe('critical');
    expect(result.warnings[0]?.against).toEqual([`Coumadin (Warfarin) — ${LEGACY_MARK}`]);
    expect(result.warnings[0]?.detail).toBe(
      `Amoxicillin can raise the INR. The patient is currently taking Coumadin (Warfarin) — ${LEGACY_MARK}, a high-alert medication.`,
    );
  });

  it('names a legacy same-drug prescription as legacy and still grades it critical', () => {
    const result = screenPrescription(
      subject({
        currentMedications: [
          medication({
            prescriptionId: 'RX-200009',
            medicationId: 'med-other-amox',
            name: 'Trimox',
            genericName: 'Amoxicillin',
            category: 'Antibiotics',
            isHighRisk: false,
            legacy: true,
          }),
        ],
      }),
    );

    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]?.kind).toBe('duplicate');
    expect(result.warnings[0]?.severity).toBe('critical');
    expect(result.warnings[0]?.blocking).toBe(false);
    expect(result.warnings[0]?.against).toEqual([`Trimox · RX-200009 — ${LEGACY_MARK}`]);
  });

  it('names a legacy same-class prescription as legacy and still grades it warning', () => {
    const result = screenPrescription(
      subject({
        currentMedications: [
          medication({
            medicationId: 'med-other-antibiotic',
            name: 'Zithromax',
            genericName: 'Azithromycin',
            category: 'Antibiotics',
            isHighRisk: false,
            legacy: true,
          }),
        ],
      }),
    );

    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]?.severity).toBe('warning');
    expect(result.warnings[0]?.blocking).toBe(false);
    expect(result.warnings[0]?.against).toEqual([`Zithromax (Azithromycin) — ${LEGACY_MARK}`]);
  });

  it('keeps a severe legacy allergy critical when it is the one that matched', () => {
    const result = screenPrescription(
      subject({ allergies: [{ allergen: 'Penicillin', severity: 'severe', legacy: true }] }),
    );

    expect(result.blocking).toBe(true);
    expect(result.warnings[0]?.severity).toBe('critical');
    expect(result.warnings[0]?.detail).toContain('flagged severe');
    expect(warningsNeedingAcknowledgment(result.warnings)).toEqual([]);
  });

  it('counts a severe legacy allergy that did not match when grading the one that did', () => {
    const result = screenPrescription(
      subject({
        allergies: [
          { allergen: 'Penicillin', severity: 'mild' },
          { allergen: 'Latex', severity: 'severe', legacy: true },
        ],
      }),
    );

    expect(result.warnings[0]?.severity).toBe('critical');
  });

  it('pins the wording the prescriber reads', () => {
    // Every other case compares against the constant, so a change to the
    // constant itself would pass them all.
    expect(LEGACY_MARK).toBe('legacy record, source hospital unknown');
  });
});

describe('a recorded allergy that was not matched is never a clear result', () => {
  // No rule says these mean Penicillin, and none is guessed: the prescriber
  // is told they were not matched. Which of them should count as a match is a
  // clinical decision.
  it.each([
    ['another form of the word', 'Penicillins'],
    ['Arabic', 'بنسلين'],
    ['a brand of the same class', 'Augmentin'],
    ['a sentence', 'Allergic to penicillin'],
    ['a misspelling', 'Penicilin'],
    ['a generic of the same class', 'Ampicillin'],
    ['an allergy to something else', 'Latex'],
  ])('%s', (_what, allergen) => {
    const result = screenPrescription(subject({ allergies: [{ allergen, severity: 'severe' }] }));

    expect(result.warnings).toMatchObject([
      { ...UNMATCHED, against: [`Recorded allergy: ${allergen}`] },
    ]);
    expect(result.warnings[0]?.detail).toContain('this is not a clear result');
    expect(result.blocking).toBe(false);
    expect(warningsNeedingAcknowledgment(result.warnings)).toEqual([]);
  });

  it('stands beside a real match without changing it, and lists only the others', () => {
    const { warnings, blocking } = screenPrescription(
      subject({
        allergies: [
          { allergen: 'Penicillin', severity: 'mild' },
          { allergen: 'Latex', severity: 'mild' },
        ],
      }),
    );

    expect(blocking).toBe(true);
    expect(warnings).toMatchObject([
      { title: 'Allergy conflict — Penicillin', severity: 'warning', blocking: true },
      { ...UNMATCHED, against: ['Recorded allergy: Latex'] },
    ]);
  });

  it('counts a legacy allergy without naming it', () => {
    const { warnings } = screenPrescription(
      subject({
        allergies: [
          { allergen: 'Latex', severity: 'mild' },
          { allergen: 'Sulfa', severity: 'severe', legacy: true },
        ],
      }),
    );

    expect(warnings).toMatchObject([
      {
        ...UNMATCHED,
        against: ['Recorded allergy: Latex', `1 more: ${LEGACY_MARK}, not named here`],
      },
    ]);
    expect(JSON.stringify(warnings)).not.toContain('Sulfa');
  });

  it('is not clear while an allergy stands only in a visit record, matching or not', () => {
    const { warnings, blocking } = screenPrescription(
      subject({ visitAllergens: ['Penicillin', 'penicillin ', 'Latex'] }),
    );

    // Two terms in three records. Counted, not judged: whether a visit record
    // may block is a clinical decision.
    expect(warnings).toMatchObject([
      { ...UNMATCHED, against: ['2 written only in a visit record, not named here'] },
    ]);
    expect(blocking).toBe(false);
  });

  it('does not repeat a visit-record allergy that is on the allergy list', () => {
    const { warnings } = screenPrescription(
      subject({
        allergies: [{ allergen: 'Penicillin', severity: 'mild' }],
        visitAllergens: [' PENICILLIN'],
      }),
    );

    expect(warnings).toMatchObject([{ title: 'Allergy conflict — Penicillin', blocking: true }]);
    expect(warnings).toHaveLength(1);
  });
});

describe('a warning id names one exact warning', () => {
  const warfarin = medication();
  const amoxil = medication({
    prescriptionId: 'RX-200002',
    medicationId: 'med-amoxil',
    name: 'Amoxil',
    genericName: 'Amoxicillin',
    category: 'Antibiotics',
    isHighRisk: false,
  });
  const keflex = { ...amoxil, medicationId: 'med-keflex', name: 'Keflex', genericName: 'Cefalexin' };
  const pair: InteractionFinding = {
    partnerMedicationId: 'med-warfarin',
    severity: 'warning',
    title: 'Pair',
    detail: 'x.',
    management: null,
  };
  const idOf = (overrides: Partial<ScreenSubject>): string => {
    const { warnings } = screenPrescription(subject(overrides));
    expect(warnings).toHaveLength(1);
    return warnings[0]?.id ?? '';
  };
  const interaction = (
    finding: Partial<InteractionFinding> = {},
    overrides: Partial<ScreenSubject> = {},
  ): string =>
    idOf({ currentMedications: [warfarin], interactions: [{ ...pair, ...finding }], ...overrides });

  it('is the same in both runs while nothing has changed', () => {
    expect(interaction()).toBe(interaction());
    expect(idOf({ currentMedications: [amoxil] })).toBe(idOf({ currentMedications: [amoxil] }));
  });

  it('differs between the same class and the same drug', () => {
    expect(idOf({ currentMedications: [keflex] })).not.toBe(idOf({ currentMedications: [amoxil] }));
  });

  it.each([
    ['the severity', interaction({ severity: 'critical' })],
    ['the title', interaction({ title: 'Another pair' })],
    ['the mechanism', interaction({ detail: 'y.' })],
    ['the management advice', interaction({ management: 'Check INR.' })],
    ['the patient', interaction({}, { patientId: 'PT-100002' })],
    ['the drug being prescribed', interaction({}, { medicationId: 'med-other' })],
  ])('changes with %s', (_what, changed) => {
    expect(changed).not.toBe(interaction());
  });

  it('changes when the finding names another prescription', () => {
    const second = { ...amoxil, prescriptionId: 'RX-200003' };
    expect(idOf({ currentMedications: [amoxil, second] })).not.toBe(
      idOf({ currentMedications: [amoxil] }),
    );
  });

  it('fits what the signing request accepts, with a real medication id', () => {
    const partner = '3f2b8c1e-5d47-4a90-9c36-7e1f0a2b4c5d';
    const id = idOf({
      currentMedications: [{ ...warfarin, medicationId: partner }],
      interactions: [{ ...pair, partnerMedicationId: partner }],
    });
    expect(signPrescriptionSchema.parse({ acknowledgedWarningIds: [id] })).toEqual({
      acknowledgedWarningIds: [id],
    });
  });
});
