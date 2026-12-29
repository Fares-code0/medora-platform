import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import type { AuthoringSafetyWarning, SafetyVerdict } from '../../model/safety-check';

import { SafetyScreen } from './SafetyScreen';

/**
 * Whose record the safety screen checked (WEB-8, DR-03/DR-04).
 *
 * A patient has one Medical Record per hospital. A clean screen is a claim
 * about this hospital's record only, and the screen has to say so — before
 * the check runs and again on the "no warnings" result, which is the
 * sentence a prescriber acts on.
 */

const CLEAN: SafetyVerdict = {
  status: 'completed',
  id: 'verdict-1',
  subjectKey: 'PT-1001|amoxicillin',
  checkedAt: '2026-10-26T09:00:00.000Z',
  source: 'clinical-service',
  warnings: [],
};

const INTERACTION: AuthoringSafetyWarning = {
  id: 'safety-interaction-1',
  kind: 'interaction',
  severity: 'warning',
  title: 'Interaction',
  detail: 'x.',
  against: ['Coumadin'],
  blocking: false,
  source: 'clinical-service',
};

function renderScreen(verdict: SafetyVerdict | null, phase: 'idle' | 'settled') {
  render(
    <SafetyScreen
      phase={phase}
      verdict={verdict}
      acknowledgedIds={[]}
      acknowledgmentReason=""
      onToggleAcknowledged={vi.fn()}
      onReasonChange={vi.fn()}
      onRetry={vi.fn()}
      onSaveDraft={vi.fn()}
      onChangeMedication={vi.fn()}
      savingDraft={false}
    />,
  );
}

describe('SafetyScreen provenance', () => {
  it('names this hospital’s record as what it screens against', () => {
    renderScreen(null, 'idle');

    expect(screen.getByText(/screened against this hospital's record/i)).toBeInTheDocument();
  });

  it('scopes a clean result to this hospital’s record', () => {
    renderScreen(CLEAN, 'settled');

    expect(screen.getByText('No allergy, interaction or duplicate-therapy warnings')).toBeInTheDocument();
    expect(
      screen.getByText(/active medications in this hospital's record of the patient/i),
    ).toBeInTheDocument();
  });

  it('says what a clean result does not cover', () => {
    renderScreen(CLEAN, 'settled');

    expect(
      screen.getByText(/older visit records with no known hospital are not part of this check/i),
    ).toBeInTheDocument();
  });

  it('says the dose was not checked on every completed screen, and never in green', () => {
    renderScreen(CLEAN, 'settled');

    expect(screen.getByText('Dose not checked')).toBeInTheDocument();
    expect(screen.getByText(/Check the dose yourself before signing/)).toBeInTheDocument();
    expect(screen.getByTestId('safety-announcement')).toHaveTextContent('The dose was not checked.');
    expect(screen.queryByText(/no safety warnings/i)).not.toBeInTheDocument();
    expect(document.body.innerHTML).not.toMatch(/success/);
  });

  it('says it beside a warning too', () => {
    renderScreen({ ...CLEAN, warnings: [INTERACTION] }, 'settled');

    expect(screen.getByText('Dose not checked')).toBeInTheDocument();
    expect(screen.getByTestId('safety-announcement')).toHaveTextContent('Dose not checked.');
  });

  it('claims nothing about the dose before the screen has completed', () => {
    renderScreen(null, 'idle');

    expect(screen.queryByText('Dose not checked')).not.toBeInTheDocument();
  });

  it('never calls the screen clear when a recorded allergy was not matched', () => {
    renderScreen(
      {
        ...CLEAN,
        warnings: [
          {
            id: 'safety-allergy-unmatched',
            kind: 'allergy',
            severity: 'info',
            title: 'Recorded allergies not matched to this medication — check them yourself',
            detail: 'This is not a clear result.',
            against: ['Recorded allergy: بنسلين'],
            blocking: false,
            source: 'clinical-service',
          },
        ],
      },
      'settled',
    );

    expect(screen.queryByText('No allergy, interaction or duplicate-therapy warnings')).not.toBeInTheDocument();
    expect(screen.queryByText(/no warnings/i)).not.toBeInTheDocument();
    expect(screen.getByText(/بنسلين/)).toBeInTheDocument();
    // Not a conflict: nothing matched.
    expect(screen.getByText('Allergies to check')).toBeInTheDocument();
    expect(screen.queryByText('Allergy conflict')).not.toBeInTheDocument();
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
  });
});
