import { SetMetadata } from '@nestjs/common';

/** Metadata the OpenAPI generator reads (`openapi.generator.ts`). */
export const DOCUMENTED_CONFLICT_METADATA = 'medora:documented-conflict';

/** One `code` a route's 409 can carry, with the machine-readable part of its `fieldErrors`. */
export interface DocumentedConflict {
  readonly code: string;
  readonly description: string;
  /** The values `fieldErrors.reason[0]` can take. */
  readonly reasons: readonly string[];
  /** Whether `fieldErrors.slotIndex[0]` (0-based, as a string) accompanies the reason. */
  readonly slotIndex: boolean;
}

/**
 * Documents a route's 409 answers in the OpenAPI document. Documentation only:
 * it changes nothing about what the route sends. Take `reasons` from the
 * constant the service sends them from, so the two cannot drift.
 */
export const DocumentsConflicts = (...conflicts: readonly DocumentedConflict[]): MethodDecorator =>
  SetMetadata(DOCUMENTED_CONFLICT_METADATA, conflicts);
