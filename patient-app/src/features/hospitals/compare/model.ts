import type { PagedResult } from '@/api/paged';

/**
 * Compare Hospitals — the model and its pure rules.
 *
 * The server answers one row per doctor (`GET /patient/discovery/search`);
 * the screen compares hospitals. Everything that turns the first into the
 * second lives here, as plain functions, so the rules are tested without
 * rendering anything:
 *
 * - `groupByHospital` folds doctor rows into one entry per hospital;
 * - `filterComparisons` applies the two display filters;
 * - `sortComparisons` orders hospitals deterministically.
 *
 * None of this is a security boundary. The server decides which doctors
 * and hospitals a patient may see; these only arrange what it returned.
 */

/** One doctor row, narrowed to what the comparison reads. */
export interface DiscoveryRow {
  /** The doctor's id — unique per row, which is what paging merges on. */
  readonly id: string;
  readonly hospital: { readonly id: string; readonly name: string };
  readonly location: HospitalPlace | null;
  readonly doctorName: string;
  readonly specialty: string;
  readonly distanceKm: number | null;
  readonly nextSlot: { readonly startsAt: string; readonly timezone: string } | null;
  /** `null` when the patient has no active policy: nothing to say. */
  readonly covered: boolean | null;
}

export interface HospitalPlace {
  readonly name: string;
  readonly addressLine1: string;
  readonly city: string;
}

export interface DiscoverySearchParams {
  readonly q?: string | undefined;
  readonly hospitalId?: string | undefined;
  readonly near?: string | undefined;
  readonly sort: ComparisonSort;
  readonly page?: number | undefined;
}

export interface DiscoveryService {
  search(params: DiscoverySearchParams): Promise<PagedResult<DiscoveryRow>>;
}

export type ComparisonSort = 'nextAvailable' | 'name' | 'distance';

/** One hospital, as the comparison shows it. */
export interface HospitalComparison {
  readonly id: string;
  readonly name: string;
  readonly place: HospitalPlace | null;
  /** The nearest the server reported for this hospital, or `null`. */
  readonly distanceKm: number | null;
  /** The earliest free slot among this hospital's matching doctors. */
  readonly nextSlot: {
    readonly startsAt: string;
    readonly timezone: string;
    readonly doctorName: string;
  } | null;
  /** How many of the loaded doctors practise here. */
  readonly doctorCount: number;
  /** Coverage under the patient's own policy, or `null` with no policy. */
  readonly covered: boolean | null;
}

export interface ComparisonFilters {
  /** Only hospitals with a confirmed free slot. */
  readonly availableOnly: boolean;
  /** Only hospitals the patient's own policy covers. */
  readonly coveredOnly: boolean;
}

/** ISO instants compare correctly as numbers, not as strings in any zone. */
function instant(iso: string): number {
  return Date.parse(iso);
}

/**
 * Folds doctor rows into hospitals, in the order each hospital first
 * appears. A hospital's next slot is the earliest of its doctors'; its
 * distance is the smallest reported; it is "covered" if any row says so
 * (coverage is per hospital, so the rows agree when they say anything).
 */
export function groupByHospital(rows: readonly DiscoveryRow[]): HospitalComparison[] {
  const byId = new Map<string, HospitalComparison>();

  for (const row of rows) {
    const current = byId.get(row.hospital.id);
    const rowSlot = row.nextSlot === null ? null : { ...row.nextSlot, doctorName: row.doctorName };

    if (current === undefined) {
      byId.set(row.hospital.id, {
        id: row.hospital.id,
        name: row.hospital.name,
        place: row.location,
        distanceKm: row.distanceKm,
        nextSlot: rowSlot,
        doctorCount: 1,
        covered: row.covered,
      });
      continue;
    }

    byId.set(row.hospital.id, {
      ...current,
      place: current.place ?? row.location,
      distanceKm: smaller(current.distanceKm, row.distanceKm),
      nextSlot: earlier(current.nextSlot, rowSlot),
      doctorCount: current.doctorCount + 1,
      covered:
        current.covered === true || row.covered === true ? true : (current.covered ?? row.covered),
    });
  }

  return [...byId.values()];
}

function smaller(a: number | null, b: number | null): number | null {
  if (a === null) return b;
  if (b === null) return a;
  return Math.min(a, b);
}

function earlier<T extends { readonly startsAt: string }>(a: T | null, b: T | null): T | null {
  if (a === null) return b;
  if (b === null) return a;
  return instant(b.startsAt) < instant(a.startsAt) ? b : a;
}

export function filterComparisons(
  hospitals: readonly HospitalComparison[],
  filters: ComparisonFilters,
): HospitalComparison[] {
  return hospitals.filter(
    (hospital) =>
      (!filters.availableOnly || hospital.nextSlot !== null) &&
      (!filters.coveredOnly || hospital.covered === true),
  );
}

/** Missing values go last, whatever the direction: they are not "zero". */
function nullsLast(a: number | null, b: number | null): number {
  if (a === null && b === null) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return a - b;
}

/**
 * Deterministic: every key ends in the hospital name (in the patient's
 * language's collation) and then the id, so two hospitals never swap
 * places between renders. Hospitals with no confirmed slot, or no
 * reported distance, sort after every hospital that has one.
 */
export function sortComparisons(
  hospitals: readonly HospitalComparison[],
  sort: ComparisonSort,
  locale: string,
): HospitalComparison[] {
  const byName = (a: HospitalComparison, b: HospitalComparison) =>
    a.name.localeCompare(b.name, locale) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

  const primary = (a: HospitalComparison, b: HospitalComparison): number => {
    switch (sort) {
      case 'nextAvailable':
        return nullsLast(
          a.nextSlot === null ? null : instant(a.nextSlot.startsAt),
          b.nextSlot === null ? null : instant(b.nextSlot.startsAt),
        );
      case 'distance':
        return nullsLast(a.distanceKm, b.distanceKm);
      case 'name':
        return 0;
    }
  };

  return [...hospitals].sort((a, b) => primary(a, b) || byName(a, b));
}
