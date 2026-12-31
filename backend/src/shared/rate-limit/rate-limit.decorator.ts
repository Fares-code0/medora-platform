import { SetMetadata } from '@nestjs/common';

import type { RateLimitBucket } from './rate-limit.types';

export const RATE_LIMIT_BUCKET = 'medora:rate-limit-bucket';
export const RATE_LIMIT_REFUSAL_DEFERRED = 'medora:rate-limit-refusal-deferred';

/**
 * Counts this route against each named bucket (M37.2).
 *
 * Routes that share a bucket share one counter: a client guessing
 * passwords on `/auth/login` and codes on `/auth/otp/verify` spends one
 * allowance, not two. A bucket is keyed per client address, or per
 * authenticated user for the principal-keyed buckets
 * (`PRINCIPAL_KEYED_BUCKETS`). More than one bucket may be named; every one
 * is counted. Enforced while `RATE_LIMIT_ENABLED` is on; the protected buckets
 * (`PROTECTED_BUCKETS`) are enforced in production regardless, and the
 * assistants' (`AI_BUCKETS`) in staging too.
 */
export const RateLimited = (
  ...buckets: [RateLimitBucket, ...RateLimitBucket[]]
): MethodDecorator & ClassDecorator => SetMetadata(RATE_LIMIT_BUCKET, buckets);

/**
 * Hands a refusal of this route's buckets to the handler instead of
 * answering it. The handler **must** raise `deferredRateLimitRefusal(request)`
 * before it does the work the limit exists for.
 *
 * One route uses it, the patient assistant's send (#269): a message that
 * describes an emergency gets the fixed emergency answer even when the
 * account is over its limit or nothing can count (ADR-064 §12).
 * `rate-limit-route-inventory.spec.ts` pins the list.
 */
export const DeferRateLimitRefusal = (): MethodDecorator => SetMetadata(RATE_LIMIT_REFUSAL_DEFERRED, true);
