/**
 * Child process of `test/service-tls.e2e-spec.ts` (#341): builds each real Redis
 * and S3 client of the application, uses it once and prints what happened.
 *
 * A process of its own because Node reads NODE_EXTRA_CA_CERTS only at start.
 * Arguments: the Redis URL and the S3 endpoint. Output, last line: JSON
 * `{ [path]: 'ok' | <the TLS or connection reason> }`; everything a client
 * logged goes to stderr, so the spec can check it for secrets.
 */
import { inspect } from 'node:util';

import { Logger, type LoggerService } from '@nestjs/common';

import { invalidateReferenceCache } from '../../prisma/seed/cache-bust';
import { ConfigService } from '../../src/config/config.service';
import type { Env } from '../../src/config/env.schema';
import { RedisHealthIndicator } from '../../src/modules/health/indicators/redis.indicator';
import { RedisPermissionCache } from '../../src/shared/authz/redis-permission-cache';
import { RedisCacheBackend } from '../../src/shared/cache/redis-cache.backend';
import { S3FileStorage } from '../../src/shared/files/s3-file-storage';
import { BullmqJobQueue } from '../../src/shared/jobs/bullmq-job-queue';
import { InMemoryDeadLetterStore } from '../../src/shared/jobs/dead-letter.store';
import { JobMetricsService } from '../../src/shared/jobs/job-metrics.service';
import { JobRegistry } from '../../src/shared/jobs/job-registry.service';
import { JobRunner } from '../../src/shared/jobs/job-runner.service';
import { everyMinutes } from '../../src/shared/jobs/job-schedule';
import { RedisRateLimiter } from '../../src/shared/rate-limit/redis-rate-limiter';

const [redisUrl = '', s3Endpoint = ''] = process.argv.slice(2);
const WAIT_MS = 5_000;
const JOB = 'test.service-tls';

/** What the clients logged since the path under test started. */
let logged = '';
const record = (...args: unknown[]): void => {
  const line = args.map((arg) => (typeof arg === 'string' ? arg : inspect(arg))).join(' ');
  logged += `${line}\n`;
  process.stderr.write(`${line}\n`);
};
Logger.overrideLogger({ log: record, warn: record, error: record, debug: record, verbose: record } satisfies LoggerService);

const reasonIn = (text: string): string | undefined =>
  /ERR_TLS_CERT_ALTNAME_INVALID|does not match certificate's altnames/.test(text)
    ? 'hostname mismatch'
    : /unable to verify|self-signed certificate|unable to get/i.test(text)
      ? 'untrusted certificate'
      : /wrong version number|packet length too long|EPROTO/i.test(text)
        ? 'server without TLS'
        : undefined;

/** Repeats `use` until it succeeds, or a TLS reason is known, or the time is up. */
async function outcome(use: () => Promise<boolean>): Promise<string> {
  logged = '';
  const deadline = Date.now() + WAIT_MS;
  let last = 'no answer';
  while (Date.now() < deadline) {
    try {
      if (await use()) return 'ok';
    } catch (error) {
      last = inspect(error);
    }
    const reason = reasonIn(`${logged}${last}`);
    if (reason !== undefined) return reason;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return last;
}

async function main(): Promise<void> {
  const config = new ConfigService({
    REDIS_URL: redisUrl,
    S3_ENDPOINT: s3Endpoint,
    S3_REGION: 'us-east-1',
    S3_BUCKET: 'probe',
    S3_ACCESS_KEY_ID: 'probe',
    S3_SECRET_ACCESS_KEY: 'probe-secret-access-key',
    S3_FORCE_PATH_STYLE: true,
  } as Env);
  const id = `service-tls-${String(process.pid)}`;
  const results: Record<string, string> = {};

  const cache = new RedisCacheBackend(redisUrl);
  results['cache'] = await outcome(async () => (await cache.mget([id])).length === 1);
  cache.onModuleDestroy();

  const permissions = new RedisPermissionCache(redisUrl, 1_000);
  results['permissionCache'] = await outcome(async () => (await permissions.get(id)) === undefined);
  await permissions.onModuleDestroy();

  const limiter = new RedisRateLimiter(redisUrl);
  // It logs one line per outage: a hit before the connection is up would be that line, not the TLS reason.
  let connected = false;
  void limiter.ready().then(() => {
    connected = true;
  });
  results['rateLimiter'] = await outcome(async () => connected && (await limiter.hit(id, 1)) !== null);
  await limiter.onModuleDestroy();

  const health = new RedisHealthIndicator(config);
  results['health'] = await outcome(async () => (await health.check()) === 'up');
  health.onModuleDestroy();

  results['seed'] = await outcome(async () => (await invalidateReferenceCache(redisUrl)) === 'invalidated');

  const storage = new S3FileStorage(config);
  results['storage'] = await outcome(async () => {
    await storage.ping();
    return true;
  });

  // Last: it keeps logging in the background, and each reason above must be its client's own.
  // Producer and worker: the job is enqueued by the one and run by the other.
  const registry = new JobRegistry();
  let ran = 0;
  registry.register({
    name: JOB,
    summary: 'a probe',
    schedule: everyMinutes(5),
    retry: { attempts: 1, backoff: 'fixed', delayMs: 0, maxDelayMs: 0 },
    timeoutMs: 1_000,
    handler: () => {
      ran += 1;
      return Promise.resolve({ touched: 1 });
    },
  });
  const runner = new JobRunner(new JobMetricsService(), new InMemoryDeadLetterStore());
  const jobs = new BullmqJobQueue(registry, runner, redisUrl, { startWaitMs: 2_000 }, id);
  logged = '';
  await jobs.start();
  const refusal = reasonIn(logged);
  // Not awaited: BullMQ holds an enqueue for as long as Redis does not answer.
  if (refusal === undefined) void jobs.enqueue(JOB, 'manual').catch(record);
  results['jobs'] = refusal ?? (await outcome(() => Promise.resolve(ran === 1)));
  // Its own connection, and its errors are deliberately not logged: only reachable or not.
  results['jobsHealth'] = (await jobs.health()).status === 'unavailable' ? 'unavailable' : 'ok';

  process.stdout.write(`\n${JSON.stringify(results)}\n`);
}

main().then(
  () => process.exit(0),
  (error: unknown) => {
    process.stderr.write(inspect(error));
    process.exit(1);
  },
);
