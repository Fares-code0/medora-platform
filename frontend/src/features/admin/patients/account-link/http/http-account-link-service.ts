import { apiClient } from '@/api/client';
import { asRecord, readData, readNumber, readString } from '@/api/http';

import { compactLinkCode, type AccountLinkService } from '../account-link';

/**
 * Account linking over HTTP — `PatientAccountLinkController`
 * (`backend/src/modules/patients/controllers/patient-account-link.controller.ts`).
 */

const path = (patientId: string) => `/patients/${encodeURIComponent(patientId)}/account-link`;

export const httpAccountLinkService: AccountLinkService = {
  async link(patientId, { code, documentType }) {
    const what = 'account link';
    const dto = asRecord(
      readData(
        await apiClient.post(path(patientId), {
          code: compactLinkCode(code),
          verification: { method: 'in_person_id_document', documentType },
        }),
        what,
      ),
      what,
    );
    return {
      patientId: readString(asRecord(dto.patient, `${what}.patient`), 'id', `${what}.patient`),
      linkedAt: readString(dto, 'linkedAt', what),
    };
  },

  async unlink(patientId) {
    const what = 'account unlink';
    const dto = asRecord(readData(await apiClient.delete(path(patientId)), what), what);
    return {
      patientId: readString(asRecord(dto.patient, `${what}.patient`), 'id', `${what}.patient`),
      unlinkedAt: readString(dto, 'unlinkedAt', what),
      sessionsRevoked: readNumber(dto, 'sessionsRevoked', what),
    };
  },
};
