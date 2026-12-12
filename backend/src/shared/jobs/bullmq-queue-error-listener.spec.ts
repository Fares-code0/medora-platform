import { connect, createServer, type Server } from 'node:net';

import { Logger } from '@nestjs/common';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { BullmqJobQueue } from './bullmq-job-queue';
import { InMemoryDeadLetterStore } from './dead-letter.store';
import { JobMetricsService } from './job-metrics.service';
import type { JobRegistry } from './job-registry.service';
import { JobRunner } from './job-runner.service';

/**
 * #55 / #301: a broker error on the producer `Queue` goes through the app
 * logger (and so through the ADR-061 redaction), never BullMQ's own
 * `console.error(err)`.
 *
 * With no `error` listener on a `Queue`, BullMQ's `emit` catches Node's
 * "unhandled error event" throw and prints the error with `console.error` —
 * `util.inspect`, every enumerable property, outside pino. The Worker always
 * had a listener; the Queue did not.
 *
 * The URL points at a local port that resets every connection, so the
 * client keeps reporting errors; once the assertion is made the port starts
 * forwarding to the test Redis, so `stop()` can close cleanly (BullMQ's
 * `close` waits for a connection).
 */
const REDIS = new URL(process.env['REDIS_URL'] ?? 'redis://localhost:6379');
const emptyRegistry = {
  runnable: () => [],
  findRunnable: () => null,
} as unknown as JobRegistry;

let server: Server | undefined;
let queue: BullmqJobQueue | undefined;

let forward = false;

afterEach(async () => {
  forward = true;
  await queue?.stop().catch(() => undefined);
  forward = false;
  queue = undefined;
  await new Promise<void>((resolve) => {
    if (server === undefined) resolve();
    else
      server.close(() => {
        resolve();
      });
  });
  server = undefined;
  vi.restoreAllMocks();
});

/** A port whose every connection is reset at once, until `forward`. */
async function droppingPort(): Promise<number> {
  server = createServer((socket) => {
    if (!forward) {
      socket.destroy();
      return;
    }
    const upstream = connect(Number(REDIS.port || 6379), REDIS.hostname);
    socket.pipe(upstream).pipe(socket);
    upstream.on('error', () => socket.destroy());
    socket.on('error', () => upstream.destroy());
  });
  await new Promise<void>((resolve) => server?.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('no port');
  return address.port;
}

describe('BullmqJobQueue: producer Queue errors (#55)', () => {
  it('reaches the app logger, not console.error', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const loggerError = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const port = await droppingPort();

    queue = new BullmqJobQueue(
      emptyRegistry,
      new JobRunner(new JobMetricsService(), new InMemoryDeadLetterStore()),
      `redis://127.0.0.1:${String(port)}/0`,
      { startWaitMs: 50 },
      'test-queue-error-listener',
    );
    await queue.start();

    // Several reconnect rounds of the client.
    await new Promise((resolve) => setTimeout(resolve, 1_500));

    expect(consoleError).not.toHaveBeenCalled();
    const brokerLines = loggerError.mock.calls.filter(
      (call) => call[1] === 'The job broker reported an error',
    );
    expect(brokerLines.length).toBeGreaterThan(0);
    expect(typeof (brokerLines[0]?.[0] as { err?: unknown }).err).toBe('string');
  }, 15_000);
});
