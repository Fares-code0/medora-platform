import type { MedicalRecord, RecordAttachmentKind } from './types';

/**
 * Filing an uploaded document on a record (API §6.7).
 *
 * A port of its own rather than a method on `RecordService`: it needs a file
 * store as well as the records API, and the demo build has none. Whether a
 * store is connected is the documents port's question
 * (`patientDocumentsService.storageState`), not asked again here.
 */
export interface AttachmentUploadService {
  /**
   * Resolves with the updated record, or with the reason nothing was filed.
   * Rejects when the outcome is unknown or the refusal is not about the file
   * (an ended session, a rate limit): `api/write-refusal.ts` words those.
   */
  upload(input: AttachRecordFileInput): Promise<AttachmentUploadOutcome>;
}

export interface AttachRecordFileInput {
  readonly recordId: string;
  readonly file: File;
  readonly kind: RecordAttachmentKind;
}

export type AttachmentUploadRefusal =
  /** The server refused the file's type or size; `detail` carries its words. */
  | 'file'
  /** 413: larger than the server reads at all. */
  | 'too-large'
  /** No file store is connected. */
  | 'no-storage'
  /** The bytes did not arrive, so the record is certainly unchanged. */
  | 'not-uploaded'
  /** The record was completed or archived in the meantime. */
  | 'not-editable'
  /** No such record, or not in the caller's care scope. */
  | 'not-found'
  /** Stored, but the record refused to take it. */
  | 'not-filed';

export type AttachmentUploadOutcome =
  | { readonly kind: 'stored'; readonly record: MedicalRecord }
  | {
      readonly kind: 'refused';
      readonly reason: AttachmentUploadRefusal;
      readonly detail?: string;
    };

/** What `POST /files` accepts for `record_attachment` (`file-policy.ts`): a hint for the file picker only. */
export const RECORD_ATTACHMENT_ACCEPT = 'application/pdf,image/jpeg,image/png,image/webp';
