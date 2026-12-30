import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { AppProviders } from '@/app/providers';
import type * as Providers from '@/app/providers';
import { patientDocumentsService } from '@/features/doctor/patients/service';

import { attachmentUploadService } from '../attachment-upload-service';
import { __resetRecordsStore } from '../mock/mock-record-service';
import type { MedicalRecordStatus } from '../model/types';
import { recordService } from '../service';

import { MedicalRecordDetailPage } from './MedicalRecordDetailPage';

/**
 * Attaching a file to a record (API §6.7). The button appears only where the
 * upload can work; nothing is announced before the record holds the file; and
 * a refusal keeps the dialog, the kind and the file.
 */

const access = vi.hoisted(() => ({ permissions: ['records.view', 'records.edit'] }));

vi.mock('@/app/providers', async (importOriginal) => ({
  ...(await importOriginal<typeof Providers>()),
  useCan: () => (permission: string) => access.permissions.includes(permission),
}));

const LOAD = { timeout: 10_000 };
const CASE_TIMEOUT = 30_000;
const RECORD_ID = 'MR-10001';

beforeAll(() => {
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
  access.permissions = ['records.view', 'records.edit'];
});

afterEach(() => {
  vi.restoreAllMocks();
  window.localStorage.clear();
});

async function renderRecord({
  storage = 'available',
  status = 'active',
}: { storage?: 'available' | 'unconfigured'; status?: MedicalRecordStatus } = {}) {
  const storageState = vi.spyOn(patientDocumentsService, 'storageState').mockResolvedValue(storage);
  const record = { ...(await recordService.getRecord(RECORD_ID)), status };
  vi.spyOn(recordService, 'getRecord').mockResolvedValue(record);
  render(
    <MemoryRouter initialEntries={[`/doctor/medical-records/${RECORD_ID}`]}>
      <AppProviders>
        <Routes>
          <Route path="/doctor/medical-records/:recordId" element={<MedicalRecordDetailPage />} />
        </Routes>
      </AppProviders>
    </MemoryRouter>,
  );
  return { record, storageState };
}

const pdf = () => new File(['%PDF-1.7'], 'chest-xray.pdf', { type: 'application/pdf' });

async function fillDialog(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole('button', { name: 'Attach file' }, LOAD));
  const dialog = await screen.findByRole('dialog', { name: 'Attach a file to this record' });
  await user.click(within(dialog).getByRole('combobox', { name: /Kind of file/ }));
  await user.click(await screen.findByRole('option', { name: 'Imaging' }));
  await user.upload(dialog.querySelector<HTMLInputElement>('input[type="file"]')!, pdf());
  return dialog;
}

describe('Attach a file to a record', () => {
  it(
    'files the chosen file and shows it on the record',
    async () => {
      const user = userEvent.setup();
      const { record } = await renderRecord();
      const upload = vi.spyOn(attachmentUploadService, 'upload').mockResolvedValue({
        kind: 'stored',
        record: {
          ...record,
          attachments: [
            {
              id: 'new',
              name: 'chest-xray.pdf',
              kind: 'imaging',
              sizeKb: 1,
              uploadedBy: 'Doctor',
              uploadedAt: '2026-12-29T09:00:00.000Z',
            },
          ],
        },
      });

      const dialog = await fillDialog(user);
      await user.click(within(dialog).getByRole('button', { name: 'Attach' }));

      expect(await screen.findByText('chest-xray.pdf attached', undefined, LOAD)).toBeInTheDocument();
      expect(await screen.findByText('chest-xray.pdf')).toBeInTheDocument();
      expect(upload).toHaveBeenCalledWith(
        expect.objectContaining({ recordId: RECORD_ID, kind: 'imaging' }),
      );
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    },
    CASE_TIMEOUT,
  );

  it(
    'asks for the kind and the file before sending anything',
    async () => {
      const user = userEvent.setup();
      await renderRecord();
      const upload = vi.spyOn(attachmentUploadService, 'upload');

      await user.click(await screen.findByRole('button', { name: 'Attach file' }, LOAD));
      const dialog = await screen.findByRole('dialog');
      await user.click(within(dialog).getByRole('button', { name: 'Attach' }));

      expect(within(dialog).getByText('Choose what kind of file this is')).toBeInTheDocument();
      expect(within(dialog).getByText('Choose a file to attach')).toBeInTheDocument();
      expect(upload).not.toHaveBeenCalled();
    },
    CASE_TIMEOUT,
  );

  it(
    'keeps the dialog and the file when the server refuses, with its reason',
    async () => {
      const user = userEvent.setup();
      await renderRecord();
      vi.spyOn(attachmentUploadService, 'upload').mockResolvedValue({
        kind: 'refused',
        reason: 'file',
        detail: 'Keep a record attachment under 25 MB',
      });

      const dialog = await fillDialog(user);
      await user.click(within(dialog).getByRole('button', { name: 'Attach' }));

      expect(await within(dialog).findByText('The file was not attached')).toBeInTheDocument();
      expect(within(dialog).getByText('Keep a record attachment under 25 MB')).toBeInTheDocument();
      expect(within(dialog).getByText('chest-xray.pdf')).toBeInTheDocument();
      expect(screen.queryByText('chest-xray.pdf attached')).not.toBeInTheDocument();
    },
    CASE_TIMEOUT,
  );

  it(
    'does not claim the file was not attached when the answer was lost',
    async () => {
      const user = userEvent.setup();
      await renderRecord();
      vi.spyOn(attachmentUploadService, 'upload').mockRejectedValue(
        Object.assign(new Error('lost'), { kind: 'network' }),
      );

      const dialog = await fillDialog(user);
      await user.click(within(dialog).getByRole('button', { name: 'Attach' }));

      expect(await within(dialog).findByRole('alert')).toBeInTheDocument();
      expect(within(dialog).queryByText('The file was not attached')).not.toBeInTheDocument();
    },
    CASE_TIMEOUT,
  );

  it.each([
    ['no file store is connected', { storage: 'unconfigured' as const }, true],
    ['the record is completed', { status: 'completed' as const }, true],
    ['the record is archived', { status: 'archived' as const }, true],
    ['the user cannot edit records', {}, false],
  ])(
    'is not offered when %s',
    async (_case, options, canEdit) => {
      if (!canEdit) access.permissions = ['records.view'];
      const { storageState } = await renderRecord(options);
      await screen.findByRole('button', { name: 'More record actions' }, LOAD);
      await waitFor(() => expect(storageState).toHaveBeenCalled());
      expect(screen.queryByRole('button', { name: 'Attach file' })).not.toBeInTheDocument();
    },
    CASE_TIMEOUT,
  );
});
