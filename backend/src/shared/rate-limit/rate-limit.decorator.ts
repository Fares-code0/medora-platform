import { SetMetadata } from '@nestjs/common';

import type { RateLimitBucket } from './rate-limit.types';

export const RATE_LIMIT_BUCKET = 'medora:rate-limit-bucket';

/**
 * Counts this route against each named bucket (M37.2).
 *
 * Routes that share a bucket share one counter: a client guessing
 * passwords on `/auth/login` and codes on `/auth/otp/verify` spends one
 * allowance, not two. A bucket is keyed per client address, or per
 * authenticated user for the principal-keyed buckets
 * (`PRINCIPAL_KEYED_BUCKETS`). More than one bucket may be named; every one
 * is counted. Enforced while `RATE_LIMIT_ENABLED` is on; the protected buckets
 * (`PROTECTED_BUCKETS`) are enforced in production regardless.
 */
export const RateLimited = (
  ...buckets: [RateLimitBucket, ...RateLimitBucket[]]
): MethodDecorator & ClassDecorator => SetMetadata(RATE_LIMIT_BUCKET, buckets);
