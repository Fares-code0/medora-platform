/**
 * Public API — `Idempotency-Key` (ADR-014, API §0.5).
 *
 * Modules mark a route with `@Idempotent()`; the global interceptor and
 * the durable store do the rest. A service whose write is transactional
 * also calls `commitIdempotencyWithin(tx, body)` inside it (D-06),
 * so the stored result commits with the operation.
 */
export { IDEMPOTENT, Idempotent, type IdempotentMetadata } from './idempotent.decorator';
export { IdempotencyKernelModule } from './idempotency.module';
export {
  commitIdempotencyWithin,
  IDEMPOTENCY_TTL_MS,
  IdempotencyClaimLost,
  IdempotencyStore,
} from './idempotency.store';
export { currentIdempotencyClaim, runWithIdempotencyClaim } from './idempotency.context';
export { fingerprintOf, REPLAYED_HEADER } from './idempotency.interceptor';
