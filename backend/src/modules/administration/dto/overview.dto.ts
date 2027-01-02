/** The figures of `GET /administration/overview` (API §18.1). */
export const OVERVIEW_FIGURES = [
  'todaysPatients',
  'todaysAppointments',
  'waiting',
  'queueLength',
  'completed',
  'cancelled',
  'doctorUtilization',
  'averageWaitingMinutes',
  'clinicOccupancy',
  'hourlyActivity',
] as const;

export type OverviewFigure = (typeof OVERVIEW_FIGURES)[number];

/** A figure that is not available is `null`, which is not zero, and named in `unavailable`. */
export interface ClinicOverviewView {
  readonly todaysPatients: number | null;
  readonly todaysAppointments: number | null;
  readonly waiting: number | null;
  readonly queueLength: number | null;
  readonly completed: number | null;
  readonly cancelled: number | null;
  /** Percent. */
  readonly doctorUtilization: number | null;
  readonly averageWaitingMinutes: number | null;
  /** Percent of rooms occupied. */
  readonly clinicOccupancy: number | null;
  /** Appointments per UTC hour, 24 entries. */
  readonly hourlyActivity: readonly number[] | null;
  /** The UTC day the figures are for. */
  readonly range: { readonly from: string; readonly to: string };
  /** The figures that are not available; today all of them. */
  readonly unavailable: readonly OverviewFigure[];
  /** Why; `null` when `unavailable` is empty. */
  readonly unavailableReason: 'cross_hospital_figures_not_approved' | null;
}
