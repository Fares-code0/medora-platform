import { describe, expect, it } from 'vitest';

import {
  QUEUE_BACKLOG_DEGRADED_MS,
  classifyQueueHealth,
  unreachableObservation,
  type QueueObservation,
} from './queue-health';

const at = new Date('2026-12-04T12:00:00Z');

const healthy: QueueObservation = {
  driver: 'bullmq',
  brokerReachable: true,
  brokerLatencyMs: 2,
  counts: { waiting: 0, active: 1, delayed: 7, failed: 3, completed: 40 },
  workers: 2,
  oldestWaitingAgeMs: null,
};

describe('classifyQueueHealth (#137)', () => {
  it('is not_applicable for the inline driver, with no reasons', () => {
    const health = classifyQueueHealth(
      { ...unreachableObservation('bullmq'), driver: 'inline', brokerReachable: null },
      at,
    );

    expect(health).toMatchObject({ status: 'not_applicable', reasons: [], brokerReachable: null });
    expect(health.checkedAt).toBe(at);
  });

  it('is ok when the broker answers, counts are read and a worker is connected', () => {
    expect(classifyQueueHealth(healthy, at)).toMatchObject({ status: 'ok', reasons: [] });
  });

  it('does not treat the broker failed set as a fault: it is retained history', () => {
    const counts = { waiting: 0, active: 0, delayed: 0, failed: 200, completed: 0 };

    expect(classifyQueueHealth({ ...healthy, counts }, at).status).toBe('ok');
  });

  it('is unavailable when the broker did not answer, and reports nothing read from it', () => {
    const health = classifyQueueHealth({ ...healthy, brokerReachable: false }, at);

    expect(health).toMatchObject({
      status: 'unavailable',
      reasons: ['broker_unreachable'],
      brokerReachable: false,
      counts: null,
      workers: null,
      oldestWaitingAgeMs: null,
    });
  });

  it('treats an unknown reachability on the bullmq driver as unavailable', () => {
    expect(classifyQueueHealth({ ...healthy, brokerReachable: null }, at).status).toBe(
      'unavailable',
    );
  });

  it('is degraded when the counts could not be read', () => {
    expect(classifyQueueHealth({ ...healthy, counts: null }, at)).toMatchObject({
      status: 'degraded',
      reasons: ['counts_unavailable'],
    });
  });

  it('is degraded when no worker consumes the queue', () => {
    expect(classifyQueueHealth({ ...healthy, workers: 0 }, at)).toMatchObject({
      status: 'degraded',
      reasons: ['no_workers'],
    });
  });

  it('does not count an unknown worker count as none', () => {
    expect(classifyQueueHealth({ ...healthy, workers: null }, at).status).toBe('ok');
  });

  it('is degraded by a backlog only past the threshold', () => {
    const atLimit = { ...healthy, oldestWaitingAgeMs: QUEUE_BACKLOG_DEGRADED_MS };
    const past = { ...healthy, oldestWaitingAgeMs: QUEUE_BACKLOG_DEGRADED_MS + 1 };

    expect(classifyQueueHealth(atLimit, at).status).toBe('ok');
    expect(classifyQueueHealth(past, at)).toMatchObject({
      status: 'degraded',
      reasons: ['backlog'],
    });
  });

  it('lists every reason that applies', () => {
    const health = classifyQueueHealth(
      { ...healthy, counts: null, workers: 0, oldestWaitingAgeMs: QUEUE_BACKLOG_DEGRADED_MS * 2 },
      at,
    );

    expect(health.reasons).toEqual(['counts_unavailable', 'no_workers', 'backlog']);
  });
});
