import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { MOCK_PRESCRIPTIONS } from '../model/mock-data';
import type { SafetyWarning } from '../model/types';

import { PrescriptionWarningMarker } from './PharmacyCells';

const RX = MOCK_PRESCRIPTIONS[0];
if (RX === undefined) throw new Error('prescription seed is empty');

const finding = (id: string, severity: SafetyWarning['severity']): SafetyWarning => ({
  id,
  kind: 'allergy',
  severity,
  title: 'Allergy',
  detail: 'Detail.',
});

describe('PrescriptionWarningMarker', () => {
  it('counts the warnings, not the notices beside them', () => {
    const warnings = [finding('w1', 'warning'), finding('n1', 'info')];
    render(<PrescriptionWarningMarker prescription={{ ...RX, warnings }} />);
    expect(screen.getByRole('img')).toHaveAccessibleName('1 safety warning');
  });
});
