import { isLinkCode, type AccountLinkService } from '../account-link';

/**
 * Account linking over a session-lifetime set of linked records — the mock
 * adapter. It refuses what the server refuses and nothing more: a value that
 * cannot be a code (`link_code_invalid`), linking a record already linked
 * (the same 422 `link_code_invalid` the server gives, so no reason is
 * disclosed) and unlinking one that is not
 * (`patient_account_not_linked`). It cannot know whether a well-formed code
 * was issued, so any well-formed code links.
 */

const LATENCY_MS = 260;

const delay = () => new Promise((resolve) => setTimeout(resolve, LATENCY_MS));

const linked = new Set<string>();

function refusal(fields: Record<string, unknown>): Error {
  return Object.assign(new Error(`API error: ${String(fields.kind)}`), fields);
}

export const mockAccountLinkService: AccountLinkService = {
  async link(patientId, { code }) {
    await delay();
    if (!isLinkCode(code)) {
      throw refusal({
        kind: 'validation',
        code: 'link_code_invalid',
        fieldErrors: { code: ['The code is unknown, expired or already used'] },
      });
    }
    if (linked.has(patientId)) {
      throw refusal({
        kind: 'validation',
        code: 'link_code_invalid',
        fieldErrors: { code: ['The code is unknown, expired or already used'] },
      });
    }
    linked.add(patientId);
    return { patientId, linkedAt: new Date().toISOString() };
  },

  async unlink(patientId) {
    await delay();
    if (!linked.delete(patientId)) {
      throw refusal({
        kind: 'conflict',
        code: 'patient_account_not_linked',
        detail: 'This patient record is not linked to an account',
      });
    }
    return { patientId, unlinkedAt: new Date().toISOString(), sessionsRevoked: 1 };
  },
};
