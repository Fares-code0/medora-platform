import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { AppProviders } from '@/app/providers';
import { loadCatalogue, setFormatLocale, translate, withoutIsolates } from '@/i18n';

import { __resetPharmacyStore } from '../mock/mock-prescription-service';
import { MOCK_PRESCRIPTIONS } from '../model/mock-data';
import { screenPrescription, type SafetyCheckSubject } from '../model/safety-check';
import { prescriptionService } from '../service';

import { NewPrescriptionPage } from './NewPrescriptionPage';
import { PharmacyPage } from './PharmacyPage';
import { PrescriptionDetailPage } from './PrescriptionDetailPage';

/**
 * The pharmacy in Arabic (WEB-05): the list, one prescription and the
 * prescribing flow through its safety screen. Drug names, doses and what the
 * server wrote are data and stay as they are; the copy around them may not.
 */

const LOAD = { timeout: 10_000 };

beforeAll(async () => {
  await loadCatalogue('ar');
});

beforeEach(() => {
  __resetPharmacyStore();
  window.localStorage.setItem('medora.locale', JSON.stringify('ar'));
});

afterEach(() => {
  vi.restoreAllMocks();
  window.localStorage.clear();
  setFormatLocale('en');
});

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <AppProviders>
        <Routes>
          <Route path="/doctor/pharmacy" element={<PharmacyPage />} />
          <Route path="/doctor/pharmacy/new" element={<NewPrescriptionPage />} />
          <Route path="/doctor/pharmacy/:prescriptionId" element={<PrescriptionDetailPage />} />
        </Routes>
      </AppProviders>
    </MemoryRouter>,
  );
}

function expectNoEnglish(phrases: readonly string[]) {
  const text = document.body.textContent ?? '';
  for (const phrase of phrases) expect(text, phrase).not.toContain(phrase);
}

const [RX] = MOCK_PRESCRIPTIONS;
if (RX === undefined) throw new Error('prescription seed is empty');

describe('the pharmacy in Arabic', () => {
  it('draws the list, its summary and its actions', async () => {
    renderAt('/doctor/pharmacy');
    expect((await screen.findAllByText(RX.id, undefined, LOAD)).length).toBeGreaterThan(0);

    expect(document.documentElement).toHaveAttribute('dir', 'rtl');
    expect(screen.getByText('سلامة الأدوية')).toBeInTheDocument();
    expect(screen.getByRole('searchbox', { name: 'البحث في الوصفات' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: `عرض الوصفة ${RX.id}` })).toBeInTheDocument();
    expectNoEnglish(['Medication safety', 'Prescribed by', 'Rx ID', 'High-risk', 'Filters']);
  });

  it('draws one prescription, with its status and safety sections', async () => {
    vi.spyOn(prescriptionService, 'getPrescription').mockResolvedValue({ ...RX, warnings: [] });
    renderAt(`/doctor/pharmacy/${RX.id}`);

    expect(await screen.findByRole('heading', { name: 'فحوص السلامة' }, LOAD)).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'الجرعة وطريقة الإعطاء' })).toBeInTheDocument();
    expectNoEnglish(['Safety checks', 'Dosage & administration', 'Blood type', 'remaining']);
  });

  it('says in Arabic that a failed safety check blocks signing, and offers no signature', async () => {
    const user = userEvent.setup();
    vi.spyOn(prescriptionService, 'checkSafety').mockResolvedValue({ unreadable: true });
    renderAt('/doctor/pharmacy/new?patient=PT-1002');

    await user.click(await screen.findByRole('radio', { name: /Glucophage \(Metformin\)/ }, LOAD));
    await user.click(screen.getByRole('combobox', { name: /التركيز/ }));
    await user.click(await screen.findByRole('option', { name: '500 mg' }));
    await user.click(screen.getByRole('button', { name: 'متابعة' }));
    await user.click(await screen.findByRole('combobox', { name: /عدد مرات الاستعمال/ }));
    await user.click(await screen.findByRole('option', { name: 'Twice daily' }));

    const run = screen.getByRole('button', { name: 'إجراء فحص السلامة' });
    await waitFor(() => {
      expect(run).toBeEnabled();
    });
    await user.click(run);

    expect(
      await screen.findByText(
        'فحص التداخلات غير متاح — لا يمكن توقيع هذه الوصفة الآن',
        undefined,
        LOAD,
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'توقيع وإصدار' })).not.toBeInTheDocument();
    expectNoEnglish(['cannot be signed', 'Retry check', 'Save as draft', 'Safety screen']);
  });

  it('keeps an allergy finding severe, blocking and complete', () => {
    setFormatLocale('ar');
    const subject: SafetyCheckSubject = {
      patientId: 'PT-1',
      medicationId: 'm-1',
      patientName: 'ليلى',
      allergies: ['Penicillin'],
      hasSevereAllergy: true,
      genericName: 'Amoxicillin',
      brandName: 'Amoxil',
      category: 'Antibiotics',
      strength: '500 mg',
      frequency: 'Twice daily',
      durationDays: 7,
      quantity: 14,
      isHighRisk: false,
      interactionNote: null,
      allergyClass: 'Penicillin',
      currentMedications: [],
    };
    const [finding] = screenPrescription(subject);

    expect(finding).toMatchObject({ severity: 'critical', blocking: true });
    expect(finding?.title).toBe('تعارض مع حساسية المريض — Penicillin');
    expect(withoutIsolates(finding?.detail ?? '')).toBe(
      'لدى ليلى حساسية مسجَّلة من Penicillin، مصنَّفة على أنها شديدة. ينتمي Amoxil (Amoxicillin) إلى هذه الفئة وقد يسبب تفاعلًا تحسسيًا متصالبًا. اختر دواءً آخر — لا يمكن تجاوز هذا التنبيه.',
    );
    expect(translate('ar', 'pharmacy.signBlocked.blockingWarning')).toContain('مانع');
  });
});
