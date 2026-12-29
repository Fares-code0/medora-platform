import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type * as Providers from '@/app/providers';
import { DATA_ERROR_FIELD_LABEL } from '@/features/shared-domain/data-error-reports';
import { MOCK_PATIENTS } from '@/features/shared-domain/patient-identity';
import { LocaleProvider, loadCatalogue, setFormatLocale, translate } from '@/i18n';

import { AllergiesTab } from './components/profile/AllergiesTab';
import { DATA_ERROR_FIELD_LABEL_KEY } from './model/data-error-labels';
import { EMPTY_FILTERS, toActiveFilterChips } from './model/filters';
import { DOCUMENT_STORAGE_UNAVAILABLE } from './model/patient-documents-service';
import { ALLERGY_SEVERITY_META, type AllergyRecord } from './model/profile-types';
import { EMPTY_VITALS, vitalsIssues } from './model/vitals';
import { NewPatientPage } from './pages/NewPatientPage';
import { PatientProfilePage } from './pages/PatientProfilePage';
import { PatientsPage } from './pages/PatientsPage';

/** The patients area in Arabic (WEB-05): list, registration and profile. */

vi.mock('@/app/providers', async (importOriginal) => {
  const actual: typeof Providers = await importOriginal();
  return {
    ...actual,
    useDoctorProfile: () => ({ profile: actual.DEFAULT_DOCTOR_PROFILE }),
    useToast: () => ({ toast: vi.fn() }),
    useAuth: () => ({ user: { id: 'u-1', name: 'Dr. Test' } }),
  };
});

const PATIENT = MOCK_PATIENTS[0];
if (PATIENT === undefined) throw new Error('roster is empty');

beforeEach(async () => {
  window.localStorage.setItem('medora.locale', JSON.stringify('ar'));
  await loadCatalogue('ar');
});

afterEach(() => {
  window.localStorage.clear();
  setFormatLocale('en');
  document.documentElement.removeAttribute('dir');
  document.documentElement.removeAttribute('lang');
});

function renderAt(path: string) {
  return render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <LocaleProvider>
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route path="/doctor/patients" element={<PatientsPage />} />
            <Route path="/doctor/patients/new" element={<NewPatientPage />} />
            <Route path="/doctor/patients/:patientId" element={<PatientProfilePage />} />
          </Routes>
        </MemoryRouter>
      </LocaleProvider>
    </QueryClientProvider>,
  );
}

describe('patients in Arabic', () => {
  it('renders the list, its summary and its filters', async () => {
    renderAt('/doctor/patients?gender=female&lastVisit=7d');

    expect(await screen.findByRole('heading', { level: 1, name: 'المرضى' })).toBeInTheDocument();
    expect(screen.getByText('إجمالي المرضى')).toBeInTheDocument();
    expect(screen.getByText('الجنس: أنثى')).toBeInTheDocument();
    expect(screen.getByText('آخر زيارة: خلال 7 أيام')).toBeInTheDocument();
    for (const english of ['Patients', 'Total patients', 'Gender: Female', 'Add patient']) {
      expect(screen.queryByText(english), english).not.toBeInTheDocument();
    }
  });

  it('renders the registration form and its validation', async () => {
    const user = userEvent.setup();
    renderAt('/doctor/patients/new');

    await user.click(await screen.findByRole('button', { name: 'إضافة مريض' }));

    expect(screen.getByText('أدخل الاسم الكامل')).toBeInTheDocument();
    expect(screen.getByText('أدخل رقم هاتف صالحًا')).toBeInTheDocument();
    expect(screen.queryByText('Enter the full name')).not.toBeInTheDocument();
  });

  it('renders the profile header, tabs and overview', async () => {
    renderAt(`/doctor/patients/${PATIENT.id}`);

    const tabs = await screen.findByRole('tablist', { name: 'أقسام سجل المريض' });
    expect(within(tabs).getByRole('tab', { name: /التاريخ المرضي/ })).toBeInTheDocument();
    expect(screen.getByText('العلامات الحيوية')).toBeInTheDocument();
    expect(screen.getByText(/وليس تاريخ المريض لدى جهات رعاية أخرى/)).toBeInTheDocument();
    for (const english of ['Vital signs', 'Medical history', 'Schedule appointment']) {
      expect(screen.queryByText(english), english).not.toBeInTheDocument();
    }
    // Words run right to left; each identifier stays its own left-to-right run.
    expect(screen.getAllByText(PATIENT.mrn)[0]?.closest('[dir]')).toHaveAttribute('dir', 'ltr');
  });

  it('keeps the severe-allergy alert explicit and undismissible', async () => {
    const allergy: AllergyRecord = {
      id: 'a1',
      allergen: 'Penicillin',
      severity: 'severe',
      reaction: 'Anaphylaxis',
      notes: null,
      recordedAt: '2026-01-05T09:00:00Z',
    };
    render(
      <LocaleProvider>
        <AllergiesTab allergies={[allergy]} />
      </LocaleProvider>,
    );

    await waitFor(() => expect(screen.getByText('حساسية شديدة: Penicillin')).toBeInTheDocument());
    expect(screen.getByText(/لا يمكن إخفاء هذا التنبيه/)).toBeInTheDocument();
    expect(screen.queryByText(/cannot be dismissed/)).not.toBeInTheDocument();
  });

  it('words chips and vitals issues through the translator it is given', () => {
    const ar = (...args: Parameters<typeof translate> extends [unknown, ...infer R] ? R : never) =>
      translate('ar', ...args);
    expect(
      toActiveFilterChips({ ...EMPTY_FILTERS, allergy: 'severe' }, ar).map((chip) => chip.label),
    ).toEqual(['الحساسية: حساسية شديدة']);
    expect(vitalsIssues({ ...EMPTY_VITALS, heartRate: 74.5 }, ar).heartRate).toBe(
      'أدخل عددًا صحيحًا',
    );
  });
});

describe('English held in two places renders the same', () => {
  it('allergy severities (the PDF export prints `label`)', () => {
    for (const meta of Object.values(ALLERGY_SEVERITY_META)) {
      expect(translate('en', meta.labelKey)).toBe(meta.label);
    }
  });

  it('data-error fields (the administrators’ queue prints the shared label)', () => {
    for (const [field, key] of Object.entries(DATA_ERROR_FIELD_LABEL_KEY)) {
      expect(translate('en', key)).toBe(
        DATA_ERROR_FIELD_LABEL[field as keyof typeof DATA_ERROR_FIELD_LABEL],
      );
    }
  });

  it('the storage notice opens with the documents port’s own words', () => {
    expect(translate('en', 'patients.documents.unavailableBody')).toContain(
      translate('en', DOCUMENT_STORAGE_UNAVAILABLE),
    );
  });
});
