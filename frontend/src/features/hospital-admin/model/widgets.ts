import { Building2, ChartBar, Layers, MapPin, Stethoscope, UserCheck, Users } from 'lucide-react';

import {
  withLocalizedCopy,
  withLocalizedLabel,
  type DashboardWidgetDefinition,
  type DashboardWidgetGroupDefinition,
} from '@/components/patterns';

import {
  ActiveDoctorsWidget,
  ActiveStaffWidget,
  ClinicsTotalWidget,
  DepartmentsTotalWidget,
  HospitalProfileWidget,
  HospitalStructureWidget,
  LocationsTotalWidget,
} from '../components/HospitalWidgets';

/**
 * The Hospital Admin Overview's widget catalogue — the one list its page,
 * its customize drawer and its persisted selection are driven by, on the
 * shared dashboard contract (`components/patterns/dashboard`) the Doctor and
 * Admin Overviews use.
 *
 * Every widget reads an endpoint the landing page already called before it
 * became a dashboard, confined by the server to the session's hospital:
 * the hospital profile, the clinic / location / department totals
 * (`totalItems` of a one-row page), and the doctor-employment and
 * staff-affiliation rosters' active totals. Nothing is computed client-side
 * beyond putting those totals side by side, and nothing is invented to fill
 * the catalogue: there is no hospital-scoped activity or appointment figure
 * for an administrator (#289), so none appears.
 *
 * `requiredPermission` is the capability the widget's endpoint requires, so a
 * widget that could only show a refusal is not offered. The server still
 * decides every request.
 */

export const HOSPITAL_WIDGET_IDS = [
  'hospital-profile',
  'total-clinics',
  'total-locations',
  'total-departments',
  'active-doctors',
  'active-staff',
  'hospital-structure',
] as const;

export type HospitalWidgetId = (typeof HOSPITAL_WIDGET_IDS)[number];

/**
 * What a hospital administrator who has never customized sees: exactly five
 * widgets (pinned by the catalogue test) — the hospital's profile, its three
 * structural totals and its active doctors. A user without a widget's
 * capability does not see that widget, so they may see fewer.
 */
export const DEFAULT_HOSPITAL_WIDGET_IDS = [
  'hospital-profile',
  'total-clinics',
  'total-locations',
  'total-departments',
  'active-doctors',
] as const satisfies readonly HospitalWidgetId[];

export const HOSPITAL_WIDGET_GROUPS = [
  withLocalizedLabel({
    id: 'hospital',
    labelKey: 'hospitalAdmin.group.hospital',
    tone: 'bg-primary-subtle text-primary',
  } as const),
  withLocalizedLabel({
    id: 'workforce',
    labelKey: 'hospitalAdmin.group.workforce',
    tone: 'bg-info-subtle text-info',
  } as const),
] as const satisfies readonly DashboardWidgetGroupDefinition[];

export type HospitalWidgetGroup = (typeof HOSPITAL_WIDGET_GROUPS)[number]['id'];

export type HospitalWidgetDefinition = DashboardWidgetDefinition<
  HospitalWidgetId,
  HospitalWidgetGroup
>;

export const HOSPITAL_WIDGETS: readonly HospitalWidgetDefinition[] = [
  withLocalizedCopy({
    id: 'hospital-profile',
    titleKey: 'hospitalAdmin.profile.title',
    descriptionKey: 'hospitalAdmin.widget.profile.description',
    icon: Building2,
    size: 'wide',
    group: 'hospital',
    requiredPermission: 'settings.manageSystem',
    component: HospitalProfileWidget,
  }),
  withLocalizedCopy({
    id: 'total-clinics',
    titleKey: 'hospitalAdmin.nav.clinics',
    descriptionKey: 'hospitalAdmin.widget.clinics.description',
    icon: Stethoscope,
    size: 'compact',
    group: 'hospital',
    requiredPermission: 'settings.manageSystem',
    component: ClinicsTotalWidget,
  }),
  withLocalizedCopy({
    id: 'total-locations',
    titleKey: 'hospitalAdmin.nav.locations',
    descriptionKey: 'hospitalAdmin.widget.locations.description',
    icon: MapPin,
    size: 'compact',
    group: 'hospital',
    requiredPermission: 'settings.manageSystem',
    component: LocationsTotalWidget,
  }),
  withLocalizedCopy({
    id: 'total-departments',
    titleKey: 'hospitalAdmin.nav.departments',
    descriptionKey: 'hospitalAdmin.widget.departments.description',
    icon: Layers,
    size: 'compact',
    group: 'hospital',
    requiredPermission: 'settings.manageSystem',
    component: DepartmentsTotalWidget,
  }),
  withLocalizedCopy({
    id: 'active-doctors',
    titleKey: 'hospitalAdmin.widget.doctors.title',
    descriptionKey: 'hospitalAdmin.widget.doctors.description',
    icon: UserCheck,
    size: 'compact',
    group: 'workforce',
    requiredPermission: 'doctors.manage',
    component: ActiveDoctorsWidget,
  }),
  withLocalizedCopy({
    id: 'active-staff',
    titleKey: 'hospitalAdmin.widget.staff.title',
    descriptionKey: 'hospitalAdmin.widget.staff.description',
    icon: Users,
    size: 'compact',
    group: 'workforce',
    requiredPermission: 'roles.manage',
    component: ActiveStaffWidget,
  }),
  withLocalizedCopy({
    id: 'hospital-structure',
    titleKey: 'hospitalAdmin.home.unitsHeading',
    descriptionKey: 'hospitalAdmin.widget.structure.description',
    icon: ChartBar,
    size: 'standard',
    group: 'hospital',
    requiredPermission: 'settings.manageSystem',
    component: HospitalStructureWidget,
  }),
];

const BY_ID = new Map<string, HospitalWidgetDefinition>(
  HOSPITAL_WIDGETS.map((widget) => [widget.id, widget]),
);

export function isHospitalWidgetId(value: unknown): value is HospitalWidgetId {
  return typeof value === 'string' && BY_ID.has(value);
}

export function getHospitalWidget(id: HospitalWidgetId): HospitalWidgetDefinition {
  const widget = BY_ID.get(id);
  // Unreachable for a narrowed id; the catalogue test pins it.
  if (!widget) throw new Error(`Unknown hospital dashboard widget: ${id}`);
  return widget;
}
