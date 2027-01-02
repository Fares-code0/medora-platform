import { apiClient, UPLOAD_TIMEOUT_MS } from '@/api/client';
import { discardRefusedUpload } from '@/api/discard-upload';
import { asRecord, readData, readString } from '@/api/http';
import { writeOutcomeUnknown } from '@/api/write-refusal';
import { isApiError } from '@/types/api';

import type {
  AttachmentUploadOutcome,
  AttachmentUploadRefusal,
  AttachmentUploadService,
} from '../model/attachment-upload-service';

import { toRecord } from './http-record-service';

/**
 * Attaching a file to a record over HTTP: `POST /files` (multipart, kind
 * `record_attachment`), then `POST /medical-records/{id}/attachments`
 * `{ fileId, kind }`, which answers the updated record.
 *
 * The type and size rules are the server's (`file-policy.ts`), so its 422
 * words are passed on and nothing is pre-checked here. A file stored but refused
 * by the record is discarded, because the server's orphan sweep (M25.5) collects
 * only files already deleted. When it is not known whether it was filed, it
 * stays: it may be on the record.
 */

function refused(reason: AttachmentUploadRefusal, detail?: string): AttachmentUploadOutcome {
  return { kind: 'refused', reason, ...(detail === undefined ? {} : { detail }) };
}

async function storeFile(file: File): Promise<string | AttachmentUploadOutcome> {
  const form = new FormData();
  // The kind first: the server reads text parts that precede the file.
  form.append('kind', 'record_attachment');
  form.append('file', file, file.name);
  const what = 'uploaded file';
  try {
    const body = await apiClient.post('/files', form, { timeoutMs: UPLOAD_TIMEOUT_MS });
    return readString(asRecord(readData(body, what), what), 'id', what);
  } catch (error) {
    if (!isApiError(error)) throw error;
    if (error.kind === 'validation') {
      return refused('file', error.fieldErrors['file']?.[0]);
    }
    if (error.kind === 'server' && error.ref === 'HTTP-413') return refused('too-large');
    if (
      error.code === 'service_unavailable' ||
      (error.kind === 'server' && error.ref === 'HTTP-503')
    ) {
      return refused('no-storage');
    }
    // Whatever became of the bytes, no record was asked to hold them.
    if (writeOutcomeUnknown(error)) return refused('not-uploaded');
    throw error;
  }
}

export const httpAttachmentUploadService: AttachmentUploadService = {
  async upload({ recordId, file, kind }) {
    const stored = await storeFile(file);
    if (typeof stored !== 'string') return stored;

    try {
      const body = await apiClient.post(
        `/medical-records/${encodeURIComponent(recordId)}/attachments`,
        { fileId: stored, kind },
      );
      return { kind: 'stored', record: toRecord(readData(body, 'medical record')) };
    } catch (error) {
      await discardRefusedUpload(stored, error);
      if (!isApiError(error)) throw error;
      if (error.code === 'record_not_editable') return refused('not-editable');
      if (error.kind === 'not_found') return refused('not-found');
      if (error.kind === 'validation') return refused('not-filed');
      throw error;
    }
  },
};
