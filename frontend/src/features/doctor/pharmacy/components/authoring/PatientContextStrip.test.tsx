import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import type { PrescriptionPatientSnapshot } from '../../model/types';

import {
  PatientContextStrip,
  type CurrentMedicationsState,
  type RecordedAllergiesState,
} from './PatientContextStrip';

/**
 * The pinned strip's "Current medications" is a clinical statement made at
 * the moment of prescribing. It lists every source on the record — another
 * prescriber's course and what the patient reported — and a list that did not
 * load is an error, never "nothing on record".
 */

const PATIENT: PrescriptionPatientSnapshot = {
  id: 'PT-1001',
  name: 'Khaled Nassar',
  mrn: 'MRN-100001',
  age: 52,
  gender: 'male',
  bloodType: 'O+',
  phone: '01000000000',
  allergies: [],
  hasSevereAllergy: false,
};

function renderStrip(state: CurrentMedicationsState) {
  render(
    <PatientContextStrip
      patient={PATIENT}
      recordedAllergies={{ status: 'success', onRecord: PATIENT }}
      currentMedications={state}
    />,
  );
  return within(screen.getByRole('region', { name: 'Current medications' }));
}

describe('PatientContextStrip — current medications', () => {
  it('lists another prescriber’s course and a patient-reported one, with where each came from', () => {
    const list = renderStrip({
      status: 'success',
      medications: [
        {
          id: 'med-1',
          name: 'Warfarin',
          dosage: '5 mg',
          frequency: 'Once daily',
          prescriptionId: 'RX-20419',
          isHighRisk: null,
        },
        {
          id: 'med-2',
          name: 'Vitamin D',
          dosage: '1000 IU',
          frequency: 'Daily',
          prescriptionId: null,
          isHighRisk: null,
        },
      ],
    });

    expect(list.getByText('Warfarin')).toBeInTheDocument();
    expect(list.getByText(/Prescription RX-20419/)).toBeInTheDocument();
    expect(list.getByText(/Patient-reported/)).toBeInTheDocument();
    // Isolated, so an Arabic line cannot move the 5 away from its unit, nor
    // turn a record number around.
    expect(list.getByText(/Prescription RX-20419/).textContent).toContain('\u20685 mg\u2069');
    expect(screen.getByText(/52/).textContent).toContain('\u2066MRN-100001\u2069');
    // An unknown high-alert flag is not rendered as "not high-alert" either way.
    expect(list.queryByText('High-alert')).not.toBeInTheDocument();
  });

  it('says nothing is on record only when the list answered empty', () => {
    const list = renderStrip({ status: 'success', medications: [] });
    expect(list.getByText('No active medications on record.')).toBeInTheDocument();
  });

  it('shows a failed load as an error with a retry, never as an empty list', async () => {
    const retry = vi.fn();
    const list = renderStrip({ status: 'error', retry });

    expect(list.getByRole('alert')).toHaveTextContent('Couldn’t load current medications.');
    expect(list.queryByText('No active medications on record.')).not.toBeInTheDocument();

    await userEvent.click(list.getByRole('button', { name: 'Retry' }));
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it('is loading, not empty, while the list is pending', () => {
    const list = renderStrip({ status: 'pending' });
    expect(list.getByText('Loading…')).toBeInTheDocument();
  });
});

/** #439 — "none recorded" is said only when the record has just said so. */
describe('PatientContextStrip — recorded allergies', () => {
  const PENICILLIN = { allergies: ['Penicillin'], hasSevereAllergy: true };

  function renderAllergies(state: RecordedAllergiesState) {
    render(
      <PatientContextStrip
        patient={PATIENT}
        recordedAllergies={state}
        currentMedications={{ status: 'success', medications: [] }}
      />,
    );
    return within(screen.getByRole('region', { name: 'Recorded allergies' }));
  }

  it('shows the record, not the copy the draft carries', () => {
    const strip = renderAllergies({ status: 'success', onRecord: PENICILLIN });
    expect(strip.getByText('Penicillin')).toBeInTheDocument();
    expect(strip.queryByText('No allergies on this hospital’s allergy list')).not.toBeInTheDocument();
  });

  it('says none are known only when the record answered with none', () => {
    const strip = renderAllergies({ status: 'success', onRecord: PATIENT });
    expect(strip.getByText('No allergies on this hospital’s allergy list')).toBeInTheDocument();
  });

  it('claims nothing while the read is pending, and keeps what is already known', () => {
    const strip = renderAllergies({ status: 'pending', lastKnown: PATIENT });
    expect(strip.getByText('Checking the patient’s record…')).toBeInTheDocument();
    expect(strip.queryByText('No allergies on this hospital’s allergy list')).not.toBeInTheDocument();
  });

  it('shows a failed read as an error with a retry, beside the allergies already known', async () => {
    const retry = vi.fn();
    const strip = renderAllergies({ status: 'error', lastKnown: PENICILLIN, retry });
    expect(strip.getByText('Penicillin')).toBeInTheDocument();
    expect(strip.getByRole('alert')).toHaveTextContent('This list may be out of date.');
    await userEvent.click(strip.getByRole('button', { name: 'Retry' }));
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it('never turns a failed read into "none recorded"', () => {
    const strip = renderAllergies({ status: 'error', lastKnown: PATIENT, retry: vi.fn() });
    expect(strip.getByRole('alert')).toHaveTextContent('Couldn’t load the current allergies.');
    expect(strip.queryByText('No allergies on this hospital’s allergy list')).not.toBeInTheDocument();
  });
});

/**
 * Medora uses no coloured card edges. A severe allergy used to paint the
 * strip's top edge red; it is now carried by the allergies themselves, as
 * critical (red) badges — the clinical signal, not decoration.
 */
describe('PatientContextStrip — severe allergy', () => {
  const EDGE = /\bbefore:bg-|\bborder-[sltrbe]-(error|warning|success|info|primary|accent|secondary)\b|\bborder-[sltrbe]-(\[\d+px\]|[2-8])\b/;

  it('marks a severe allergy with critical badges, and no coloured card edge', () => {
    const { container } = render(
      <PatientContextStrip
        patient={PATIENT}
        recordedAllergies={{
          status: 'success',
          onRecord: { allergies: ['Penicillin'], hasSevereAllergy: true },
        }}
        currentMedications={{ status: 'success', medications: [] }}
      />,
    );
    const allergies = within(screen.getByRole('region', { name: 'Recorded allergies' }));
    expect(allergies.getByText('Penicillin').closest('[class*="error"]')).not.toBeNull();
    for (const node of container.querySelectorAll('*')) {
      expect(String(node.getAttribute('class') ?? '')).not.toMatch(EDGE);
    }
  });
});
