import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ToastProvider } from '@/app/providers/ToastProvider';
import { patientDocumentsService } from '@/features/doctor/patients/service';
import { LocaleProvider, loadCatalogue, setFormatLocale } from '@/i18n';

import { MOCK_MEDICAL_RECORDS } from '../../model/mock-data';
import type { MedicalRecord } from '../../model/types';
import { recordService } from '../../service';

import { RecordAttachmentsSection } from './RecordAttachmentsSection';

/**
 * WEB-01: View and Download reach the stored file, or say why they cannot.
 * They once generated a PDF of the file's metadata under the file's name, so
 * these watch the anchor the browser is handed and that no blob is ever made.
 */

const seeded = MOCK_MEDICAL_RECORDS[0];
if (seeded === undefined) throw new Error('no seeded record');
const RECORD: MedicalRecord = {
  ...seeded,
  attachments: [
    {
      id: 'att-1',
      name: 'MRI knee.pdf',
      kind: 'imaging',
      sizeKb: 2048,
      uploadedBy: 'Dr. Amelia Chen',
      uploadedAt: '2026-03-04T13:45:00.000Z',
    },
  ],
};

let followed: HTMLAnchorElement[] = [];
const createObjectURL = vi.fn();

beforeEach(() => {
  followed = [];
  createObjectURL.mockReset();
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function click(
    this: HTMLAnchorElement,
  ) {
    followed.push(this);
  });
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL }));
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('in Arabic', () => {
  afterEach(() => {
    window.localStorage.clear();
    setFormatLocale('en');
    document.documentElement.removeAttribute('dir');
    document.documentElement.removeAttribute('lang');
  });

  it('names the kind of file and keeps the uploader apart from the date', async () => {
    window.localStorage.setItem('medora.locale', JSON.stringify('ar'));
    await loadCatalogue('ar');
    renderSection();
    expect(await screen.findByText('تصوير طبي')).toBeInTheDocument();
    expect(screen.queryByText('Imaging')).not.toBeInTheDocument();
    // Isolated, or the day of the date beside it moves next to the size.
    expect(screen.getByText('Dr. Amelia Chen').tagName).toBe('BDI');
  });
});

function renderSection() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <LocaleProvider>
      <QueryClientProvider client={client}>
        <ToastProvider>
          <MemoryRouter>
            <RecordAttachmentsSection record={RECORD} />
          </MemoryRouter>
        </ToastProvider>
      </QueryClientProvider>
    </LocaleProvider>,
  );
}

const view = () => screen.findByRole('button', { name: /View .*MRI knee\.pdf/ });
const download = () => screen.findByRole('button', { name: /Download .*MRI knee\.pdf/ });

describe('with file storage connected', () => {
  beforeEach(() => {
    vi.spyOn(patientDocumentsService, 'storageState').mockResolvedValue('available');
  });

  it('opens and downloads the stored file through its record', async () => {
    const resolve = vi
      .spyOn(recordService, 'resolveAttachment')
      .mockResolvedValue({ kind: 'ready', url: 'https://store.example/signed' });
    renderSection();

    await userEvent.click(await view());
    await waitFor(() => expect(followed).toHaveLength(1));
    expect(followed[0]?.href).toBe('https://store.example/signed');
    expect(followed[0]?.target).toBe('_blank');

    await userEvent.click(await download());
    await waitFor(() => expect(followed).toHaveLength(2));
    expect(followed[1]?.download).toBe('MRI knee.pdf');

    expect(resolve).toHaveBeenCalledTimes(2);
    expect(resolve).toHaveBeenCalledWith(RECORD.id, 'att-1');
    expect(createObjectURL).not.toHaveBeenCalled();
  });

  it.each([
    ['scan-pending', /has not cleared the malware scan/],
    ['not-found', /no longer on the record/],
    ['forbidden', /not allowed to open this file/],
    ['unsafe-link', /a link Medora will not open/],
    ['no-storage', /File storage is not available/],
  ] as const)('says why on %s, and hands over nothing', async (kind, words) => {
    vi.spyOn(recordService, 'resolveAttachment').mockResolvedValue({ kind });
    renderSection();
    await userEvent.click(await download());
    expect(await screen.findByText(words)).toBeInTheDocument();
    expect(followed).toHaveLength(0);
    expect(createObjectURL).not.toHaveBeenCalled();
  });

  it('says the fetch failed when the request does', async () => {
    vi.spyOn(recordService, 'resolveAttachment').mockRejectedValue(new Error('down'));
    renderSection();
    await userEvent.click(await view());
    expect(await screen.findByText(/Nothing was downloaded/)).toBeInTheDocument();
    expect(followed).toHaveLength(0);
  });
});

it('keeps the actions when only the storage check failed', async () => {
  vi.spyOn(patientDocumentsService, 'storageState').mockRejectedValue(new Error('down'));
  renderSection();
  expect(await view()).toBeInTheDocument();
});

it('lists the file and offers no action where there is no storage', async () => {
  renderSection();
  expect(await screen.findByText('Attached files cannot be opened here')).toBeInTheDocument();
  expect(screen.getByText('MRI knee.pdf')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /View|Download/ })).not.toBeInTheDocument();
});
