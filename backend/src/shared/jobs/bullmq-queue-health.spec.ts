import { randomUUID } from 'node:crypto';
import { createServer, Socket, type AddressInfo, type Server } from 'node:net';

import { Queue } from 'bullmq';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { BullmqJobQueue } from './bullmq-job-queue';
import { InMemoryDeadLetterStore } from './dead-letter.store';
import { JobMetricsService } from './job-metrics.service';
import { JobRegistry } from './job-registry.service';
import { JobRunner } from './job-runner.service';
import { everyMinutes } from './job-schedule';
import { QUEUE_PROBE_TIMEOUT_MS } from './queue-health';

/**
 * `BullmqJobQueue.health()` against a real broker (#137, criterion 5).
 *
 * A queue name of its own per run, so this file and
 * `bullmq-job-queue.spec.ts` (which obliterates `medora-jobs`) cannot see
 * each other's jobs when the suite runs them in parallel on one Redis.
 */
const REDIS_URL = process.env['REDIS_URL'] ?? 'redis://localhost:6379';
const QUEUE = `medora-jobs-health-${randomUUID().slice(0, 8)}`;

function driver(redisUrl = REDIS_URL, registry = new JobRegistry()): BullmqJobQueue {
  return new BullmqJobQueue(
    registry,
    new JobRunner(new JobMetricsService(), new InMemoryDeadLetterStore()),
    redisUrl,
    {},
    QUEUE,
  );
}

let inspector: Queue;

beforeAll(async () => {
  inspector = new Queue(QUEUE, { connection: { url: REDIS_URL } });
  await inspector.obliterate({ force: true });
});

afterAll(async () => {
  await inspector.obliterate({ force: true });
  await inspector.close();
});

describe('BullmqJobQueue.health (real Redis)', () => {
  it('reports the counts, the oldest waiting job and no workers, without start()', async () => {
    await inspector.add('test.waiting', {}, { timestamp: Date.now() - 60_000 });
    await inspector.add('test.waiting', {});
    await inspector.add('test.delayed', {}, { delay: 3_600_000 });

    const health = await driver().health();

    expect(health.driver).toBe('bullmq');
    expect(health.brokerReachable).toBe(true);
    expect(health.brokerLatencyMs).toBeGreaterThanOrEqual(0);
    expect(health.counts).toEqual({ waiting: 2, active: 0, delayed: 1, failed: 0, completed: 0 });
    expect(health.workers).toBe(0);
    expect(health.oldestWaitingAgeMs).toBeGreaterThanOrEqual(60_000);
    // Reachable, but nothing consumes the queue.
    expect(health.status).toBe('degraded');
    expect(health.reasons).toEqual(['no_workers']);

    await inspector.obliterate({ force: true });
  });

  it('is ok once a worker is connected and nothing waits', async () => {
    const registry = new JobRegistry();
    registry.register({
      name: 'test.health-sweep',
      summary: 'a sweep',
      schedule: everyMinutes(60),
      retry: { attempts: 1, backoff: 'fixed', delayMs: 0, maxDelayMs: 0 },
      timeoutMs: 5_000,
      handler: () => Promise.resolve({}),
    });
    const queue = driver(REDIS_URL, registry);

    await queue.start();
    try {
      const health = await queue.health();

      expect(health.workers).toBeGreaterThanOrEqual(1);
      expect(health.counts?.waiting).toBe(0);
      // The scheduler's next iteration waits as a delayed job.
      expect(health.counts?.delayed).toBe(1);
      expect(health.status).toBe('ok');
      expect(health.reasons).toEqual([]);
    } finally {
      await queue.stop();
      await inspector.obliterate({ force: true });
    }
  });

  it('is unavailable, promptly and without throwing, when nothing listens', async () => {
    const started = Date.now();
    const health = await driver('redis://127.0.0.1:6390').health();

    expect(Date.now() - started).toBeLessThan(QUEUE_PROBE_TIMEOUT_MS + 500);
    expect(health).toMatchObject({
      status: 'unavailable',
      reasons: ['broker_unreachable'],
      brokerReachable: false,
      counts: null,
      workers: null,
    });
  });

  it('is unavailable within the deadline when the broker accepts but never answers', async () => {
    const silent = createServer(() => undefined);
    await new Promise<void>((resolve) => silent.listen(0, '127.0.0.1', resolve));
    const { port } = silent.address() as AddressInfo;

    try {
      const started = Date.now();
      const health = await driver(`redis://127.0.0.1:${port}`).health();

      expect(Date.now() - started).toBeLessThan(QUEUE_PROBE_TIMEOUT_MS + 500);
      expect(health.status).toBe('unavailable');
    } finally {
      silent.close();
    }
  });

  it('recovers: unavailable while the broker is gone, ok again when it returns', async () => {
    const target = new URL(REDIS_URL);
    const sockets = new Set<Socket>();
    const proxy: Server = createServer((client) => {
      const upstream = new Socket();
      sockets.add(client).add(upstream);
      upstream.connect(Number(target.port || 6379), target.hostname);
      client.pipe(upstream).pipe(client);
      client.on('error', () => upstream.destroy());
      upstream.on('error', () => client.destroy());
    });
    const listen = (port: number) =>
      new Promise<void>((resolve) => proxy.listen(port, '127.0.0.1', resolve));

    await listen(0);
    const { port } = proxy.address() as AddressInfo;
    const viaProxy = new URL(REDIS_URL);
    viaProxy.hostname = '127.0.0.1';
    viaProxy.port = String(port);
    const queue = driver(viaProxy.toString());

    expect((await queue.health()).brokerReachable).toBe(true);

    // The broker goes away.
    await new Promise<void>((resolve) => {
      proxy.close(() => resolve());
      for (const socket of sockets) socket.destroy();
      sockets.clear();
    });
    expect((await queue.health()).status).toBe('unavailable');

    // And comes back on the same address.
    await listen(port);
    try {
      const health = await queue.health();

      expect(health.brokerReachable).toBe(true);
      expect(health.status).not.toBe('unavailable');
    } finally {
      await new Promise<void>((resolve) => {
        proxy.close(() => resolve());
        for (const socket of sockets) socket.destroy();
      });
    }
  });
});
