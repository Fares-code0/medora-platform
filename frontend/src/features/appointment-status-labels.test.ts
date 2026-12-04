import { afterEach, describe, expect, it } from 'vitest';

import { loadCatalogue, setFormatLocale } from '@/i18n';

import { STATUS_LABEL as OVERSIGHT_STATUS_LABEL } from './admin/appointments/oversight';
import { APPOINTMENT_STATUS_META as BOOK_STATUS_META } from './doctor/appointments/model/types';
import { APPOINTMENT_STATUS_META as PROFILE_STATUS_META } from './doctor/patients/model/profile-types';

/**
 * The eight appointment statuses as staff read them — the doctor's book, the
 * patient profile's appointments tab and the admin oversight table. All three
 * read one set of catalogue keys (`appointmentStatus.*`), so they say the same
 * word for the same status, in the active language.
 */

const STATUSES = [
  'scheduled',
  'confirmed',
  'pending',
  'completed',
  'cancelled',
  'rescheduled',
  'no-show',
  'awaiting-patient',
] as const;

const ENGLISH = {
  scheduled: 'Scheduled',
  confirmed: 'Confirmed',
  pending: 'Pending',
  completed: 'Completed',
  cancelled: 'Cancelled',
  rescheduled: 'Rescheduled',
  'no-show': 'No-show',
  'awaiting-patient': 'Awaiting patient',
} as const;

afterEach(() => {
  setFormatLocale('en');
});

describe('appointment status labels', () => {
  it('reads the same English word on all three surfaces', () => {
    for (const status of STATUSES) {
      expect(BOOK_STATUS_META[status].label).toBe(ENGLISH[status]);
      expect(PROFILE_STATUS_META[status].label).toBe(ENGLISH[status]);
      expect(OVERSIGHT_STATUS_LABEL[status]).toBe(ENGLISH[status]);
    }
  });

  it('follows the active language, read at the time it is shown', async () => {
    await loadCatalogue('ar');
    setFormatLocale('ar');
    for (const status of STATUSES) {
      const label = BOOK_STATUS_META[status].label;
      expect(label).not.toBe(ENGLISH[status]);
      expect(label).toMatch(/\p{Script=Arabic}/u);
      expect(PROFILE_STATUS_META[status].label).toBe(label);
      expect(OVERSIGHT_STATUS_LABEL[status]).toBe(label);
    }
  });

  it('paints a rescheduled appointment as scheduled on the profile, as the book does', () => {
    expect(PROFILE_STATUS_META.rescheduled.kind).toBe('scheduled');
    expect(PROFILE_STATUS_META.rescheduled.kind).toBe(BOOK_STATUS_META.rescheduled.kind);
  });
});
