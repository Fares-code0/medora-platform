import { Injectable } from '@nestjs/common';

import { AppException } from '../../../common/errors/app.exception';
import { ConfigService } from '../../../config';

/** Seconds a refused sender is told to wait (`Retry-After`). */
export const GENERATION_SLOT_RETRY_SECONDS = 5;

/**
 * How many doctor assistant answers one account may have streaming at once
 * (traceability M-8, `AI_DOCTOR_MAX_CONCURRENT_GENERATIONS`).
 *
 * The rate-limit bucket (`ai_doctor`) bounds sends **per window**; this
 * bounds them **at once**, which is what a provider's concurrency quota and
 * a stuck client's retry loop actually press on. A further send is refused
 * 429 `rate_limited` + `Retry-After` before anything is written, so the
 * refusal is an ordinary HTTP status rather than an error frame.
 *
 * In memory, per instance, and deliberately without a migration: a crash
 * loses the counts with the streams they counted. With N instances one
 * account can hold up to N x the limit; the per-user Redis bucket is the
 * cross-instance bound. The patient assistant has its own, stronger
 * per-turn in-flight guard in its repository (one placeholder row per turn).
 */
@Injectable()
export class AiGenerationSlots {
  private readonly inFlight = new Map<string, number>();

  constructor(private readonly config: ConfigService) {}

  /** Takes a slot for `userId` or throws 429; the returned function frees it (idempotent). */
  acquire(userId: string): () => void {
    const limit = this.config.env.AI_DOCTOR_MAX_CONCURRENT_GENERATIONS;
    const held = this.inFlight.get(userId) ?? 0;
    if (held >= limit) {
      throw AppException.rateLimited(
        GENERATION_SLOT_RETRY_SECONDS,
        'Another answer is still being generated. Wait for it to finish, then try again.',
      );
    }
    this.inFlight.set(userId, held + 1);

    let released = false;
    return () => {
      if (released) return;
      released = true;
      const now = (this.inFlight.get(userId) ?? 1) - 1;
      if (now <= 0) this.inFlight.delete(userId);
      else this.inFlight.set(userId, now);
    };
  }

  /** Slots `userId` holds now. For tests and diagnostics; never a metric label. */
  held(userId: string): number {
    return this.inFlight.get(userId) ?? 0;
  }
}
