import { describe, expect, it } from 'vitest';

import { routes } from '@/routes';

import { resolveRelatedLink, resolveRelatedLinks } from './related-links';
import { NO_RELATED } from './types';

const UUID = '3f2b8c1e-5a47-4d0e-9b61-0c2f7a9d1e54';

describe('resolveRelatedLink', () => {
  it.each([
    ['patient', 'PT-1004', routes.doctor.patient('PT-1004')],
    ['appointment', 'APT-3001', routes.doctor.appointment('APT-3001')],
    ['labOrder', 'LAB-100001', routes.doctor.labReport('LAB-100001')],
    ['prescription', 'RX-200001', routes.doctor.prescription('RX-200001')],
    ['record', 'MR-10001', routes.doctor.medicalRecord('MR-10001')],
  ] as const)('links a %s public id to its staff route', (kind, id, href) => {
    expect(resolveRelatedLink(kind, id)).toEqual({ status: 'link', id, href });
  });

  it('gives no link for null', () => {
    expect(resolveRelatedLink('patient', null)).toEqual({ status: 'none' });
  });

  it.each([
    UUID,
    UUID.toUpperCase(),
    'PT-',
    'pt-1004',
    'PT-10x4',
    'PT-1004/../admin',
    ' PT-1004',
    'APT-3001',
    `PT-${'9'.repeat(40)}`,
    '',
  ])('refuses %s for a patient: unavailable, no href', (value) => {
    const link = resolveRelatedLink('patient', value);
    expect(link.status).toBe('unavailable');
    expect('href' in link).toBe(false);
  });

  it('refuses a public id of the wrong type', () => {
    expect(resolveRelatedLink('appointment', 'PT-1004').status).toBe('unavailable');
    expect(resolveRelatedLink('labOrder', 'RX-200001').status).toBe('unavailable');
  });

  it('resolves every related field of a notification independently', () => {
    const links = resolveRelatedLinks({
      ...NO_RELATED,
      patientId: 'PT-1004',
      appointmentId: UUID,
      labId: 'LAB-100001',
    });
    expect(links.patient.status).toBe('link');
    expect(links.appointment.status).toBe('unavailable');
    expect(links.labOrder.status).toBe('link');
    expect(links.prescription.status).toBe('none');
    expect(links.record.status).toBe('none');
  });
});
