import { notificationTarget } from './deep-link';

/**
 * What a notification may and may not open — checklist O-04, in-app half,
 * and O-05's rule about what a link is allowed to carry.
 *
 * The link is **server-supplied text**, so the interesting assertions
 * here are the refusals. A resolver that followed whatever arrived would
 * turn a notification payload into a way to steer the app, and the whole
 * point of an allow-list is that adding a destination is a decision
 * somebody makes in this file rather than a side effect of a server
 * change.
 */
describe('what it opens', () => {
  it('sends an appointment link to that appointment, across tabs', () => {
    expect(notificationTarget('medora://appointments/APT-3007')).toEqual([
      'Tabs',
      {
        screen: 'AppointmentsTab',
        params: {
          screen: 'AppointmentDetail',
          params: { appointmentId: 'APT-3007' },
          initial: false,
        },
      },
    ]);
  });

  it('carries the public id through verbatim', () => {
    const target = notificationTarget('medora://appointments/APT-3001');

    expect(target?.[1]).toMatchObject({
      params: { params: { appointmentId: 'APT-3001' } },
    });
  });
});

describe('what it refuses', () => {
  it('answers null for a notification with no link at all', () => {
    // The common case, not an error: most notifications point nowhere,
    // and the tap still marks them read.
    expect(notificationTarget(null)).toBeNull();
  });

  it.each([
    ['https://example.test/appointments/APT-1'],
    ['tel:+15550100'],
    ['file:///etc/passwd'],
    ['javascript:alert(1)'],
    ['//appointments/APT-1'],
  ])("refuses %s — it is not this app's scheme", (link) => {
    expect(notificationTarget(link)).toBeNull();
  });

  it('refuses a scheme that merely starts the same way', () => {
    expect(notificationTarget('medora-evil://appointments/APT-1')).toBeNull();
  });

  it.each([
    ['medora://records/REC-1'],
    ['medora://prescriptions/RX-1'],
    ['medora://records/labs/LAB-1'],
  ])('refuses %s — "notified" is not "may see it"', (link) => {
    // Records, prescriptions and a single test's result are never opened
    // from a notification: the patient does not see them in the app
    // (owner decision 2026-11-26) and results wait on ADR-031.
    expect(notificationTarget(link)).toBeNull();
  });

  it('opens the status-only Tests list for medora://records/labs (ADR-050)', () => {
    // The Tests screen shows status, never a result — the patient-facing
    // layer the owner approved — so a test-status notification may open it.
    expect(notificationTarget('medora://records/labs')).toEqual([
      'Tabs',
      { screen: 'ProfileTab', params: { screen: 'Tests', initial: false } },
    ]);
  });

  it.each([
    ['uuid', '3f2b8c1e-5a47-4d0e-9b61-0c2f7a9d1e54'],
    ['uppercase uuid', '3F2B8C1E-5A47-4D0E-9B61-0C2F7A9D1E54'],
    ['lowercase prefix', 'apt-3001'],
    ['no digits', 'APT-'],
    ['non-numeric', 'APT-30a1'],
    ['legacy slug', 'APT-2026-09-09-a'],
    ['another public id type', 'PT-1004'],
    ['overlong', `APT-${'9'.repeat(40)}`],
    ['encoded slash', 'APT-1%2Fcancel'],
    ['nonexistent shape', 'nonexistent'],
  ])('refuses an appointment link with a %s id', (_label, id) => {
    // Never opens a detail screen with an internal or malformed id; the
    // caller stays on the notification list.
    expect(notificationTarget(`medora://appointments/${id}`)).toBeNull();
  });

  it('refuses an appointment link with no id', () => {
    expect(notificationTarget('medora://appointments')).toBeNull();
    expect(notificationTarget('medora://appointments/')).toBeNull();
  });

  it('refuses an appointment link with more than an id after it', () => {
    // Two segments exactly. Anything longer is a shape this app did not
    // write and does not recognise.
    expect(notificationTarget('medora://appointments/APT-1/cancel')).toBeNull();
  });

  it('refuses the empty string', () => {
    expect(notificationTarget('')).toBeNull();
  });
});
