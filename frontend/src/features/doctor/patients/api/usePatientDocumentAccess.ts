import { useCallback, useState } from 'react';

import { useQuery, useQueryClient } from '@tanstack/react-query';

import { createKeyFactory } from '@/api/query-keys';
import { followSignedUrl } from '@/api/signed-url';
import { writeRefusal } from '@/api/write-refusal';
import { useToast } from '@/app/providers';
import { isolate, useT, type TranslateFn } from '@/i18n';

import {
  DOCUMENT_SCAN_MESSAGE,
  type DocumentStorageState,
  type ResolvedDocument,
  type UploadDocumentInput,
} from '../model/patient-documents-service';
import type { PatientDocument } from '../model/profile-types';
import { patientDocumentsService } from '../service';

import { patientKeys } from './usePatientsQuery';

/**
 * Reading a stored patient document (D-04).
 *
 * Two questions, deliberately separate. **Is there a document service at
 * all** is asked once and drives whether the tab offers actions; **give me
 * this file** is asked per click and drives what happens. Collapsing them
 * into one per-click call would put the answer "there is no storage in this
 * build" behind a button press, which is the shape of failure D-16 was
 * filed for: a control that looks live and reports the truth only after you
 * have trusted it.
 */

export const patientDocumentKeys = createKeyFactory('patient-documents');

const STORAGE_KEY = [...patientDocumentKeys.all, 'storage'] as const;

export interface PatientDocumentAccess {
  /** `undefined` until the storage indicator has answered. */
  readonly storage: DocumentStorageState | undefined;
  /** The document currently being resolved, so one row can show progress. */
  readonly pendingId: string | null;
  readonly view: (document: PatientDocument) => void;
  readonly download: (document: PatientDocument) => void;
  /** True while an upload is in flight (D-04b). */
  readonly uploading: boolean;
  /**
   * Stores one file, reporting the outcome. Resolves to the stored row, or
   * `null` when the store refused — the refusal is surfaced by this hook, so
   * a caller only has to know whether it now has a document.
   */
  readonly upload: (input: UploadDocumentInput) => Promise<PatientDocument | null>;
}

/**
 * Whether this deployment can store and open files. A property of the
 * deployment, not of the patient: one query for the session, shared by every
 * surface that offers a stored file (this tab, a record's attachments).
 */
export function useDocumentStorage() {
  return useQuery({
    queryKey: STORAGE_KEY,
    queryFn: () => patientDocumentsService.storageState(),
    staleTime: Infinity,
  });
}

function refusal(t: TranslateFn, resolved: Exclude<ResolvedDocument, { kind: 'ready' }>): string {
  return resolved.kind === 'unavailable'
    ? resolved.reason
    : t(DOCUMENT_SCAN_MESSAGE[resolved.kind]);
}

/**
 * `patientId` is the chart the documents belong to: the server opens a
 * document through its chart (API §4.7), and a filed upload refreshes that
 * chart's Documents tab.
 */
export function usePatientDocumentAccess(patientId: string): PatientDocumentAccess {
  const t = useT();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);

  const storage = useDocumentStorage();

  const open = useCallback(
    (document: PatientDocument, asDownload: boolean) => {
      setPendingId(document.id);
      patientDocumentsService
        .resolve(patientId, document.id)
        .then((resolved) => {
          if (resolved.kind === 'ready') {
            followSignedUrl(resolved.url, document.name, asDownload);
            return;
          }
          // Never a success toast, and never a fabricated file: the only
          // thing this branch produces is the service's own words.
          toast({
            variant: 'error',
            title: t('patients.documents.openFailed', { name: isolate(document.name) }),
            description: refusal(t, resolved),
          });
        })
        .catch(() => {
          toast({
            variant: 'error',
            title: t('patients.documents.openFailed', { name: isolate(document.name) }),
            description: t('patients.documents.openNoAnswer'),
          });
        })
        .finally(() => {
          setPendingId(null);
        });
    },
    [patientId, t, toast],
  );

  const view = useCallback(
    (document: PatientDocument) => {
      open(document, false);
    },
    [open],
  );

  const download = useCallback(
    (document: PatientDocument) => {
      open(document, true);
    },
    [open],
  );

  const upload = useCallback(
    async (input: UploadDocumentInput): Promise<PatientDocument | null> => {
      setUploading(true);
      try {
        const outcome = await patientDocumentsService.upload(input);
        if (outcome.kind === 'stored') {
          // Pessimistic: the tab is refetched from the server rather than
          // patched, so the row shown is the row the chart now holds.
          await queryClient.invalidateQueries({
            queryKey: [...patientKeys.detail(input.patientId), 'tab', 'documents'],
          });
          toast({
            variant: 'success',
            title: t('patients.documents.uploadDone', { name: isolate(input.file.name) }),
            description: t('patients.documents.uploadDoneBody'),
          });
          return outcome.document;
        }
        // The only success toast in this hook is the one above, and it fires
        // only on a `stored` outcome carrying a real row. Everything else
        // says what happened and returns nothing.
        toast({
          variant: 'error',
          title: t('patients.documents.uploadFailed', { name: isolate(input.file.name) }),
          description: outcome.reason,
        });
        return null;
      } catch (error) {
        toast({
          variant: 'error',
          title: t('patients.documents.uploadFailed', { name: isolate(input.file.name) }),
          description: writeRefusal(error) ?? t('patients.documents.uploadNoAnswer'),
        });
        return null;
      } finally {
        setUploading(false);
      }
    },
    [queryClient, t, toast],
  );

  return { storage: storage.data, pendingId, view, download, uploading, upload };
}
