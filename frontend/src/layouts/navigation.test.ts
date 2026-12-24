import { beforeAll, describe, expect, it } from 'vitest';

import { LOCALE_CODES } from '@/i18n/locales';
import { loadAllCatalogues, type PartialMessages } from '@/i18n/messages';
import { workspaceFor } from '@/routes/workspaces';

import { isItemActive } from './active-item';
import { adminNavigation, doctorNavigation, receptionNavigation } from './navigation';

describe('doctorNavigation', () => {
  it('keeps Labs and Pharmacy as the Clinical section', () => {
    const clinical = doctorNavigation.sections.find(
      (section) => section.labelKey === 'nav.section.clinical',
    );
    expect(clinical?.items.map((item) => item.id)).toEqual(['my-clinic', 'labs', 'pharmacy']);
  });
});

describe('doctorNavigation Pharmacy group', () => {
  const pharmacy = doctorNavigation.sections
    .flatMap((section) => section.items)
    .find((item) => item.id === 'pharmacy');

  it('keeps its own path for the bottom bar and search, and nests the two flows', () => {
    expect(pharmacy?.path).toBe('/doctor/pharmacy');
    expect(pharmacy?.children?.map((child) => [child.id, child.path])).toEqual([
      ['pharmacy-all', '/doctor/pharmacy'],
      ['pharmacy-new', '/doctor/pharmacy/new'],
    ]);
  });

  it('gates New Prescription on the existing prescriptions.create permission', () => {
    const create = pharmacy?.children?.find((child) => child.id === 'pharmacy-new');
    expect(create?.requiredPermission).toBe('prescriptions.create');
  });
});

describe('doctorNavigation Medical Records group', () => {
  const records = doctorNavigation.sections
    .flatMap((section) => section.items)
    .find((item) => item.id === 'medical-records');

  it('keeps its own path for the bottom bar and search, and nests the existing list and form', () => {
    expect(records?.path).toBe('/doctor/medical-records');
    expect(records?.children?.map((child) => [child.id, child.labelKey, child.path])).toEqual([
      ['medical-records-all', 'nav.medicalRecords', '/doctor/medical-records'],
      ['medical-records-new', 'nav.medicalRecordsNew', '/doctor/medical-records/new'],
    ]);
  });

  it('gates New Medical Record on the existing records.edit permission, and nothing else', () => {
    expect(records?.requiredPermission).toBeUndefined();
    expect(records?.children?.[0]?.requiredPermission).toBeUndefined();
    expect(records?.children?.[1]?.requiredPermission).toBe('records.edit');
  });
});

describe('doctorNavigation Appointments group', () => {
  const appointments = doctorNavigation.sections
    .flatMap((section) => section.items)
    .find((item) => item.id === 'appointments');

  it('keeps its own path for the bottom bar and search, and nests the list, the booking page and the two time-off pages', () => {
    expect(appointments?.path).toBe('/doctor/appointments');
    expect(appointments?.children?.map((child) => [child.id, child.labelKey, child.path])).toEqual([
      ['appointments-all', 'nav.appointments', '/doctor/appointments'],
      ['appointments-new', 'nav.appointmentsNew', '/doctor/appointments/new'],
      ['appointments-time-off', 'nav.appointmentsUpcomingTimeOff', '/doctor/appointments/time-off'],
      [
        'appointments-block-time-off',
        'nav.appointmentsBlockTimeOff',
        '/doctor/appointments/time-off/new',
      ],
      [
        'appointments-reschedule-requests',
        'nav.appointmentsRescheduleRequests',
        '/doctor/appointments/reschedule-requests',
      ],
      [
        'appointments-published-slots',
        'nav.appointmentsPublishedSlots',
        '/doctor/appointments/published-slots',
      ],
    ]);
  });

  it('gates the time-off children exactly as their siblings (no permission of their own)', () => {
    expect(
      appointments?.children
        ?.filter(
          (child) =>
            child.id !== 'appointments-reschedule-requests' &&
            child.id !== 'appointments-published-slots',
        )
        .every((child) => child.requiredPermission === undefined),
    ).toBe(true);
  });

  it('gates the reschedule-request queue on the capability its API requires', () => {
    expect(
      appointments?.children?.find((child) => child.id === 'appointments-reschedule-requests')
        ?.requiredPermission,
    ).toBe('appointments.manageOwn');
  });

  it('gates the published slots on the capability their API requires', () => {
    expect(
      appointments?.children?.find((child) => child.id === 'appointments-published-slots')
        ?.requiredPermission,
    ).toBe('appointments.manageOwn');
  });

  it('lights exactly one child on each appointments route', () => {
    const children = appointments?.children ?? [];
    const paths = children.map((child) => child.path);
    const lit = (pathname: string) =>
      children
        .filter((child) => isItemActive(pathname, child.path, paths))
        .map((child) => child.id);
    expect(lit('/doctor/appointments')).toEqual(['appointments-all']);
    expect(lit('/doctor/appointments/APT-2401')).toEqual(['appointments-all']);
    expect(lit('/doctor/appointments/new')).toEqual(['appointments-new']);
    expect(lit('/doctor/appointments/time-off')).toEqual(['appointments-time-off']);
    expect(lit('/doctor/appointments/time-off/new')).toEqual(['appointments-block-time-off']);
    expect(lit('/doctor/appointments/reschedule-requests')).toEqual([
      'appointments-reschedule-requests',
    ]);
    expect(lit('/doctor/appointments/published-slots')).toEqual(['appointments-published-slots']);
  });

  it('stays in the bottom bar under its own path', () => {
    expect(doctorNavigation.bottomTabIds).toContain('appointments');
  });

  it('labels the two time-off children in English and Arabic; fa/fr/tr fall back to English per key', async () => {
    const catalogues = await loadAllCatalogues();
    expect(catalogues.en['nav.appointmentsUpcomingTimeOff']).toBe('Upcoming Time Off');
    expect(catalogues.en['nav.appointmentsBlockTimeOff']).toBe('Block Time Off');
    expect(catalogues.ar['nav.appointmentsUpcomingTimeOff']).toBe('الإجازات القادمة');
    expect(catalogues.ar['nav.appointmentsBlockTimeOff']).toBe('حجز إجازة');
    // No translation of their own: the repository's per-key English fallback applies.
    for (const code of ['fa', 'fr', 'tr'] as const) {
      expect(catalogues[code]['nav.appointmentsUpcomingTimeOff']).toBeUndefined();
      expect(catalogues[code]['nav.appointmentsBlockTimeOff']).toBeUndefined();
    }
  });

  it('labels Add Appointment in every locale', async () => {
    const catalogues = await loadAllCatalogues();
    expect(LOCALE_CODES.map((code) => catalogues[code]['nav.appointmentsNew'])).toEqual(
      LOCALE_CODES.map(
        (code) =>
          ({
            en: 'Add Appointment',
            ar: 'إضافة موعد',
            fa: 'افزودن نوبت',
            fr: 'Ajouter un rendez-vous',
            tr: 'Randevu ekle',
          })[code],
      ),
    );
  });
});

/**
 * Capitalisation of the Appointments group (localization follow-ups, item 5).
 * The English convention is one per surface: a menu entry is Title Case
 * ("Upcoming Time Off", "Published Slots", "Add Appointment"), and the page
 * it opens titles itself — h1, breadcrumb, document title — in sentence case
 * ("Upcoming time off", "Published slots"). "Reschedule Requests" in the menu
 * and "Reschedule requests" on the page follow that same rule, so English
 * keeps both and this pins it for the whole group, so the four pairs cannot
 * drift apart one at a time. French and Turkish use sentence case on both
 * surfaces, and Arabic and Persian have no letter case: there the menu and
 * the title of the queue are the same text.
 */
describe('Appointments group casing: Title Case menu, sentence-case page title', () => {
  let catalogues: Record<(typeof LOCALE_CODES)[number], PartialMessages>;
  beforeAll(async () => {
    catalogues = await loadAllCatalogues();
  });

  const PAIRS = [
    ['nav.appointmentsUpcomingTimeOff', 'route.upcomingTimeOff'],
    ['nav.appointmentsBlockTimeOff', 'route.blockTimeOff'],
    ['nav.appointmentsRescheduleRequests', 'route.rescheduleRequests'],
    ['nav.appointmentsPublishedSlots', 'route.publishedSlots'],
  ] as const;

  it('words each English menu entry in Title Case and its page title in sentence case', () => {
    expect(PAIRS.map(([menu, title]) => [catalogues.en[menu], catalogues.en[title]])).toEqual([
      ['Upcoming Time Off', 'Upcoming time off'],
      ['Block Time Off', 'Block time off'],
      ['Reschedule Requests', 'Reschedule requests'],
      ['Published Slots', 'Published slots'],
    ]);
  });

  it.each(['ar', 'fr', 'fa', 'tr'] as const)(
    '%s names the reschedule-request queue the same in the menu and on the page',
    (code) => {
      const menu = catalogues[code]['nav.appointmentsRescheduleRequests'];
      expect(menu).toEqual(expect.any(String));
      expect(menu).toBe(catalogues[code]['route.rescheduleRequests']);
    },
  );
});

/**
 * The sidebar’s group labels in every supported locale: the Pharmacy list
 * child is "Prescriptions" (no longer "All Prescriptions"), and the Medical
 * Records children are the area’s own name and "New Medical Record".
 */
describe('doctor sidebar group labels in every locale', () => {
  let catalogues: Record<(typeof LOCALE_CODES)[number], PartialMessages>;
  beforeAll(async () => {
    catalogues = await loadAllCatalogues();
  });

  const expected = {
    en: ['Prescriptions', 'New Prescription', 'Medical Records', 'New Medical Record'],
    ar: ['الوصفات', 'وصفة جديدة', 'السجلات الطبية', 'سجل طبي جديد'],
    fa: ['نسخه‌ها', 'نسخه جدید', 'پرونده‌های پزشکی', 'پرونده پزشکی جدید'],
    fr: ['Ordonnances', 'Nouvelle ordonnance', 'Dossiers médicaux', 'Nouveau dossier médical'],
    tr: ['Reçeteler', 'Yeni reçete', 'Tıbbi kayıtlar', 'Yeni tıbbi kayıt'],
  } as const;

  it.each(LOCALE_CODES)('%s carries the four labels', (code) => {
    const messages = catalogues[code];
    expect([
      messages['nav.pharmacyAll'],
      messages['nav.pharmacyNew'],
      messages['nav.medicalRecords'],
      messages['nav.medicalRecordsNew'],
    ]).toEqual(expected[code]);
  });

  it('drops the old "All Prescriptions" wording everywhere', () => {
    const old = [
      'All Prescriptions',
      'جميع الوصفات',
      'همه نسخه‌ها',
      'Toutes les ordonnances',
      'Tüm reçeteler',
    ];
    for (const code of LOCALE_CODES) {
      expect(old).not.toContain(catalogues[code]['nav.pharmacyAll']);
    }
  });
});

/**
 * Queue and Waiting Room moved from the admin sidebar to the reception one,
 * at reception’s own paths. Everything else in both menus is as it was.
 */
describe('Queue and Waiting Room ownership', () => {
  const ids = (config: typeof adminNavigation) =>
    config.sections.flatMap((section) => section.items.map((item) => item.id));
  const item = (config: typeof adminNavigation, id: string) =>
    config.sections.flatMap((section) => section.items).find((entry) => entry.id === id);

  it('lists both under Reception, after Appointments, with the rest unchanged', () => {
    expect(ids(receptionNavigation)).toEqual([
      'home',
      'appointments',
      // The desk's reschedule-request queue (#94), next to the appointments it moves.
      'reschedule-requests',
      'queue',
      'waiting-room',
      'patients',
    ]);
    expect(item(receptionNavigation, 'reschedule-requests')).toMatchObject({
      labelKey: 'nav.appointmentsRescheduleRequests',
      path: '/reception/reschedule-requests',
      requiredPermission: 'appointments.manageOwn',
    });
    expect(item(receptionNavigation, 'queue')).toMatchObject({
      labelKey: 'nav.queue',
      path: '/reception/queue',
    });
    expect(item(receptionNavigation, 'waiting-room')).toMatchObject({
      labelKey: 'nav.waitingRoom',
      path: '/reception/waiting-room',
    });
    // The reception bottom bar is unchanged; the two are one tap away in More.
    expect(receptionNavigation.bottomTabIds).toEqual(['home', 'appointments', 'patients']);
  });

  it('keeps the icons the admin menu gave them', () => {
    expect(item(receptionNavigation, 'queue')?.icon.displayName).toBe('ListOrdered');
    expect(item(receptionNavigation, 'waiting-room')?.icon.displayName).toBe('Armchair');
  });

  // Appointments followed them out: the API refuses the book to a Platform Admin.
  it('drops both, and the appointment book, from the admin menu, leaving the rest in place', () => {
    expect(ids(adminNavigation)).toEqual([
      'overview',
      'clinic',
      'reports',
      'doctors',
      'patients',
      'staff',
      'departments',
      'shifts',
      'schedule',
      'holidays',
      'hospitals',
      'insurance',
      'rooms',
      'resources',
      'communications',
      'logs',
      'jobs',
      'announcements',
      'policies',
      'templates',
    ]);
    const paths = adminNavigation.sections.flatMap((section) =>
      section.items.map((entry) => entry.path),
    );
    expect(paths.some((path) => /queue|waiting-room|appointments/.test(path))).toBe(false);
  });
});

/**
 * #94: the front desk's reschedule-request queue — its own reception path,
 * gated on the capability the API requires, never a doctor route.
 */
describe('reception reschedule-request entry', () => {
  const entry = receptionNavigation.sections
    .flatMap((section) => section.items)
    .find((item) => item.id === 'reschedule-requests');

  it('points at the reception route, gated on appointments.manageOwn', () => {
    expect(entry).toMatchObject({
      labelKey: 'nav.appointmentsRescheduleRequests',
      path: '/reception/reschedule-requests',
      requiredPermission: 'appointments.manageOwn',
    });
    expect(entry?.path.startsWith('/doctor')).toBe(false);
    expect(entry?.icon.displayName).toBe('CalendarClock');
  });

  it('leaves the reception bottom bar as it was', () => {
    expect(receptionNavigation.bottomTabIds).toEqual(['home', 'appointments', 'patients']);
  });
});

/**
 * #49: the administrator's two clinic-era section names now say "Hospital",
 * in every supported locale — no locale falls back to English for them.
 */
describe('hospital terminology in every locale', () => {
  let catalogues: Record<(typeof LOCALE_CODES)[number], PartialMessages>;
  beforeAll(async () => {
    catalogues = await loadAllCatalogues();
  });

  const expected = {
    en: ['Hospital Overview', 'Hospital Policies'],
    ar: ['نظرة عامة على المستشفى', 'سياسات المستشفى'],
    fa: ['نمای کلی بیمارستان', 'سیاست‌های بیمارستان'],
    fr: ['Vue d’ensemble de l’hôpital', 'Politiques de l’hôpital'],
    tr: ['Hastane genel bakışı', 'Hastane politikaları'],
  } as const;

  it.each(LOCALE_CODES)('%s names both in the menu and as the page title', (code) => {
    const messages = catalogues[code];
    expect([messages['nav.clinicOverview'], messages['nav.policies']]).toEqual(expected[code]);
    expect([messages['admin.section.clinic'], messages['admin.section.policies']]).toEqual(
      expected[code],
    );
  });

  it('keeps the menu items on the same keys', () => {
    const items = adminNavigation.sections.flatMap((section) => section.items);
    expect(items.find((item) => item.id === 'clinic')?.labelKey).toBe('nav.clinicOverview');
    expect(items.find((item) => item.id === 'policies')?.labelKey).toBe('nav.policies');
  });
});

describe('doctorNavigation Patients group', () => {
  const items = doctorNavigation.sections.flatMap((section) => section.items);
  const patients = items.find((item) => item.id === 'patients');

  it('keeps its own path and nests the list and the existing registration page', () => {
    expect(patients?.path).toBe('/doctor/patients');
    expect(patients?.children?.map((child) => [child.id, child.labelKey, child.path])).toEqual([
      ['patients-all', 'nav.patients', '/doctor/patients'],
      ['patients-new', 'nav.patientsNew', '/doctor/patients/new'],
    ]);
  });

  it('adds no permission gate the Patients page itself does not have', () => {
    expect(patients?.requiredPermission).toBeUndefined();
    expect(patients?.children?.every((child) => child.requiredPermission === undefined)).toBe(true);
  });

  it('labels Add Patient in every locale', async () => {
    const catalogues = await loadAllCatalogues();
    for (const code of LOCALE_CODES) {
      expect(catalogues[code]['nav.patientsNew']).toEqual(expect.any(String));
      expect((catalogues[code]['nav.patientsNew'] ?? '').length).toBeGreaterThan(0);
    }
    expect(catalogues.en['nav.patientsNew']).toBe('Add Patient');
  });
});

describe('doctorNavigation Labs group', () => {
  const items = doctorNavigation.sections.flatMap((section) => section.items);
  const labs = items.find((item) => item.id === 'labs');

  it('keeps its own path and nests the list and the existing order page', () => {
    expect(labs?.path).toBe('/doctor/labs');
    expect(labs?.children?.map((child) => [child.id, child.labelKey, child.path])).toEqual([
      ['labs-all', 'nav.labs', '/doctor/labs'],
      ['labs-new', 'nav.labsNew', '/doctor/labs/new'],
    ]);
  });

  it('labels New Order in every locale', async () => {
    const catalogues = await loadAllCatalogues();
    for (const code of LOCALE_CODES) {
      expect((catalogues[code]['nav.labsNew'] ?? '').length).toBeGreaterThan(0);
    }
    expect(catalogues.en['nav.labsNew']).toBe('New Order');
  });
});

/**
 * My Profile is not a sidebar item for any role: the doctor and the admin
 * reach their profile from the navbar avatar menu (AvatarMenu.test.tsx), so
 * the rail never lists it — not as an item, a child, or a link to the page.
 */
describe('no sidebar My Profile item', () => {
  it.each([
    ['doctor', doctorNavigation, workspaceFor('doctor').profile],
    ['admin', adminNavigation, workspaceFor('admin').profile],
  ] as const)('the %s sidebar has no profile entry', (_role, config, profilePath) => {
    const entries = config.sections.flatMap((section) =>
      section.items.flatMap((item) => [item, ...(item.children ?? [])]),
    );
    expect(entries.length).toBeGreaterThan(0);
    expect(profilePath).not.toBeNull();
    for (const entry of entries) {
      expect(entry.id, entry.id).not.toMatch(/profile/i);
      expect(entry.labelKey, entry.id).not.toBe('shell.profile');
      expect(entry.path, entry.id).not.toBe(profilePath);
    }
  });
});
