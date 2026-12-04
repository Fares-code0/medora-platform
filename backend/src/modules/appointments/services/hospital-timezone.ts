/**
 * The IANA zone a hospital's payloads are served in (issue #77, audit R-07).
 *
 * `hospitals.timezone` defaults to `UTC` and the hospital write path validates
 * it, but a row written by hand or by an older release could hold a name this
 * runtime cannot format. The wire never carries one: an unusable value is
 * served as `UTC`, which is the value that makes a client render exactly what
 * the server stored (every timestamp on the wire is UTC).
 */
export function servedHospitalTimezone(stored: string | null | undefined): string {
  if (typeof stored !== 'string' || stored.length === 0) return 'UTC';
  try {
    new Intl.DateTimeFormat('en', { timeZone: stored });
    return stored;
  } catch {
    return 'UTC';
  }
}

// ─── The hospital's zone as the source of truth (D8) ───────────────────────
//
// Every rule that is stated against a wall clock — "today", the weekly grid,
// "past midnight", the slot-date gate on completing a visit — is evaluated in
// the zone of the hospital the appointment (or the doctor's current
// employment) belongs to. Not the doctor's "default" hospital, not the
// patient's device, not one zone per doctor, and not the server's.
//
// A row with no hospital (legacy: `appointments.hospital_id` is nullable, new
// writes always stamp it) or an unusable stored zone falls back to the
// platform-configured localization zone, never the server's. The fallback is
// explicit: it is logged (no identifiers) and reported as
// `source: 'platform_fallback'`, which staff payloads carry as
// `timezoneSource`.

import { Inject, Injectable, Logger } from '@nestjs/common';

import { PrismaService, runAsSystem } from '../../../shared/database';

import { CLINIC_TIMEZONE, type ClinicTimezoneSource } from './clinic-timezone';

export type TimezoneSource = 'hospital' | 'platform_fallback';

export interface HospitalZone {
  readonly id: string;
  readonly name: string;
  /** The served IANA zone of the hospital. */
  readonly timezone: string;
}

export interface ResolvedTimezone {
  /** The IANA zone the rules are evaluated in. */
  readonly timeZone: string;
  readonly source: TimezoneSource;
  /**
   * The hospital the zone is served for; `null` when the row has no hospital
   * or it cannot be read. On an unusable stored zone it is still present, with
   * `timezone` equal to the fallback zone actually used.
   */
  readonly hospital: HospitalZone | null;
}

/** `true` when this runtime can format in `zone`. */
export function isUsableTimeZone(zone: unknown): zone is string {
  if (typeof zone !== 'string' || zone.length === 0) return false;
  try {
    new Intl.DateTimeFormat('en', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

/** The explicit fallback: the platform's zone, or UTC when that is unusable too. */
export function platformFallback(platformZone: string): ResolvedTimezone {
  return {
    timeZone: isUsableTimeZone(platformZone) ? platformZone : 'UTC',
    source: 'platform_fallback',
    hospital: null,
  };
}

/** Minimum gap between two fallback warnings of the same reason, per process. */
export const FALLBACK_WARN_INTERVAL_MS = 5 * 60_000;

/**
 * Process-local throttle for the fallback warning: one line per reason per
 * interval, carrying how many were folded in since the last one (a count, no
 * identifiers), so a legacy null-hospital row read on every request does not
 * flood the log yet the condition stays visible and countable.
 */
export class FallbackWarnThrottle {
  private readonly last = new Map<string, { at: number; suppressed: number }>();

  constructor(
    private readonly intervalMs: number = FALLBACK_WARN_INTERVAL_MS,
    private readonly now: () => number = Date.now,
  ) {}

  /** The suppressed count to report when this call may log, or `null` when it must stay quiet. */
  take(reason: string): number | null {
    const now = this.now();
    const entry = this.last.get(reason);
    if (entry !== undefined && now - entry.at < this.intervalMs) {
      entry.suppressed += 1;
      return null;
    }
    this.last.set(reason, { at: now, suppressed: 0 });
    return entry?.suppressed ?? 0;
  }
}

const fallbackWarnThrottle = new FallbackWarnThrottle();

@Injectable()
export class HospitalTimezoneResolver {
  private readonly logger = new Logger(HospitalTimezoneResolver.name);

  constructor(
    private readonly prisma: PrismaService,
    @Inject(CLINIC_TIMEZONE) private readonly platform: ClinicTimezoneSource,
  ) {}

  /**
   * The zone of one hospital; `null` or an unreadable hospital is the platform
   * fallback with `hospital: null`. A readable hospital with an unusable stored
   * zone is the platform fallback too, but keeps `hospital: {id, name,
   * timezone: <the fallback zone used>}`.
   */
  async forHospital(hospitalId: string | null): Promise<ResolvedTimezone> {
    return (await this.forHospitals([hospitalId])).get(hospitalId) as ResolvedTimezone;
  }

  /**
   * The zones of several hospitals in one read — the per-request cache for a
   * page of appointments. Every id asked for (and `null`) has an entry.
   */
  async forHospitals(
    ids: readonly (string | null)[],
  ): Promise<ReadonlyMap<string | null, ResolvedTimezone>> {
    const wanted = [...new Set(ids.filter((id): id is string => id !== null))];
    const rows =
      wanted.length === 0
        ? []
        : await runAsSystem(
            async () =>
              await this.prisma.hospital.findMany({
                where: { id: { in: wanted } },
                select: { id: true, name: true, timezone: true },
              }),
          );
    const byId = new Map(rows.map((row) => [row.id, row]));

    const out = new Map<string | null, ResolvedTimezone>();
    let fallback: ResolvedTimezone | undefined;
    const platformZone = async (reason: string): Promise<ResolvedTimezone> => {
      const suppressed = fallbackWarnThrottle.take(reason);
      if (suppressed !== null) {
        this.logger.warn(
          `Using the platform timezone: ${reason}` +
            (suppressed > 0 ? ` (${String(suppressed)} more since the last notice)` : ''),
        );
      }
      fallback ??= platformFallback(await this.platform.current());
      return fallback;
    };

    for (const id of new Set(ids)) {
      if (id === null) {
        out.set(null, await platformZone('the record has no hospital (legacy row)'));
        continue;
      }
      const row = byId.get(id);
      if (row === undefined) {
        out.set(id, await platformZone('the hospital could not be read'));
      } else if (!isUsableTimeZone(row.timezone)) {
        // The hospital is readable, only its stored zone is not: keep its
        // identity and carry the zone actually used (the platform fallback),
        // so `hospital.timezone` always agrees with `timeZone`.
        const used = await platformZone('a hospital holds an unusable timezone');
        out.set(id, {
          ...used,
          hospital: { id: row.id, name: row.name, timezone: used.timeZone },
        });
      } else {
        out.set(id, {
          timeZone: row.timezone,
          source: 'hospital',
          hospital: { id: row.id, name: row.name, timezone: row.timezone },
        });
      }
    }

    return out;
  }

  /**
   * The zone of the hospital the doctor is employed at now (the one active
   * employment, DR-10). A doctor with none is the platform fallback.
   */
  async forDoctor(doctorId: string): Promise<ResolvedTimezone & { readonly hospitalId: string | null }> {
    const employment = await runAsSystem(
      async () =>
        await this.prisma.doctorEmployment.findFirst({
          where: { doctorId, endedAt: null },
          select: { hospitalId: true },
        }),
    );
    const hospitalId = employment?.hospitalId ?? null;

    return { ...(await this.forHospital(hospitalId)), hospitalId };
  }
}
