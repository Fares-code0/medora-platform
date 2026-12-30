import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { RouterProvider, createMemoryRouter } from 'react-router-dom';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { AppProviders } from '@/app/providers';
import { VISIT_TYPES } from '@/features/doctor/appointments/model/types';
import { VISIT_TYPE_LABEL_KEYS } from '@/features/shared-domain/visit-types';
import { loadCatalogue, setFormatLocale, translate, withoutIsolates } from '@/i18n';
import { setPreference } from '@/services/preferences';

import { __resetRecordsStore } from './mock/mock-record-service';
import {
  emptyDraft,
  isDraftComplete,
  withDiagnosisAdded,
  type CompleteRecordDraft,
} from './model/authoring';
import { inline, visitTypeLabel } from './model/localize';
import {
  RECORD_ATTACHMENT_KIND_META,
  RECORD_VISIT_TYPES,
} from './model/types';
import { MedicalRecordDetailPage } from './pages/MedicalRecordDetailPage';
import { MedicalRecordsPage } from './pages/MedicalRecordsPage';
import { NewMedicalRecordPage } from './pages/NewMedicalRecordPage';
import { recordService } from './service';

/** Medical records in Arabic (WEB-05): the copy is translated, the data is not. */

const LOAD = { timeout: 10_000 };
const CASE_TIMEOUT = 30_000;

beforeAll(async () => {
  await loadCatalogue('ar');
  const proto = window.HTMLDialogElement.prototype as unknown as Record<string, unknown>;
  proto['showModal'] = function showModal(this: HTMLDialogElement) {
    this.open = true;
  };
  proto['close'] = function close(this: HTMLDialogElement) {
    this.open = false;
  };
});

beforeEach(() => {
  __resetRecordsStore();
  setPreference('locale', 'ar');
});

afterEach(() => {
  vi.restoreAllMocks();
  window.localStorage.clear();
  setFormatLocale('en');
});

function draft(): CompleteRecordDraft {
  const value = {
    ...emptyDraft('draft-1', '2026-08-01T09:00:00.000Z'),
    patient: {
      id: 'PT-1001',
      name: 'Khaled Nassar',
      mrn: '4468-12',
      age: 52,
      gender: 'male' as const,
      bloodType: 'O+' as const,
      phone: '01000000000',
    },
    visit: { visitDate: '2026-08-01', visitType: 'Follow-up', department: 'General Medicine' },
    chiefComplaint: 'Routine review',
    historyOfPresentIllness: 'Stable since the last visit.',
    physicalExamination: 'No new findings.',
    diagnoses: withDiagnosisAdded([], 'I10'),
    note: { title: 'Consultation note', body: 'Reviewed; plan unchanged.' },
  };
  if (!isDraftComplete(value)) throw new Error('fixture is not complete');
  return value;
}

function renderAt(path: string) {
  const router = createMemoryRouter(
    [
      { path: '/doctor/medical-records', element: <MedicalRecordsPage /> },
      { path: '/doctor/medical-records/new', element: <NewMedicalRecordPage /> },
      { path: '/doctor/medical-records/:recordId', element: <MedicalRecordDetailPage /> },
    ],
    { initialEntries: [path] },
  );
  return render(
    <AppProviders>
      <RouterProvider router={router} />
    </AppProviders>,
  );
}

const expectNoEnglish = (...texts: readonly string[]) => {
  for (const text of texts) expect(screen.queryAllByText(text), text).toHaveLength(0);
};

describe('medical records in Arabic', () => {
  it('lists the records with Arabic headings, badges and chips', async () => {
    const created = await recordService.createRecord(draft(), 'Doctor');
    vi.spyOn(recordService, 'listRecords').mockResolvedValue([created]);
    renderAt('/doctor/medical-records?status=draft&visitType=Follow-up');

    expect((await screen.findAllByText('Khaled Nassar', undefined, LOAD)).length).toBeGreaterThan(0);
    expect(screen.getByRole('heading', { level: 1, name: 'السجلات الطبية' })).toBeInTheDocument();
    expect(screen.getAllByText('مسودة').length).toBeGreaterThan(0);
    expect(screen.getByText('الحالة: مسودة')).toBeInTheDocument();
    expect(screen.getByText('النوع: متابعة')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'سجل جديد' })).toBeInTheDocument();
    expectNoEnglish('Medical Records', 'Draft', 'New record', 'Total records', 'Diagnosis');
  }, CASE_TIMEOUT);

  it('opens a record and says in full, in Arabic, that signing cannot be undone', async () => {
    const user = userEvent.setup();
    const created = await recordService.createRecord(draft(), 'Doctor');
    renderAt(`/doctor/medical-records/${created.id}`);

    expect(
      await screen.findByRole('heading', { name: 'الملاحظات السريرية' }, LOAD),
    ).toBeInTheDocument();
    expect(screen.getByText('لم تُسجَّل علامات حيوية لهذه الزيارة.')).toBeInTheDocument();
    // What the clinician wrote is data.
    expect(screen.getByText('Routine review')).toBeInTheDocument();
    expectNoEnglish('Clinical notes', 'Chief complaint', 'Unsigned', 'Visit information');

    await user.click(screen.getByRole('button', { name: /توقيع الملاحظة/ }));
    const dialog = await screen.findByRole('alertdialog', undefined, LOAD);
    expect(within(dialog).getByText('التوقيع لا يمكن التراجع عنه')).toBeInTheDocument();
    expect(within(dialog).getByText(/لا يمكن تعديلها أبدًا/)).toBeInTheDocument();
    expect(within(dialog).getByText('Reviewed; plan unchanged.')).toBeInTheDocument();
    expect(within(dialog).queryByText('Signing is not reversible')).not.toBeInTheDocument();
  }, CASE_TIMEOUT);

  it('walks into authoring in Arabic and names what is missing', async () => {
    const user = userEvent.setup();
    renderAt('/doctor/medical-records/new');

    expect(await screen.findByRole('heading', { name: 'المريض' }, LOAD)).toBeInTheDocument();
    await screen.findByRole('searchbox', { name: 'ابحث عن مريض' }, LOAD);
    await user.click(screen.getByRole('button', { name: 'متابعة' }));
    expect(screen.getByText('اختر المريض صاحب هذه الزيارة.')).toBeInTheDocument();
    expectNoEnglish('New medical record', 'Encounter', 'Continue', 'Save as draft');
  }, CASE_TIMEOUT);
});

describe('the records vocabularies', () => {
  it('render the same English from `label` and `labelKey`', () => {
    for (const meta of Object.values(RECORD_ATTACHMENT_KIND_META)) {
      expect(translate('en', meta.labelKey)).toBe(meta.label);
    }
    // Every visit type the form offers has a label, and its English is the stored value.
    for (const type of [...RECORD_VISIT_TYPES, ...VISIT_TYPES]) {
      expect(VISIT_TYPE_LABEL_KEYS).toHaveProperty([type]);
      expect(visitTypeLabel((key, params) => translate('en', key, params), type)).toBe(type);
    }
  });

  it('shows a visit type outside the vocabulary as it was sent', () => {
    expect(visitTypeLabel((key) => translate('ar', key), 'Home visit')).toBe('Home visit');
  });

  it('isolates a value in a right-to-left sentence only', () => {
    setFormatLocale('en');
    expect(inline('4468-12')).toBe('4468-12');
    setFormatLocale('ar');
    expect(inline('4468-12')).not.toBe('4468-12');
    expect(withoutIsolates(inline('4468-12'))).toBe('4468-12');
  });
});
