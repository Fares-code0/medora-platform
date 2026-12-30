import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { DEFAULT_PERMISSION_MATRIX } from '@/features/admin/permissions';
import {
  adminNavigation,
  doctorNavigation,
  hospitalAdminNavigation,
  laboratoryNavigation,
  pharmacyNavigation,
  receptionNavigation,
  type NavigationConfig,
} from '@/layouts/navigation';
import type { Permission, Role } from '@/types/auth';

/**
 * Every navigation entry against the API that serves its screen (#33).
 *
 * The backend's generated route × role table is the authority. An entry must
 * open something the server admits its role to, and an entry that hides
 * behind a capability must hide behind one that API really asks for. The
 * server refuses regardless; this keeps the menu from saying otherwise.
 */

const SNAPSHOT = readFileSync(
  resolve(process.cwd(), '../backend/test/authz-route-matrix.snapshot.txt'),
  'utf8',
);

const LETTER: { readonly [R in Role]: string } = {
  admin: 'A',
  doctor: 'D',
  reception: 'R',
  laboratory: 'L',
  pharmacy: 'P',
};

function rule(endpoint: string): { readonly roles: string; readonly capability: string | null } {
  const line = SNAPSHOT.split('\n').find((each) => each.startsWith(`GET /api/v1${endpoint} `));
  const match = /^GET \S+\s+(\S+)\s+(\S+)/.exec(line ?? '');
  if (match === null) throw new Error(`GET ${endpoint} is not in the route table`);
  const [, roles = '', gate = ''] = match;
  return { roles, capability: gate.startsWith('can:') ? gate.slice('can:'.length) : null };
}

/** The reads each entry's screen opens with; empty where it needs none of its own. */
type Screens = Readonly<Record<string, readonly string[]>>;

const HOSPITAL = '/hospitals/:hospitalId';

const WORKSPACES: readonly {
  readonly name: string;
  readonly config: NavigationConfig;
  readonly screens: Screens;
  /**
   * Entries shown without a gate although their API asks for a capability.
   * The seeded matrix grants it, so they only mislead once an administrator
   * revokes it; the screen then shows the server's refusal. This list may
   * only shrink.
   */
  readonly ungated: readonly string[];
}[] = [
  {
    name: 'doctor',
    config: doctorNavigation,
    screens: {
      overview: ['/dashboard/doctor/action-queue', '/appointments'],
      patients: ['/patients'],
      'patients-all': ['/patients'],
      'patients-new': ['/patients'],
      appointments: ['/appointments'],
      'appointments-all': ['/appointments'],
      'appointments-new': ['/appointments'],
      'appointments-time-off': ['/me/time-off'],
      'appointments-block-time-off': ['/me/time-off'],
      'appointments-reschedule-requests': ['/appointments/reschedule-requests'],
      'appointments-published-slots': ['/me/published-slots'],
      'medical-records': ['/medical-records'],
      'medical-records-all': ['/medical-records'],
      // Writing needs `records.edit`, which the nav asserts in its own test.
      'medical-records-new': [],
      assistant: ['/ai/conversations'],
      'my-clinic': [],
      labs: ['/lab-orders'],
      'labs-all': ['/lab-orders'],
      'labs-new': ['/lab-tests/catalogue'],
      pharmacy: ['/prescriptions'],
      'pharmacy-all': ['/prescriptions'],
      'pharmacy-new': ['/medications'],
      messages: ['/conversations'],
      notifications: [],
      reports: ['/reports/analytics'],
    },
    ungated: [
      'overview',
      'patients',
      'patients-all',
      'patients-new',
      'appointments',
      'appointments-all',
      'appointments-new',
      'medical-records',
      'medical-records-all',
      'labs',
      'labs-all',
      'labs-new',
      'pharmacy',
      'pharmacy-all',
      'messages',
      'reports',
    ],
  },
  {
    name: 'platform admin',
    config: adminNavigation,
    screens: {
      overview: ['/administration/overview'],
      clinic: [],
      reports: [],
      doctors: ['/doctors'],
      patients: ['/patients'],
      staff: ['/administration/staff'],
      departments: ['/administration/departments'],
      shifts: ['/administration/shifts'],
      schedule: ['/administration/working-days'],
      holidays: ['/administration/holidays'],
      hospitals: ['/hospitals'],
      insurance: ['/insurance-providers'],
      rooms: ['/administration/rooms'],
      resources: ['/administration/resources'],
      communications: ['/admin/conversations'],
      logs: ['/audit-events'],
      jobs: ['/administration/jobs'],
      announcements: ['/administration/announcements'],
      policies: ['/administration/policies'],
      templates: ['/administration/document-templates'],
    },
    ungated: ['doctors', 'patients', 'communications', 'logs'],
  },
  {
    name: 'hospital admin',
    config: hospitalAdminNavigation,
    screens: {
      home: [],
      clinics: [`${HOSPITAL}/clinics`],
      locations: [`${HOSPITAL}/locations`],
      departments: [`${HOSPITAL}/departments`],
      insurance: [`${HOSPITAL}/insurance-coverage`],
      rooms: ['/administration/rooms'],
      resources: ['/administration/resources'],
      shifts: ['/administration/shifts'],
      schedule: ['/administration/working-days'],
      holidays: ['/administration/holidays'],
      announcements: ['/administration/announcements'],
      policies: ['/administration/policies'],
      queue: ['/administration/queue'],
      'waiting-room': ['/administration/waiting-room'],
      appointments: ['/admin/appointments'],
      staffing: [`${HOSPITAL}/doctor-employments`, `${HOSPITAL}/staff-affiliations`],
      'account-linking': ['/patients'],
      'record-issues': ['/admin/record-issues'],
      audit: ['/audit-events'],
      reports: [],
    },
    // Two capabilities, one per half of the page, which explains a missing one.
    ungated: ['staffing'],
  },
  {
    name: 'reception',
    config: receptionNavigation,
    screens: {
      home: [],
      appointments: ['/admin/appointments'],
      'reschedule-requests': ['/appointments/reschedule-requests'],
      queue: ['/administration/queue'],
      'waiting-room': ['/administration/waiting-room'],
      patients: ['/patients'],
    },
    ungated: [],
  },
  {
    name: 'laboratory',
    config: laboratoryNavigation,
    screens: { home: [], catalogue: ['/lab-tests/catalogue'], patients: ['/patients'] },
    ungated: [],
  },
  {
    name: 'pharmacy',
    config: pharmacyNavigation,
    screens: { home: [], patients: ['/patients'] },
    ungated: [],
  },
];

interface Entry {
  readonly id: string;
  readonly path: string;
  readonly requiredPermission?: Permission;
}

const entriesOf = (config: NavigationConfig): readonly Entry[] =>
  config.sections.flatMap((section) =>
    section.items.flatMap((item): readonly Entry[] => [item, ...(item.children ?? [])]),
  );

describe.each(WORKSPACES)('$name navigation', ({ config, screens, ungated }) => {
  const entries = entriesOf(config);

  it('has a row here for every entry', () => {
    expect(entries.map((entry) => entry.id).filter((id) => !(id in screens))).toEqual([]);
  });

  it('opens only what the API admits the role to', () => {
    const refused = entries.flatMap((entry) =>
      (screens[entry.id] ?? [])
        .filter((endpoint) => !rule(endpoint).roles.includes(LETTER[config.role]))
        .map((endpoint) => `${entry.id}: ${endpoint}`),
    );
    expect(refused).toEqual([]);
  });

  it('gates an entry only on a capability its API asks for', () => {
    const wrong = entries.filter((entry) => {
      const { requiredPermission: gate } = entry;
      const endpoints = screens[entry.id] ?? [];
      if (gate === undefined || endpoints.length === 0) return false;
      // Linking is a write; its own capability is checked just below.
      if (entry.id === 'account-linking') return false;
      return !endpoints.some((endpoint) => rule(endpoint).capability === gate);
    });
    expect(wrong.map((entry) => `${entry.id}: ${String(entry.requiredPermission)}`)).toEqual([]);
  });

  it('leaves no further entry ungated where the API asks for a capability', () => {
    const open = entries
      .filter((entry) => entry.requiredPermission === undefined)
      .filter((entry) =>
        (screens[entry.id] ?? []).some((endpoint) => rule(endpoint).capability !== null),
      )
      .map((entry) => entry.id);
    expect(open.filter((id) => !ungated.includes(id))).toEqual([]);
  });

  it('shows every entry to an account holding the seeded capabilities', () => {
    const held: readonly Permission[] = DEFAULT_PERMISSION_MATRIX[config.role];
    const missing = entries.filter(
      ({ requiredPermission: gate }) => gate !== undefined && !held.includes(gate),
    );
    expect(missing.map((entry) => entry.id)).toEqual([]);
  });

  it('stays inside its own workspace', () => {
    const root = entries[0]?.path.split('/')[1];
    expect(entries.filter((entry) => entry.path.split('/')[1] !== root)).toEqual([]);
  });
});

it('gates account linking on the capability its writes ask for', () => {
  const linking = entriesOf(hospitalAdminNavigation).find(({ id }) => id === 'account-linking');
  expect(linking?.requiredPermission).toBe('patients.manageAccounts');
  expect(SNAPSHOT).toMatch(
    /^POST \/api\/v1\/patients\/:patientId\/\S*link\S*\s+A\S*\s+can:patients\.manageAccounts/m,
  );
});
