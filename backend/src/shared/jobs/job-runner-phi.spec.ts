import { describe, expect, it } from 'vitest';

import { InMemoryDeadLetterStore } from './dead-letter.store';
import { JobMetricsService } from './job-metrics.service';
import { JobRunner, messageOf, type RunHooks } from './job-runner.service';
import { everyMinutes } from './job-schedule';
import { DEFAULT_RETRY } from './retry-policy';

/**
 * A failed job's error text carries no patient identifier (#55, ADR-061
 * §3 item 11). `messageOf` feeds both the "Job attempt failed" log line
 * and the metrics `lastError` the admin jobs API returns, so it is
 * checked here at the point where it is captured.
 */
const HANDLE = 'PT-7K2M9Q45';
const EMAIL = 'mona.adel@example.com';

describe('messageOf (#55)', () => {
  it.each([
    [`Sweep failed for ${HANDLE} (${EMAIL})`],
    [`Sweep failed for ${HANDLE.toLowerCase()}`],
    // The encoded hyphen the dead-letter rules do not read.
    ['Sweep failed for PT%2D7K2M9Q45'],
  ])('keeps no handle or email from %j', (message) => {
    const text = messageOf(new Error(message));

    expect(text).toMatch(/^Sweep failed for /);
    expect(text).not.toMatch(/7K2M9Q/i);
    expect(text).not.toContain(EMAIL);
  });
});

describe('the metrics lastError a failed job leaves (#55)', () => {
  it('is masked when the job throws an Error carrying a handle and an email', async () => {
    const metrics = new JobMetricsService();
    const runner = new JobRunner(metrics, new InMemoryDeadLetterStore());
    const hooks: RunHooks = {
      sleep: () => Promise.resolve(),
      clock: () => new Date('2026-12-10T09:00:00.000Z'),
    };

    await runner.runToCompletion(
      {
        name: 'test.phi-sweep',
        summary: 'a sweep',
        schedule: everyMinutes(5),
        retry: DEFAULT_RETRY,
        timeoutMs: 5_000,
        handler: () => Promise.reject(new Error(`Could not expire ${HANDLE} for ${EMAIL}`)),
      },
      'schedule',
      hooks,
    );

    const lastError = metrics.snapshot('test.phi-sweep').lastError ?? '';
    expect(lastError).toMatch(/^Could not expire /);
    expect(lastError).not.toContain('7K2M9Q');
    expect(lastError).not.toContain(EMAIL);
  });
});
