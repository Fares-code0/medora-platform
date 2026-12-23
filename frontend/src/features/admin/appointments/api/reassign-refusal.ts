import { formatLocale, translate, type MessageKey } from '@/i18n';
import { isApiError } from '@/types/api';

import { adminRefusal } from '../../refusal';

const say = (key: MessageKey, params?: Record<string, string>) =>
  translate(formatLocale(), key, params);

/**
 * Why `POST /admin/appointments/{id}/reassign` refused a move, by the server's
 * code (`appointment-oversight.service.ts`). Each of these changed nothing, and
 * another doctor may still be accepted, so the dialog stays open.
 *
 * `cross_hospital_reassignment` also covers a doctor employed here who is not
 * verified or not in practice (`AppointmentRepository.practisesAt`), so the
 * sentence names those causes too. Any other refusal keeps `adminRefusal`'s words.
 */
export function reassignRefusal(error: unknown): string {
  if (isApiError(error)) {
    if (error.code === 'specialty_mismatch') return say('oversight.reassign.refusal.specialty');
    if (error.code === 'cross_hospital_reassignment') {
      return say('oversight.reassign.refusal.hospital');
    }
    if (error.code === 'slot_conflict') {
      return say('oversight.reassign.refusal.unavailable', { detail: adminRefusal(error) });
    }
  }
  return adminRefusal(error);
}
