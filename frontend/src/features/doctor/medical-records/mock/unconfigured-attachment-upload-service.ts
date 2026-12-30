import type { AttachmentUploadService } from '../model/attachment-upload-service';

/**
 * The demo build has no file store, so it refuses rather than pretend: a row
 * for a file that reached no store would be a forged clinical document (the
 * rule `patients/mock/unconfigured-documents-service.ts` sets).
 */
export const unconfiguredAttachmentUploadService: AttachmentUploadService = {
  upload: () => Promise.resolve({ kind: 'refused', reason: 'no-storage' }),
};
