import { afterEach, describe, expect, it, vi } from 'vitest';

import { envelope, json, stubApi } from '@/test/api-stub';

import { httpAttachmentUploadService } from './http-attachment-upload-service';

/**
 * Filing an uploaded document on a record (API §6.7 and §17.1). Bodies and
 * refusals are transcribed from `files.controller.ts`, `file-policy.ts` and
 * `record.service.ts#attachFile`. Not run against a live API.
 */

afterEach(() => {
  vi.unstubAllGlobals();
});

const FILE_ID = 'f9a8b7c6-0000-4000-8000-000000000003';
const RECORD_ID = 'MR-10001';
const LINK = `POST /medical-records/${RECORD_ID}/attachments`;

const RECORD_VIEW = {
  id: RECORD_ID,
  patient: {
    id: 'PT-1001',
    name: 'Khaled Nassar',
    mrn: 'MRN-1',
    age: 52,
    gender: 'male',
    bloodType: 'O+',
    phone: '01000000000',
  },
  visitDate: '2026-08-01T00:00:00.000Z',
  visitType: 'Follow-up',
  department: 'General Medicine',
  doctor: 'Dr. Amelia Chen',
  status: 'active',
  priority: 'normal',
  diagnoses: [],
  chiefComplaint: 'Routine review',
  followUpDate: null,
  createdAt: '2026-08-01T09:00:00.000Z',
  updatedAt: '2026-08-01T09:00:00.000Z',
  historyOfPresentIllness: 'Stable.',
  physicalExamination: 'No new findings.',
  vitals: null,
  treatmentPlan: [],
  medications: [],
  allergies: [],
  notes: [],
  attachments: [
    {
      id: 'a1',
      name: 'scan.pdf',
      kind: 'imaging',
      sizeKb: 1,
      uploadedBy: 'Dr. Amelia Chen',
      uploadedAt: '2026-08-02T09:00:00.000Z',
    },
  ],
  timeline: [],
};

const input = () => ({
  recordId: RECORD_ID,
  file: new File(['%PDF-1.7'], 'scan.pdf', { type: 'application/pdf' }),
  kind: 'imaging' as const,
});

const refused = (status: number, code: string, fieldErrors?: Record<string, string[]>) =>
  json({ message: 'refused', code, ...(fieldErrors ? { fieldErrors } : {}) }, status);

describe('attaching a file to a record', () => {
  it('stores the file as a record attachment, then files it on the record', async () => {
    const { requests } = stubApi({
      'POST /files': () => envelope({ id: FILE_ID }),
      [LINK]: () => envelope(RECORD_VIEW),
    });

    const outcome = await httpAttachmentUploadService.upload(input());

    expect(outcome.kind).toBe('stored');
    expect(outcome.kind === 'stored' && outcome.record.attachments[0]?.name).toBe('scan.pdf');
    const form = requests[0]?.body as FormData;
    expect([...form.keys()]).toEqual(['kind', 'file']);
    expect(form.get('kind')).toBe('record_attachment');
    expect(requests[1]?.body).toEqual({ fileId: FILE_ID, kind: 'imaging' });
  });

  it('repeats the server’s own words when it refuses the file, and files nothing', async () => {
    const words = 'Keep a record attachment under 25 MB';
    const { requests } = stubApi({
      'POST /files': () => refused(422, 'validation_failed', { file: [words] }),
    });

    await expect(httpAttachmentUploadService.upload(input())).resolves.toEqual({
      kind: 'refused',
      reason: 'file',
      detail: words,
    });
    expect(requests).toHaveLength(1);
  });

  it('names a file too large for the server to read', async () => {
    stubApi({ 'POST /files': () => new Response('', { status: 413 }) });
    await expect(httpAttachmentUploadService.upload(input())).resolves.toEqual({
      kind: 'refused',
      reason: 'too-large',
    });
  });

  it('knows the record is unchanged when the bytes never arrived', async () => {
    stubApi({});
    await expect(httpAttachmentUploadService.upload(input())).resolves.toEqual({
      kind: 'refused',
      reason: 'not-uploaded',
    });
  });

  it('says there is no file store on a 503', async () => {
    stubApi({ 'POST /files': () => refused(503, 'service_unavailable') });
    await expect(httpAttachmentUploadService.upload(input())).resolves.toEqual({
      kind: 'refused',
      reason: 'no-storage',
    });
  });

  it.each([
    [409, 'record_not_editable', 'not-editable'],
    [404, 'not_found', 'not-found'],
    [422, 'validation_failed', 'not-filed'],
  ])('reports a stored file the record refused (%i %s)', async (status, code, reason) => {
    stubApi({
      'POST /files': () => envelope({ id: FILE_ID }),
      [LINK]: () => refused(status, code),
    });
    await expect(httpAttachmentUploadService.upload(input())).resolves.toEqual({
      kind: 'refused',
      reason,
    });
  });

  it('leaves a lost answer to the filing step unknown', async () => {
    stubApi({ 'POST /files': () => envelope({ id: FILE_ID }) });
    await expect(httpAttachmentUploadService.upload(input())).rejects.toMatchObject({
      kind: 'network',
    });
  });

  /** Uploads, with the filing step answering as given, and says whether the file was discarded. */
  async function fileWith(link: () => unknown) {
    const { requests } = stubApi({
      'POST /files': () => envelope({ id: FILE_ID }),
      [LINK]: link,
      [`DELETE /files/${FILE_ID}`]: () => json(null, 200),
    });
    await httpAttachmentUploadService.upload(input()).catch(() => undefined);
    return requests.some((request) => request.method === 'DELETE');
  }

  it.each([
    [422, 'validation_failed'],
    [409, 'record_not_editable'],
  ])('discards the upload the record refused (%i %s)', async (status, code) => {
    expect(await fileWith(() => refused(status, code))).toBe(true);
  });

  it.each([
    // The record is read back after filing, so these can follow a filed upload.
    ['access ended', () => refused(404, 'not_found')],
    ['the grant ended', () => refused(403, 'forbidden')],
    ['it is already filed', () => refused(409, 'attachment_already_linked')],
    ['the API failed', () => json({ message: 'boom', ref: 'ERR-1' }, 500)],
    ['a gateway answered', () => new Response('Bad gateway', { status: 502 })],
    ['the answer cannot be read', () => json(envelope({ id: RECORD_ID }), 201)],
    [
      'the connection was lost',
      () => {
        throw new TypeError('Failed to fetch');
      },
    ],
  ])('keeps the upload when %s: it may be on the record', async (_case, link) => {
    expect(await fileWith(link)).toBe(false);
  });
});
