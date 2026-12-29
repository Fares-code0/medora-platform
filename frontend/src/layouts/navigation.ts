import {
  Activity,
  Armchair,
  Bell,
  Building2,
  Calendar,
  CalendarCheck,
  CalendarClock,
  CalendarOff,
  CalendarRange,
  ChartColumnBig,
  Clock,
  DoorOpen,
  FileSearch,
  FileText,
  FileWarning,
  Hospital,
  FlaskConical,
  FolderHeart,
  Layers,
  Link2,
  LayoutDashboard,
  ListOrdered,
  MapPin,
  Megaphone,
  MessageSquare,
  MessagesSquare,
  Package,
  Pill,
  ScrollText,
  ServerCog,
  ShieldCheck,
  Stethoscope,
  TrendingUp,
  Users,
  UsersRound,
  type LucideIcon,
} from 'lucide-react';

import { isAiAssistantAvailable } from '@/configs/ai-availability';
import type { MessageKey } from '@/i18n';
import { routes } from '@/routes';
import { MedoraMarkIcon } from '@/shared/components/branding';
import type { Permission, Role } from '@/types/auth';

/**
 * Navigation as data — FRONTEND_ARCHITECTURE.md §4.
 * The Sidebar and BottomTabBar render from a per-role NavigationConfig;
 * adding a nav item is a config change, never new JSX. `badgeSource`
 * subscriptions are TanStack Query counts exposed by features, supplied
 * through `ShellBadgesContext` by the app layer.
 */

export interface NavigationItem {
  readonly id: string;
  /**
   * The translated label (F-19). A **key**, not a string: nav config is a
   * module constant evaluated before any React tree exists, so it cannot
   * call `useT()` — the renderer translates. Typed as `MessageKey`, so a
   * nav entry pointing at a message that does not exist is a compile error.
   */
  readonly labelKey: MessageKey;
  /**
   * The bottom tab bar's label, when `labelKey`'s text cannot fit a fifth of
   * a 360px phone even on two lines — a single long word, such as English
   * "Appointments". Set only on items in a five-slot bar (four tabs + More);
   * the sidebar, search and page titles keep `labelKey`. Every locale carries
   * the key, so none falls back to the English short form.
   */
  readonly shortLabelKey?: MessageKey;
  readonly icon: LucideIcon;
  readonly path: string;
  /**
   * Match this item's route only, never routes nested beneath it. Needed for
   * an area index (e.g. /admin) whose path prefixes every sibling and would
   * otherwise stay highlighted on every page.
   */
  readonly end?: boolean;
  readonly requiredPermission?: Permission;
  /** Hidden when this answers false (build-level availability, e.g. the AI assistant, D-09). */
  readonly isAvailable?: () => boolean;
  /** Which `ShellBadgesContext` count the item shows (none when 0). */
  readonly badgeSource?: 'messages' | 'notifications' | 'pendingRequests';
  /**
   * Nested destinations. In the sidebar an item with children is a
   * disclosure: choosing it opens its list instead of navigating, and it
   * stays lit on any route beneath `path`. Surfaces with no room for a list
   * (bottom tabs, search destinations) keep using `path`.
   */
  readonly children?: readonly NavigationChild[];
}

/** The label key the bottom tab bar shows for `item`. */
export function bottomTabLabelKey(item: NavigationItem): MessageKey {
  return item.shortLabelKey ?? item.labelKey;
}

/** A nested sidebar destination, under a parent `NavigationItem`. */
export interface NavigationChild {
  readonly id: string;
  readonly labelKey: MessageKey;
  readonly path: string;
  readonly requiredPermission?: Permission;
}

export interface NavigationSection {
  readonly labelKey?: MessageKey;
  readonly items: readonly NavigationItem[];
}

export interface NavigationConfig {
  readonly role: Role;
  readonly sections: readonly NavigationSection[];
  /** ≤4 item ids for the <md bottom tab bar; the rest go into "More". */
  readonly bottomTabIds: readonly string[];
  /** `null` when the shell mounts no search index — the field is then not drawn. */
  readonly searchPlaceholderKey: MessageKey | null;
}

/** Route handle contract consumed by the shell breadcrumb (§4). */
export interface RouteHandle {
  /**
   * A literal page name — the fallback for a route that has no `titleKey`.
   * Every shell and auth route uses `titleKey` now; `crumb` remains for
   * routes declared outside the catalogue (tests, a feature mid-migration).
   */
  readonly crumb?: string;
  /**
   * A `MessageKey` naming the page: the breadcrumb level, the document title
   * and the route announcer all read it through `useT`, so all three follow
   * the active language (Arabic localization, foundation phase — before it,
   * only the auth branch used keys and every shell title was English).
   *
   * Typed as `string` rather than `MessageKey` because `src/layouts` is a
   * platform layer that may not depend on the catalogue's key union; the
   * consumer narrows it.
   */
  readonly titleKey?: string;
}

/** Doctor menu — UX_ARCHITECTURE.md §2 sidebar order. */
export const doctorNavigation: NavigationConfig = {
  role: 'doctor',
  sections: [
    {
      items: [
        {
          id: 'overview',
          labelKey: 'nav.overview',
          icon: LayoutDashboard,
          path: routes.doctor.overview,
        },
        {
          id: 'patients',
          labelKey: 'nav.patients',
          icon: Users,
          path: routes.doctor.patients,
          children: [
            { id: 'patients-all', labelKey: 'nav.patients', path: routes.doctor.patients },
            {
              // The existing registration page (POST /patients) — the same
              // destination as the Patients page's "Add patient" button.
              id: 'patients-new',
              labelKey: 'nav.patientsNew',
              path: routes.doctor.newPatient,
            },
          ],
        },
        {
          id: 'appointments',
          labelKey: 'nav.appointments',
          shortLabelKey: 'nav.short.appointments',
          icon: Calendar,
          path: routes.doctor.appointments,
          children: [
            {
              id: 'appointments-all',
              labelKey: 'nav.appointments',
              path: routes.doctor.appointments,
            },
            {
              // The three-step booking page — the old dialog is gone.
              id: 'appointments-new',
              labelKey: 'nav.appointmentsNew',
              path: routes.doctor.bookAppointment(),
            },
            {
              // The pages that replaced the book's time-off drawer and dialog.
              id: 'appointments-time-off',
              labelKey: 'nav.appointmentsUpcomingTimeOff',
              path: routes.doctor.upcomingTimeOff,
            },
            {
              id: 'appointments-block-time-off',
              labelKey: 'nav.appointmentsBlockTimeOff',
              path: routes.doctor.blockTimeOff,
            },
            {
              // Patients' reschedule requests (ADR-049); the API's capability.
              id: 'appointments-reschedule-requests',
              labelKey: 'nav.appointmentsRescheduleRequests',
              path: routes.doctor.rescheduleRequests,
              requiredPermission: 'appointments.manageOwn',
            },
            {
              // The doctor's published online slots (DR-10); the API's capability.
              id: 'appointments-published-slots',
              labelKey: 'nav.appointmentsPublishedSlots',
              path: routes.doctor.publishedSlots,
              requiredPermission: 'appointments.manageOwn',
            },
          ],
        },
        {
          id: 'medical-records',
          labelKey: 'nav.medicalRecords',
          icon: FolderHeart,
          path: routes.doctor.medicalRecords,
          children: [
            {
              id: 'medical-records-all',
              labelKey: 'nav.medicalRecords',
              path: routes.doctor.medicalRecords,
            },
            {
              id: 'medical-records-new',
              labelKey: 'nav.medicalRecordsNew',
              path: routes.doctor.newMedicalRecord(),
              // The capability the API's record controller requires to create one.
              requiredPermission: 'records.edit',
            },
          ],
        },
        {
          id: 'assistant',
          labelKey: 'nav.assistant',
          icon: MedoraMarkIcon,
          path: routes.doctor.assistant,
          requiredPermission: 'ai.use',
          isAvailable: isAiAssistantAvailable,
        },
      ],
    },
    {
      labelKey: 'nav.section.clinical',
      items: [
        {
          id: 'my-clinic',
          labelKey: 'nav.myClinic',
          icon: Stethoscope,
          path: routes.doctor.myClinic,
        },
        {
          id: 'labs',
          labelKey: 'nav.labs',
          icon: FlaskConical,
          path: routes.doctor.labs,
          children: [
            { id: 'labs-all', labelKey: 'nav.labs', path: routes.doctor.labs },
            {
              // The existing order page (POST /lab-orders) — the same
              // destination as the Labs page's "New order" button and the
              // dashboard's "Order lab" quick action.
              id: 'labs-new',
              labelKey: 'nav.labsNew',
              path: routes.doctor.newLabOrder(),
            },
          ],
        },
        {
          id: 'pharmacy',
          labelKey: 'nav.pharmacy',
          icon: Pill,
          path: routes.doctor.pharmacy,
          children: [
            { id: 'pharmacy-all', labelKey: 'nav.pharmacyAll', path: routes.doctor.pharmacy },
            {
              id: 'pharmacy-new',
              labelKey: 'nav.pharmacyNew',
              path: routes.doctor.newPrescription(),
              requiredPermission: 'prescriptions.create',
            },
          ],
        },
      ],
    },
    {
      labelKey: 'nav.section.inbox',
      items: [
        {
          id: 'messages',
          labelKey: 'nav.messages',
          icon: MessageSquare,
          path: routes.doctor.messages,
          badgeSource: 'messages',
        },
        {
          id: 'notifications',
          labelKey: 'nav.notifications',
          icon: Bell,
          path: routes.doctor.notifications,
          badgeSource: 'notifications',
        },
        { id: 'reports', labelKey: 'nav.reports', icon: TrendingUp, path: routes.doctor.reports },
      ],
    },
  ],
  bottomTabIds: ['overview', 'patients', 'appointments', 'messages'],
  searchPlaceholderKey: 'shell.searchPlaceholder',
};

/**
 * Admin menu — the administration area's sections (Phase B). Previously the
 * area rendered its own rail inside its own shell; it now runs on the same
 * AppShell as the doctor workspace, so its navigation is plain config like
 * every other role's. Groups mirror the old rail's grouping.
 *
 * The first group is the Administrator Dashboard's own Overview (ADM-01),
 * which took `/admin` from the clinic page in Phase C; clinic operations
 * keep their own entry beneath it. The rest of UX §3 joins whichever group
 * fits the screen: System Logs (ADM-07) and Communication Monitoring
 * (ADM-06) both landed in Governance, as the platform's two oversight
 * surfaces rather than live clinic operations; Admin Reports will follow
 * when it lands.
 */
export const adminNavigation: NavigationConfig = {
  role: 'admin',
  sections: [
    {
      items: [
        {
          id: 'overview',
          labelKey: 'nav.overview',
          icon: LayoutDashboard,
          path: routes.admin.root,
          end: true,
        },
        {
          id: 'clinic',
          labelKey: 'nav.clinicOverview',
          icon: Activity,
          path: routes.admin.clinic,
        },
        /*
         * Reports (ADM-08) sits with the two overviews rather than under
         * Governance: it answers "how is the platform doing", which is the
         * same question those two answer at a shorter horizon, while
         * Governance is where an administrator goes to audit a specific thing
         * that happened.
         */
        {
          id: 'reports',
          labelKey: 'nav.reports',
          icon: ChartColumnBig,
          path: routes.admin.reports,
        },
      ],
    },
    {
      labelKey: 'nav.section.liveOperations',
      items: [
        {
          id: 'doctors',
          labelKey: 'nav.doctors',
          icon: Stethoscope,
          path: routes.admin.doctors,
          // Verifications waiting on an administrator (FE-10.10).
          badgeSource: 'pendingRequests',
        },
        {
          id: 'patients',
          labelKey: 'nav.patients',
          icon: UsersRound,
          path: routes.admin.patients,
        },
        /*
         * Appointments, Queue and Waiting Room are hospital functions: they
         * belong to the reception and Hospital Admin sidebars, and the API
         * refuses all three to a Platform Admin. The admin pages remain at
         * /admin/appointments, /admin/queue and /admin/waiting-room for an
         * administrator who follows a link or a saved landing page there.
         */
      ],
    },
    {
      labelKey: 'nav.section.peopleAndTime',
      items: [
        { id: 'staff', labelKey: 'nav.staff', icon: Users, path: routes.admin.section('staff') },
        {
          id: 'departments',
          labelKey: 'nav.departments',
          icon: Building2,
          path: routes.admin.section('departments'),
        },
        {
          id: 'shifts',
          labelKey: 'nav.shifts',
          icon: CalendarRange,
          path: routes.admin.section('shifts'),
        },
        {
          id: 'schedule',
          labelKey: 'nav.workingSchedule',
          icon: Clock,
          path: routes.admin.section('schedule'),
        },
        {
          id: 'holidays',
          labelKey: 'nav.holidays',
          icon: CalendarOff,
          path: routes.admin.section('holidays'),
        },
      ],
    },
    {
      labelKey: 'nav.section.facility',
      items: [
        /*
         * The hospital inventory (#121), read-only. The API reads it under
         * `settings.manageSystem`; the entry mirrors that, and the server
         * stays the boundary.
         */
        {
          id: 'hospitals',
          labelKey: 'nav.hospitals',
          icon: Hospital,
          path: routes.admin.section('hospitals'),
          requiredPermission: 'settings.manageSystem',
        },
        {
          /* The platform's insurer list (ADR-062 D-261-04); hospitals add coverage from it. */
          id: 'insurance',
          labelKey: 'nav.insuranceProviders',
          icon: ShieldCheck,
          path: routes.admin.section('insurance'),
          requiredPermission: 'settings.manageSystem',
        },
        { id: 'rooms', labelKey: 'nav.rooms', icon: DoorOpen, path: routes.admin.section('rooms') },
        {
          id: 'resources',
          labelKey: 'nav.resources',
          icon: Package,
          path: routes.admin.section('resources'),
        },
      ],
    },
    {
      labelKey: 'nav.section.governance',
      items: [
        {
          id: 'communications',
          labelKey: 'nav.communications',
          icon: MessagesSquare,
          path: routes.admin.communications,
        },
        {
          id: 'logs',
          labelKey: 'nav.logs',
          icon: FileSearch,
          path: routes.admin.logs,
        },
        {
          id: 'jobs',
          labelKey: 'nav.jobs',
          icon: ServerCog,
          path: routes.admin.section('jobs'),
        },
        {
          id: 'announcements',
          labelKey: 'nav.announcements',
          icon: Megaphone,
          path: routes.admin.section('announcements'),
        },
        {
          id: 'policies',
          labelKey: 'nav.policies',
          icon: ScrollText,
          path: routes.admin.section('policies'),
        },
        {
          id: 'templates',
          labelKey: 'nav.templates',
          icon: FileText,
          path: routes.admin.section('templates'),
        },
      ],
    },
  ],
  /*
   * UX §5's four admin slots (ADM-11). These were the Phase B clinic set —
   * overview · queue · waiting-room · staff — chosen when those were the
   * only admin screens that existed. With ADM-02/04/05/07 live the slots
   * were wrong rather than missing: a phone-sized admin got the clinic's
   * live-operations board and no route to doctors or the audit log. Clinic
   * operations remain one tap away under "More". Appointments held the fourth
   * slot until its entry left this menu (above); three tabs remain.
   *
   * Platform Settings is pinned in the sidebar footer, so it is not
   * repeated here. My Profile is not a sidebar item at all: it lives in the
   * navbar avatar menu, the same place the doctor workspace keeps it, so the
   * two roles reach their profile the same way and the rail does not list
   * it twice.
   */
  bottomTabIds: ['overview', 'doctors', 'logs'],
  searchPlaceholderKey: 'shell.searchPlaceholder',
};

/*
 * Staff workspaces (DEC-006a). Each lists only what its role can use against
 * the current API; the unavailable work (booking, the lab worklist, the
 * prescription queue) is stated on the role's home page, not offered as a
 * dead link. `requiredPermission` mirrors the server's own capability check,
 * so a matrix change that withdraws one also withdraws the entry — but the
 * server stays the boundary either way.
 */

export const receptionNavigation: NavigationConfig = {
  role: 'reception',
  sections: [
    {
      items: [
        {
          id: 'home',
          labelKey: 'nav.overview',
          icon: LayoutDashboard,
          path: routes.reception.root,
          end: true,
        },
        {
          id: 'appointments',
          labelKey: 'nav.appointments',
          icon: CalendarCheck,
          path: routes.reception.appointments,
          requiredPermission: 'appointments.reassign',
        },
        {
          /*
           * The desk's reschedule-request queue (ADR-049, #94). The API's
           * capability; the server then scopes the queue to the hospital the
           * receptionist works at, and refuses an account with none.
           */
          id: 'reschedule-requests',
          labelKey: 'nav.appointmentsRescheduleRequests',
          icon: CalendarClock,
          path: routes.reception.rescheduleRequests,
          requiredPermission: 'appointments.manageOwn',
        },
        /*
         * No `requiredPermission`: the server admits these two by ROLE
         * (`@Roles('admin', 'reception')` on their read endpoints), and the
         * workspace's own role guard is the matching check here.
         */
        { id: 'queue', labelKey: 'nav.queue', icon: ListOrdered, path: routes.reception.queue },
        {
          id: 'waiting-room',
          labelKey: 'nav.waitingRoom',
          icon: Armchair,
          path: routes.reception.waitingRoom,
        },
        {
          id: 'patients',
          labelKey: 'nav.patients',
          icon: Users,
          path: routes.reception.patients,
          requiredPermission: 'patients.view',
        },
      ],
    },
  ],
  bottomTabIds: ['home', 'appointments', 'patients'],
  searchPlaceholderKey: null,
};

export const laboratoryNavigation: NavigationConfig = {
  role: 'laboratory',
  sections: [
    {
      items: [
        {
          id: 'home',
          labelKey: 'nav.overview',
          icon: LayoutDashboard,
          path: routes.laboratory.root,
          end: true,
        },
        {
          id: 'catalogue',
          labelKey: 'nav.testCatalogue',
          icon: FlaskConical,
          path: routes.laboratory.catalogue,
          requiredPermission: 'labs.review',
        },
        {
          id: 'patients',
          labelKey: 'nav.patients',
          icon: Users,
          path: routes.laboratory.patients,
          requiredPermission: 'patients.view',
        },
      ],
    },
  ],
  bottomTabIds: ['home', 'catalogue', 'patients'],
  searchPlaceholderKey: null,
};

export const pharmacyNavigation: NavigationConfig = {
  role: 'pharmacy',
  sections: [
    {
      items: [
        {
          id: 'home',
          labelKey: 'nav.overview',
          icon: LayoutDashboard,
          path: routes.pharmacy.root,
          end: true,
        },
        {
          id: 'patients',
          labelKey: 'nav.patients',
          icon: Users,
          path: routes.pharmacy.patients,
          requiredPermission: 'patients.view',
        },
      ],
    },
  ],
  bottomTabIds: ['home', 'patients'],
  searchPlaceholderKey: null,
};

/**
 * The Hospital Admin workspace (#120): an administrator whose server-side
 * scope is one hospital. Only the hospital-tier screens the API serves to
 * that scope are listed; nothing here acts across hospitals.
 *
 * `role` is `admin` — there is no separate Hospital Admin role; the scope
 * comes from the session (`adminScope`). Entries carry the capability their
 * API routes require (`settings.manageSystem` for hospital administration),
 * so a matrix change that withdraws it also withdraws them. Rooms and
 * resources carry none: their routes ask only for the admin role in the
 * hospital scope (backend #260). The server stays the boundary either way.
 */
export const hospitalAdminNavigation: NavigationConfig = {
  role: 'admin',
  sections: [
    {
      items: [
        {
          id: 'home',
          labelKey: 'hospitalAdmin.nav.overview',
          icon: Building2,
          path: routes.hospitalAdmin.root,
          end: true,
        },
        {
          id: 'clinics',
          labelKey: 'hospitalAdmin.nav.clinics',
          icon: Stethoscope,
          path: routes.hospitalAdmin.clinics,
          requiredPermission: 'settings.manageSystem',
        },
        {
          id: 'locations',
          labelKey: 'hospitalAdmin.nav.locations',
          icon: MapPin,
          path: routes.hospitalAdmin.locations,
          requiredPermission: 'settings.manageSystem',
        },
        {
          id: 'departments',
          labelKey: 'hospitalAdmin.nav.departments',
          icon: Layers,
          path: routes.hospitalAdmin.departments,
          requiredPermission: 'settings.manageSystem',
        },
        {
          /* Insurance coverage (OD-14): booking checks it for insured patients. */
          id: 'insurance',
          labelKey: 'hospitalAdmin.nav.insurance',
          icon: ShieldCheck,
          path: routes.hospitalAdmin.insurance,
          requiredPermission: 'settings.manageSystem',
        },
        {
          /*
           * Rooms and resources (#120): hospital-owned since backend #260.
           * The API asks only for the admin role, so no capability gates them.
           */
          id: 'rooms',
          labelKey: 'nav.rooms',
          icon: DoorOpen,
          path: routes.hospitalAdmin.rooms,
        },
        {
          id: 'resources',
          labelKey: 'nav.resources',
          icon: Package,
          path: routes.hospitalAdmin.resources,
        },
        {
          /*
           * Shifts, working week, holidays, announcements, policies (#120):
           * hospital-owned since #261 (D-02). Like rooms, the API asks only
           * for the admin role in the hospital scope.
           */
          id: 'shifts',
          labelKey: 'nav.shifts',
          icon: CalendarRange,
          path: routes.hospitalAdmin.shifts,
        },
        {
          id: 'schedule',
          labelKey: 'nav.workingSchedule',
          icon: Clock,
          path: routes.hospitalAdmin.schedule,
        },
        {
          id: 'holidays',
          labelKey: 'nav.holidays',
          icon: CalendarOff,
          path: routes.hospitalAdmin.holidays,
        },
        {
          id: 'announcements',
          labelKey: 'nav.announcements',
          icon: Megaphone,
          path: routes.hospitalAdmin.announcements,
        },
        {
          id: 'policies',
          labelKey: 'nav.policies',
          icon: ScrollText,
          path: routes.hospitalAdmin.policies,
        },
        {
          /*
           * Queue and waiting room (#120, #122): admin-only writes, all
           * `@HospitalScope()`, so this workspace is where they are made.
           */
          id: 'queue',
          labelKey: 'nav.queue',
          icon: ListOrdered,
          path: routes.hospitalAdmin.queue,
        },
        {
          id: 'waiting-room',
          labelKey: 'nav.waitingRoom',
          icon: Armchair,
          path: routes.hospitalAdmin.waitingRoom,
        },
        {
          /*
           * This hospital's appointment book (#120): `/admin/appointments` is
           * `can:appointments.reassign` + `@HospitalScope()`, the same
           * capability the route guard checks. Cancel needs its own
           * capability as well and is gated on screen.
           */
          id: 'appointments',
          labelKey: 'nav.appointments',
          shortLabelKey: 'nav.short.appointments',
          icon: CalendarCheck,
          path: routes.hospitalAdmin.appointments,
          requiredPermission: 'appointments.reassign',
        },
        {
          /*
           * Staffing (#120 Part B): doctor employments (`doctors.manage`) and
           * staff affiliations (`roles.manage`). No single capability gates
           * the page; it shows each part for its own and explains a missing one.
           */
          id: 'staffing',
          labelKey: 'hospitalAdmin.nav.staffing',
          icon: UsersRound,
          path: routes.hospitalAdmin.staffing,
        },
        {
          /*
           * Staff-mediated account linking (#125, ADR-048). The API is
           * hospital-tier (a Platform Admin is refused), so the entry lives
           * here and not in /admin.
           */
          id: 'account-linking',
          labelKey: 'hospitalAdmin.nav.accountLinking',
          icon: Link2,
          path: routes.hospitalAdmin.accountLinking,
          requiredPermission: 'patients.manageAccounts',
        },
        {
          /*
           * The record issues doctors report (API §6.9). The API asks only
           * for the admin role in the hospital scope.
           */
          id: 'record-issues',
          labelKey: 'hospitalAdmin.nav.recordIssues',
          icon: FileWarning,
          path: routes.hospitalAdmin.recordIssues,
        },
        {
          /*
           * This hospital's audit log (#120): `GET /audit-events` is
           * `can:logs.view` + `@HospitalScope()`, and the server returns only
           * this hospital's events.
           */
          id: 'audit',
          labelKey: 'admin.section.logs',
          icon: ScrollText,
          path: routes.hospitalAdmin.audit,
          requiredPermission: 'logs.view',
        },
        {
          /*
           * Hospital reports (#120, ADR-061 D9): unavailable. Every `/reports`
           * route is doctor-own, so the page states the dependency (#289) and
           * calls no API. No capability gates a page that reads nothing.
           */
          id: 'reports',
          labelKey: 'nav.reports',
          icon: ChartColumnBig,
          path: routes.hospitalAdmin.reports,
        },
      ],
    },
  ],
  bottomTabIds: ['home', 'clinics', 'locations', 'departments'],
  searchPlaceholderKey: null,
};
