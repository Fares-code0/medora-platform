import { isApiError } from '@/types/api';

import { apiClient } from './client';

/**
 * Discards an upload the server refused to file (`DELETE /files/:id`, API
 * §17.3). The server's orphan sweep collects only soft-deleted files, so an
 * unfiled upload left alone would stay in storage for good.
 *
 * Only after a refusal the API always decides before it files anything. The
 * server deletes a patient document or a record attachment even once it is
 * filed, so after "already filed", a lost answer, any 5xx, or a 403 or 404 (the
 * record is read back after filing, and access can end in between) the file is
 * left alone: it may be on the chart.
 *
 * Best effort: the refusal is what the doctor needs to read, so a failed
 * discard never replaces it.
 */
export async function discardRefusedUpload(fileId: string, refusal: unknown): Promise<void> {
  if (!isApiError(refusal)) return;
  const notFiled =
    refusal.kind === 'validation' ||
    (refusal.kind === 'conflict' && refusal.code === 'record_not_editable');
  if (!notFiled) return;
  try {
    await apiClient.delete(`/files/${encodeURIComponent(fileId)}`);
  } catch {
    // Nothing to tell the doctor; the refusal is the message.
  }
}
