import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { AppProviders } from '@/app/providers';
import { MOCK_LAB_TESTS } from '@/features/shared-domain/lab-studies';
import {
  ATTACH_BLOCKED_META,
  __resetRecordAttachments,
} from '@/features/shared-domain/record-attachments';
import { loadCatalogue, setFormatLocale, translate, withoutIsolates } from '@/i18n';
import { setPreference } from '@/services/preferences';

import { LabAttachmentsSection } from '../components/detail/LabAttachmentsSection';
import { __resetLabsStore } from '../mock/mock-lab-service';
import { ATTACH_BLOCKED_KEYS } from '../model/refusal';
import { LAB_REVIEW_META, criticalResults, criticalUnreviewedCount } from '../model/review';
import {
  LAB_CATEGORY_KEYS,
  LAB_SPECIMEN_CONDITION_KEYS,
  LAB_SPECIMEN_TYPE_KEYS,
} from '../model/types';


import { LabDetailPage } from './LabDetailPage';
import { LabsPage } from './LabsPage';
import { NewLabOrderPage } from './NewLabOrderPage';

/** The laboratory screens in Arabic (WEB-05): the copy is translated, the data is not. */

const LOAD = { timeout: 10_000 };
const CASE_TIMEOUT = 20_000;

const CRITICAL = MOCK_LAB_TESTS.find(
  (test) => test.status === 'completed' && test.review === null && criticalResults(test).length > 0,
);
if (CRITICAL === undefined) throw new Error('no unreviewed critical result in the corpus');

beforeAll(async () => {
  const proto = window.HTMLDialogElement.prototype as unknown as Record<string, unknown>;
  proto['showModal'] = function showModal(this: HTMLDialogElement) {
    this.open = true;
  };
  proto['close'] = function close(this: HTMLDialogElement) {
    this.open = false;
  };
  await loadCatalogue('ar');
});

beforeEach(() => {
  __resetLabsStore();
  __resetRecordAttachments();
  setPreference('locale', 'ar');
});

afterEach(() => {
  setPreference('locale', 'en');
  setFormatLocale('en');
});

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <AppProviders>
        <Routes>
          <Route path="/doctor/labs" element={<LabsPage />} />
          <Route path="/doctor/labs/new" element={<NewLabOrderPage />} />
          <Route path="/doctor/labs/:labId" element={<LabDetailPage />} />
        </Routes>
      </AppProviders>
    </MemoryRouter>,
  );
}

describe('the laboratory screens in Arabic', () => {
  it('renders the worklist', async () => {
    renderAt('/doctor/labs?tab=all&flag=critical');

    expect(await screen.findByText(
        `نتائج حرجة لم تُراجَع: ${String(criticalUnreviewedCount(MOCK_LAB_TESTS))}`,
        undefined,
        LOAD,
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: 'المختبر' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /كل النتائج/ })).toBeInTheDocument();
    expect(screen.getByText('المؤشر: قيمة حرجة')).toBeInTheDocument();
    expect(screen.getAllByText('حرجة — راجِعها').length).toBeGreaterThan(0);
    for (const english of [/Critical/, /^Inbox/, /^All results/, /^Laboratory/, /days? ago|Yesterday/]) {
      expect(screen.queryByText(english)).not.toBeInTheDocument();
    }
    // Data stays as it was recorded.
    expect(screen.getAllByText(CRITICAL.patient.name).length).toBeGreaterThan(0);
  }, CASE_TIMEOUT);

  it('keeps the critical-value gate whole on the result page', async () => {
    const user = userEvent.setup();
    const { container } = renderAt(`/doctor/labs/${CRITICAL.id}`);

    await user.click(await screen.findByRole('button', { name: 'تسجيل المراجعة' }, LOAD));
    const dialog = await screen.findByRole('alertdialog', { name: 'الإقرار وتسجيل المراجعة' });

    expect(within(dialog).getByText(/المراجعة إلزامية هنا/)).toBeInTheDocument();
    expect(
      within(dialog).getByText('أقِرّ بكل القيم الحرجة قبل تسجيل المراجعة.'),
    ).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'إقرار وتسجيل المراجعة' })).toBeDisabled();

    const text = withoutIsolates(container.textContent ?? '');
    expect(text).toContain(`رقم الملف الطبي ${CRITICAL.patient.mrn}`);
    expect(text).not.toMatch(/Mark reviewed|Awaiting review|Reference range|Critical values acknowledged|Critical high|Specimen information/);
  }, CASE_TIMEOUT);

  it('renders the order form', async () => {
    renderAt('/doctor/labs/new');

    expect(
      await screen.findByRole('heading', { level: 1, name: 'طلب فحوصات مخبرية' }, LOAD),
    ).toBeInTheDocument();
    expect(screen.getByText('لمن تُجرى الفحوصات')).toBeInTheDocument();
    expect(screen.queryByText('Order lab work')).not.toBeInTheDocument();
    expect(screen.queryByText('Continue')).not.toBeInTheDocument();
  }, CASE_TIMEOUT);
});

describe('the files on an order, in Arabic', () => {
  it('names the section, its actions and its empty state', () => {
    const { rerender } = render(
      <AppProviders>
        <LabAttachmentsSection
          test={{
            ...CRITICAL,
            attachments: [
              {
                id: 'a1',
                name: 'panel.pdf',
                kind: 'report',
                sizeKb: 12,
                uploadedBy: 'Dr. Amelia Chen',
                uploadedAt: '2026-03-04T13:45:00.000Z',
              },
            ],
          }}
        />
      </AppProviders>,
    );
    expect(screen.getByRole('heading', { name: 'المرفقات' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /عرض/ })).toBeInTheDocument();
    // Isolated, or the day of the date beside it moves next to the size.
    expect(screen.getByText('Dr. Amelia Chen').tagName).toBe('BDI');
    expect(screen.getByRole('button', { name: /تنزيل.*panel\.pdf/ })).toBeInTheDocument();
    rerender(
      <AppProviders>
        <LabAttachmentsSection test={{ ...CRITICAL, attachments: [] }} />
      </AppProviders>,
    );
    expect(screen.getByText('لا توجد ملفات مرفقة بهذا الطلب.')).toBeInTheDocument();
  });
});

describe('the laboratory label maps', () => {
  it('render in English the word the data and the exports carry', () => {
    for (const keys of [LAB_CATEGORY_KEYS, LAB_SPECIMEN_TYPE_KEYS, LAB_SPECIMEN_CONDITION_KEYS]) {
      for (const [value, key] of Object.entries(keys)) expect(translate('en', key)).toBe(value);
    }
    for (const meta of Object.values(LAB_REVIEW_META)) {
      expect(translate('en', meta.labelKey)).toBe(meta.label);
    }
    for (const reason of Object.keys(ATTACH_BLOCKED_KEYS) as (keyof typeof ATTACH_BLOCKED_KEYS)[]) {
      expect(translate('en', ATTACH_BLOCKED_KEYS[reason])).toBe(ATTACH_BLOCKED_META[reason]);
    }
  });
});
