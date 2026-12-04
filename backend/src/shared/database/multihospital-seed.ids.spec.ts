import { describe, expect, it } from 'vitest';

import {
  LEGACY_MULTIHOSPITAL_APPOINTMENT_PUBLIC_IDS,
  MULTIHOSPITAL_APPOINTMENT_PUBLIC_IDS,
} from '../../../prisma/seed/multihospital';

/**
 * Same pattern as the clients' appointment-handle checks: the web drawer's
 * related-link matcher (`frontend/.../notifications/model/related-links.ts`)
 * and the patient app's deep-link parser
 * (`patient-app/src/features/notifications/deep-link.ts`) both use
 * `^APT-\d{1,12}$`. The clients are not loosened; the seed conforms.
 */
const CLIENT_APPOINTMENT_ID = /^APT-\d{1,12}$/;
/** The `appointments_public_id_prefix` CHECK (M5.6). */
const DB_PREFIX_CHECK = /^APT-/;
/** `appointment_reference_seq` starts here (M11.2). */
const SEQUENCE_START = 3000;

describe('multi-hospital seed appointment ids', () => {
  const canonical = Object.values(MULTIHOSPITAL_APPOINTMENT_PUBLIC_IDS);
  const legacy = Object.values(LEGACY_MULTIHOSPITAL_APPOINTMENT_PUBLIC_IDS);

  it('are canonical APT-<digits> and no APT-MH id remains', () => {
    for (const id of canonical) {
      expect(id).toMatch(CLIENT_APPOINTMENT_ID);
      expect(id).toMatch(DB_PREFIX_CHECK);
      expect(id).not.toContain('APT-MH');
    }
  });

  it('are unique across hospitals', () => {
    expect(new Set(canonical).size).toBe(canonical.length);
    expect(Object.keys(MULTIHOSPITAL_APPOINTMENT_PUBLIC_IDS)).toEqual(['northstar', 'harborview']);
  });

  it('sit far above the runtime sequence start so they cannot collide early', () => {
    for (const id of canonical) {
      expect(Number(id.slice('APT-'.length))).toBeGreaterThan(SEQUENCE_START * 1000);
    }
  });

  it('keeps the legacy APT-MH ids refused by the clients', () => {
    for (const id of legacy) {
      expect(id).toMatch(/^APT-MH-\d{4}$/);
      expect(id).not.toMatch(CLIENT_APPOINTMENT_ID);
    }
  });

  it('leaves runtime sequence ids (APT-<n>) matching the same pattern', () => {
    for (const id of ['APT-3000', 'APT-3001', 'APT-10001', 'APT-123456789012']) {
      expect(id).toMatch(CLIENT_APPOINTMENT_ID);
    }
  });
});
