/**
 * Who fires the schedules (#138).
 *
 * A pure classification of the three settings that decide scheduler
 * ownership. It reports what the *configuration* claims; nothing here can
 * observe other replicas, so `single-instance-declared` is an operator's
 * attestation, not a verified fact.
 *
 * - `disabled` — `JOBS_ENABLED=false`: this instance never fires.
 * - `broker` — `JOBS_DRIVER=bullmq`: Redis claims each occurrence once.
 * - `single-instance-declared` — inline timers, and the operator declared
 *   (`JOBS_INLINE_SINGLE_INSTANCE=true`) that this is the only firing process.
 * - `unsafe-unknown` — inline timers, firing, undeclared. Every replica with
 *   this configuration fires every schedule. Production refuses to boot in
 *   this state; other environments may run it.
 */
export type SchedulerTopology = 'broker' | 'single-instance-declared' | 'disabled' | 'unsafe-unknown';

export interface SchedulerOwnership {
  readonly driver: 'inline' | 'bullmq';
  /** True when this instance starts the driver and so fires schedules. */
  readonly firingEnabled: boolean;
  readonly topology: SchedulerTopology;
}

export function classifySchedulerOwnership(settings: {
  readonly driver: 'inline' | 'bullmq';
  readonly enabled: boolean;
  readonly inlineSingleInstance: boolean;
}): SchedulerOwnership {
  const { driver, enabled, inlineSingleInstance } = settings;

  let topology: SchedulerTopology;

  if (!enabled) topology = 'disabled';
  else if (driver === 'bullmq') topology = 'broker';
  else topology = inlineSingleInstance ? 'single-instance-declared' : 'unsafe-unknown';

  return { driver, firingEnabled: enabled, topology };
}
