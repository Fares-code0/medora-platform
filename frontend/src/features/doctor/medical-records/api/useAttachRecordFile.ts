import { useMutation, useQueryClient } from '@tanstack/react-query';

import { useCan } from '@/app/providers';
import { useDocumentStorage } from '@/features/doctor/patients/api/usePatientDocumentAccess';

import { attachmentUploadService } from '../attachment-upload-service';
import type {
  AttachmentUploadOutcome,
  AttachRecordFileInput,
} from '../model/attachment-upload-service';
import type { MedicalRecord } from '../model/types';

import { medicalRecordKeys } from './keys';

/**
 * Whether a file can be attached to this record now: the capability the route
 * requires, a status the server still edits (`assertEditable`), and a file
 * store to hold the bytes.
 */
export function useCanAttachRecordFile(record: MedicalRecord | undefined): boolean {
  const can = useCan();
  const storage = useDocumentStorage();
  return (
    can('records.edit') &&
    (record?.status === 'draft' || record?.status === 'active') &&
    storage.data === 'available'
  );
}

/** Pessimistic, like every write here: the record shown is the server's answer. */
export function useAttachRecordFileMutation() {
  const queryClient = useQueryClient();
  return useMutation<AttachmentUploadOutcome, Error, AttachRecordFileInput>({
    mutationFn: (input) => attachmentUploadService.upload(input),
    onSuccess: (outcome, { recordId }) => {
      if (outcome.kind === 'stored') {
        queryClient.setQueryData(medicalRecordKeys.detail(recordId), outcome.record);
        void queryClient.invalidateQueries({ queryKey: medicalRecordKeys.lists() });
      } else if (outcome.reason === 'not-editable') {
        void queryClient.invalidateQueries({ queryKey: medicalRecordKeys.detail(recordId) });
      }
    },
    // An unknown outcome: re-read the record, so a file that did land is seen.
    onError: (_error, { recordId }) => {
      void queryClient.invalidateQueries({ queryKey: medicalRecordKeys.detail(recordId) });
    },
  });
}
