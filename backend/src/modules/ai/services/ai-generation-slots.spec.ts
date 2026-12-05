import { describe, expect, it } from 'vitest';

import { AppException } from '../../../common/errors/app.exception';
import { ConfigService, type Env } from '../../../config';

import { AiGenerationSlots, GENERATION_SLOT_RETRY_SECONDS } from './ai-generation-slots';

/** The doctor assistant's per-account concurrency guard (M-8). The route is `ai-doctor-limits.e2e-spec.ts`. */
function slots(limit: number): AiGenerationSlots {
  return new AiGenerationSlots(
    new ConfigService({ AI_DOCTOR_MAX_CONCURRENT_GENERATIONS: limit } as Env),
  );
}

describe('AiGenerationSlots', () => {
  it('admits up to the limit per account, then refuses 429 rate_limited with Retry-After', () => {
    const guard = slots(2);
    guard.acquire('doc-a');
    guard.acquire('doc-a');

    let refusal: unknown;
    try {
      guard.acquire('doc-a');
    } catch (error) {
      refusal = error;
    }
    expect(refusal).toBeInstanceOf(AppException);
    expect((refusal as AppException).getStatus()).toBe(429);
    expect((refusal as AppException).code).toBe('rate_limited');
    expect((refusal as AppException).retryAfterSeconds).toBe(GENERATION_SLOT_RETRY_SECONDS);

    // Another account is not affected.
    expect(() => guard.acquire('doc-b')).not.toThrow();
  });

  it('frees a slot on release, and a second release of the same slot is a no-op', () => {
    const guard = slots(1);
    const release = guard.acquire('doc-a');
    expect(guard.held('doc-a')).toBe(1);

    release();
    release();
    expect(guard.held('doc-a')).toBe(0);

    const again = guard.acquire('doc-a');
    expect(() => guard.acquire('doc-a')).toThrow(AppException);
    again();
    expect(guard.held('doc-a')).toBe(0);
  });
});
