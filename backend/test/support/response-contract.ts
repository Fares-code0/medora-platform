import { appendFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  type CallHandler,
  type ExecutionContext,
  type NestInterceptor,
} from '@nestjs/common';
import { map, type Observable } from 'rxjs';

/**
 * G-2: validates every JSON response the e2e suites receive against the
 * response catalog derived from the controllers' own return types
 * (`docs/openapi-responses.json`, tools/openapi-responses.ts).
 *
 * A mismatch means a handler's declared type does not describe what it really
 * sends — a field the type does not declare (possible over-exposure), a
 * missing required field, a wrong type or nullability. It fails the request
 * with the path of the first difference, so the spec that exercised the route
 * fails at the route.
 *
 *   RESPONSE_CONTRACT=off     skip validation
 *   RESPONSE_CONTRACT=record  never fail; append mismatches to RESPONSE_CONTRACT_LOG (jsonl)
 *   (default)                 enforce
 */

type Json = Record<string, unknown>;

interface Catalog {
  readonly operations: Record<string, { readonly kind: string; readonly schema?: Json }>;
  readonly components: Record<string, Json>;
}

let catalog: Catalog | undefined;
function load(): Catalog {
  catalog ??= JSON.parse(readFileSync(join(__dirname, '..', '..', 'docs', 'openapi-responses.json'), 'utf8')) as Catalog;
  return catalog;
}

const ISO_DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

function typeOf(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  if (typeof value === 'number') return Number.isInteger(value) ? 'integer' : 'number';
  return typeof value;
}

/** The first difference between `value` and `schema`, as `path: reason`, or null. */
export function firstMismatch(value: unknown, schema: Json, components: Record<string, Json>, path = '$'): string | null {
  if (schema['x-medora-unresolved'] !== undefined) return null;
  const ref = schema['$ref'];
  if (typeof ref === 'string') {
    const target = components[ref.replace('#/components/schemas/', '')];
    return target === undefined ? `${path}: unknown ${ref}` : firstMismatch(value, target, components, path);
  }
  const anyOf = schema['anyOf'] as Json[] | undefined;
  if (anyOf !== undefined) {
    const misses = anyOf.map((option) => firstMismatch(value, option, components, path));
    return misses.some((miss) => miss === null) ? null : `${path}: matches no alternative (${misses.join(' | ')})`.slice(0, 600);
  }
  if (schema['not'] !== undefined) return `${path}: a value where the type admits none`;
  const types = schema['type'] === undefined ? undefined : ([] as string[]).concat(schema['type'] as string | string[]);
  const actual = typeOf(value);
  if (types !== undefined && !types.includes(actual) && !(actual === 'integer' && types.includes('number'))) {
    return `${path}: expected ${types.join('|')}, got ${actual}`;
  }
  const allowed = schema['enum'] as unknown[] | undefined;
  if (allowed !== undefined && !allowed.includes(value)) return `${path}: ${JSON.stringify(value)} is not one of ${JSON.stringify(allowed)}`;
  if (schema['format'] === 'date-time' && typeof value === 'string' && !ISO_DATE_TIME.test(value)) {
    return `${path}: ${JSON.stringify(value)} is not an ISO date-time`;
  }
  if (actual === 'array') {
    const items = value as unknown[];
    const prefix = schema['prefixItems'] as Json[] | undefined;
    for (let i = 0; i < items.length; i += 1) {
      const itemSchema = prefix?.[i] ?? (schema['items'] === false ? undefined : (schema['items'] as Json | undefined));
      if (itemSchema === undefined) return prefix !== undefined ? `${path}: more items than the tuple declares` : null;
      const miss = firstMismatch(items[i], itemSchema, components, `${path}[${i}]`);
      if (miss !== null) return miss;
    }
    return null;
  }
  if (actual === 'object' && (schema['properties'] !== undefined || schema['additionalProperties'] !== undefined)) {
    const object = value as Json;
    const properties = (schema['properties'] ?? {}) as Record<string, Json>;
    for (const key of (schema['required'] ?? []) as string[]) {
      if (!(key in object)) return `${path}: missing required "${key}"`;
    }
    for (const [key, entry] of Object.entries(object)) {
      const propertySchema = properties[key];
      if (propertySchema !== undefined) {
        const miss = firstMismatch(entry, propertySchema, components, `${path}.${key}`);
        if (miss !== null) return miss;
      } else if (schema['additionalProperties'] === false) {
        return `${path}: "${key}" is not declared by the type`;
      } else if (typeof schema['additionalProperties'] === 'object') {
        const miss = firstMismatch(entry, schema['additionalProperties'] as Json, components, `${path}.${key}`);
        if (miss !== null) return miss;
      }
    }
  }
  return null;
}

function enveloped(payload: unknown): payload is { data: unknown } {
  return typeof payload === 'object' && payload !== null && !Array.isArray(payload) && Object.keys(payload).length === 1 && 'data' in payload;
}

export class ResponseContractInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const mode = process.env['RESPONSE_CONTRACT'] ?? 'enforce';
    if (mode === 'off' || context.getType() !== 'http') return next.handle();
    const operationId = `${context.getClass().name.replace(/Controller$/, '')}_${context.getHandler().name}`;
    return next.handle().pipe(
      map((payload: unknown) => {
        const operation = load().operations[operationId];
        if (operation === undefined || operation.kind !== 'json' || operation.schema === undefined || payload === undefined) return payload;
        const wire: unknown = JSON.parse(JSON.stringify(payload));
        const schemaIsEnvelope =
          (operation.schema['properties'] as Json | undefined)?.['data'] !== undefined &&
          Object.keys((operation.schema['properties'] as Json | undefined) ?? {}).length === 1;
        const body = enveloped(wire) && !schemaIsEnvelope ? wire.data : wire;
        const miss = firstMismatch(body, operation.schema, load().components);
        if (miss === null) return payload;
        const request = context.switchToHttp().getRequest<{ method?: string; originalUrl?: string }>();
        const record = { operationId, method: request.method, url: request.originalUrl?.split('?')[0], mismatch: miss };
        const log = process.env['RESPONSE_CONTRACT_LOG'];
        if (log !== undefined && log !== '') appendFileSync(log, `${JSON.stringify(record)}\n`);
        if (mode === 'record') return payload;
        throw new Error(`Response contract (G-2): ${operationId} ${miss}`);
      }),
    );
  }
}
