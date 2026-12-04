/**
 * Queue and broker health (#137, criterion 5).
 *
 * The jobs screen already separates two things: the counters this process
 * kept (`processLocal`) and the durable failed-job record
 * (`deadLettersDurable`, ADR-051). This is the third: what the **queue**
 * itself looks like — whether the broker answers, how many jobs sit in
 * which state, whether anything consumes them, and how long the oldest
 * waiting job has waited.
 *
 * It is an observation through the port (`JobQueuePort.health()`), so the
 * administration service never learns which driver is bound, and a broker
 * outage is an answer (`unavailable`), never an exception: the rest of the
 * jobs view — the registry, the counters, the dead letters — is still true
 * while Redis is down, and an operator needs it most then.
 *
 * ## The status is derived here, from the observation, by one pure function
 *
 * · `not_applicable` — the inline driver: there is no broker to ask.
 * · `unavailable` — the broker did not answer a `PING` within the probe
 *   timeout. Infrastructure, not an application error.
 * · `degraded` — the broker answered, but: the counts could not be read,
 *   no worker is connected to the queue (nothing will consume what is
 *   enqueued), or the oldest waiting job has waited past
 *   `QUEUE_BACKLOG_DEGRADED_MS`.
 * · `ok` — otherwise.
 *
 * The broker's own `failed` count is reported and deliberately **not** a
 * reason: BullMQ keeps up to 200 failed jobs per name (`removeOnFail`), so
 * it is history, not a current fault. The durable dead letters are the
 * record an operator acts on.
 */

/** The longest one health probe may take, connection included (ms). */
export const QUEUE_PROBE_TIMEOUT_MS = 1_500;

/** A waiting job older than this means the queue is not keeping up (ms). */
export const QUEUE_BACKLOG_DEGRADED_MS = 5 * 60_000;

export type QueueHealthStatus = 'ok' | 'degraded' | 'unavailable' | 'not_applicable';

export type QueueHealthReason =
  'broker_unreachable' | 'counts_unavailable' | 'no_workers' | 'backlog';

export interface QueueJobCounts {
  readonly waiting: number;
  readonly active: number;
  readonly delayed: number;
  readonly failed: number;
  readonly completed: number;
}

/** What a driver observed. Every field after `driver` is `null` when unknown. */
export interface QueueObservation {
  readonly driver: 'inline' | 'bullmq';
  /** `null` for the inline driver, which has no broker. */
  readonly brokerReachable: boolean | null;
  readonly brokerLatencyMs: number | null;
  readonly counts: QueueJobCounts | null;
  /** Workers connected to the queue; `null` when the broker cannot say. */
  readonly workers: number | null;
  readonly oldestWaitingAgeMs: number | null;
}

export interface QueueHealth extends QueueObservation {
  readonly status: QueueHealthStatus;
  readonly reasons: readonly QueueHealthReason[];
  readonly checkedAt: Date;
}

/** Pure: the status and the reasons for one observation. */
export function classifyQueueHealth(
  observation: QueueObservation,
  checkedAt: Date = new Date(),
): QueueHealth {
  if (observation.driver === 'inline') {
    return { ...observation, status: 'not_applicable', reasons: [], checkedAt };
  }

  if (observation.brokerReachable !== true) {
    return {
      ...observation,
      // Nothing read from a broker that did not answer is reported.
      brokerReachable: false,
      counts: null,
      workers: null,
      oldestWaitingAgeMs: null,
      status: 'unavailable',
      reasons: ['broker_unreachable'],
      checkedAt,
    };
  }

  const reasons: QueueHealthReason[] = [];

  if (observation.counts === null) reasons.push('counts_unavailable');
  if (observation.workers === 0) reasons.push('no_workers');
  if (
    observation.oldestWaitingAgeMs !== null &&
    observation.oldestWaitingAgeMs > QUEUE_BACKLOG_DEGRADED_MS
  ) {
    reasons.push('backlog');
  }

  return { ...observation, status: reasons.length === 0 ? 'ok' : 'degraded', reasons, checkedAt };
}

/** The answer when a probe itself failed or timed out: the broker is not answering. */
export function unreachableObservation(driver: 'bullmq'): QueueObservation {
  return {
    driver,
    brokerReachable: false,
    brokerLatencyMs: null,
    counts: null,
    workers: null,
    oldestWaitingAgeMs: null,
  };
}
