import 'reflect-metadata';

import { RequestMethod, type Type } from '@nestjs/common';
import {
  HTTP_CODE_METADATA,
  METHOD_METADATA,
  MODULE_METADATA,
  PATH_METADATA,
  ROUTE_ARGS_METADATA,
} from '@nestjs/common/constants';
import { RouteParamtypes } from '@nestjs/common/enums/route-paramtypes.enum';
import { Reflector } from '@nestjs/core';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { z, type ZodType } from 'zod';

import { IS_PUBLIC_KEY } from '../common/auth/public.decorator';
import { AUTH_ERROR_CODES, COMMON_ERROR_CODES } from '../common/errors/error-codes';
import {
  DOCUMENTED_CONFLICT_METADATA,
  type DocumentedConflict,
} from '../common/http/documented-conflict.decorator';
import { FILE_UPLOAD_FIELD_METADATA } from '../common/http/file-upload.decorator';
import {
  ENTITY_TAG_METADATA,
  type EntityTagMetadata,
} from '../common/http/optimistic-concurrency';
import {
  AUTHENTICATED_METADATA,
  CAN_METADATA,
  ROLES_METADATA,
} from '../shared/authz/authz.decorators';
import { IDEMPOTENT, type IdempotentMetadata } from '../shared/idempotency';
import {
  AI_BUCKETS,
  PRINCIPAL_KEYED_BUCKETS,
  PROTECTED_BUCKETS,
  RATE_LIMIT_BUCKET,
  RATE_LIMIT_UNAVAILABLE_RETRY_SECONDS,
  type RateLimitBucket,
} from '../shared/rate-limit';

/**
 * OpenAPI 3.1 generation from the application's own controller metadata
 * (RM M33.1, dependency-free half).
 *
 * Nothing here is hand-written per route. The document is read off the same
 * metadata the framework serves from — `@Controller`/`@Get` paths, the
 * authorization decorators the guard reads, and the Zod schemas that
 * `@Body(zodBody(schema))` / `@Query(zodQuery(schema))` install as pipes —
 * so a route change changes the document, and
 * `test/openapi-contract.e2e-spec.ts` fails until the committed copy is
 * regenerated.
 *
 * ## What is deliberately absent
 *
 * - **Response schemas.** Handlers return TypeScript types that do not exist
 *   at runtime; inventing JSON Schema for them would be fiction. Each
 *   operation carries the success status Nest will answer with and a
 *   `default` entry pointing at the contract's envelopes. Response schemas
 *   and error-envelope examples are RM M33.1b and need annotation tooling
 *   that has not been authorised.
 * - **Path-parameter formats.** `@Param('id')` carries no schema; each is
 *   `string`.
 * - **A body schema where the route does not validate with Zod.** The
 *   operation is emitted without one and counted in `x-medora-coverage`.
 */

const ROUTE_PARAM_BODY: number = RouteParamtypes.BODY;
const ROUTE_PARAM_QUERY: number = RouteParamtypes.QUERY;
const ROUTE_PARAM_FILE: number = RouteParamtypes.FILE;
const ROUTE_PARAM_HEADERS: number = RouteParamtypes.HEADERS;

export const GLOBAL_PREFIX = '/api/v1';

export interface Rule {
  readonly isPublic: boolean;
  readonly authenticated: boolean;
  readonly roles: readonly string[];
  readonly capabilities: readonly string[];
}

export interface DiscoveredRoute {
  readonly method: string;
  /** Express-style, with the global prefix: `/api/v1/patients/:patientId`. */
  readonly path: string;
  readonly controller: Type;
  readonly handlerName: string;
  readonly handler: (...args: unknown[]) => unknown;
  readonly rule: Rule;
}

/* ── Controller discovery without booting the application ───────── */

interface DynamicModuleLike {
  readonly module: Type;
  readonly imports?: readonly unknown[];
  readonly controllers?: readonly Type[];
}

function isDynamic(value: unknown): value is DynamicModuleLike {
  return typeof value === 'object' && value !== null && 'module' in value;
}

/**
 * Every controller reachable from `root` through `@Module({ imports })`,
 * in discovery order, each once.
 *
 * This reads decorator metadata only, so it needs no database, cache or
 * network — which is what lets `npm run openapi:generate` run on a build
 * machine. `test/openapi-contract.e2e-spec.ts` proves it finds the same
 * controllers as `ModulesContainer` does in a booted application, which is
 * the discovery `authz-route-matrix.e2e-spec.ts` is built on.
 */
export function collectControllers(root: Type): Type[] {
  const seenModules = new Set<unknown>();
  const seenControllers = new Set<Type>();
  const controllers: Type[] = [];

  const visit = (candidate: unknown): void => {
    // `forwardRef(() => X)` wraps the module in a thunk.
    const resolved =
      typeof candidate === 'object' &&
      candidate !== null &&
      'forwardRef' in candidate &&
      typeof candidate.forwardRef === 'function'
        ? (candidate as { forwardRef: () => unknown }).forwardRef()
        : candidate;

    const moduleClass = isDynamic(resolved) ? resolved.module : (resolved as Type | undefined);
    if (typeof moduleClass !== 'function') return;

    const key = isDynamic(resolved) ? resolved : moduleClass;
    if (seenModules.has(key)) return;
    seenModules.add(key);

    const own = (Reflect.getMetadata(MODULE_METADATA.CONTROLLERS, moduleClass) ??
      []) as readonly Type[];
    const extra = isDynamic(resolved) ? (resolved.controllers ?? []) : [];
    for (const controller of [...own, ...extra]) {
      if (seenControllers.has(controller)) continue;
      seenControllers.add(controller);
      controllers.push(controller);
    }

    const imports = (Reflect.getMetadata(MODULE_METADATA.IMPORTS, moduleClass) ??
      []) as readonly unknown[];
    for (const imported of [...imports, ...(isDynamic(resolved) ? (resolved.imports ?? []) : [])]) {
      visit(imported);
    }
  };

  visit(root);
  return controllers;
}

/* ── Route discovery (same reading as authz-route-matrix) ───────── */

const reflector = new Reflector();

function joinPath(...segments: string[]): string {
  const joined = segments
    .flatMap((segment) => segment.split('/'))
    .filter((part) => part.length > 0)
    .join('/');
  return `/${joined}`;
}

function asList(value: unknown): string[] {
  if (value === undefined) return [''];
  return Array.isArray(value) ? (value as string[]) : [value as string];
}

function ruleOf(handler: (...args: unknown[]) => unknown, controller: Type): Rule {
  const targets = [handler, controller];
  return {
    isPublic: reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, targets) === true,
    authenticated: reflector.getAllAndOverride<boolean>(AUTHENTICATED_METADATA, targets) === true,
    roles: reflector.getAllAndOverride<readonly string[]>(ROLES_METADATA, targets) ?? [],
    capabilities: reflector.getAllAndOverride<readonly string[]>(CAN_METADATA, targets) ?? [],
  };
}

export function routesOf(controller: Type, prefix: string = GLOBAL_PREFIX): DiscoveredRoute[] {
  const routes: DiscoveredRoute[] = [];
  const prototype = controller.prototype as Record<string, unknown>;
  const controllerPaths = asList(Reflect.getMetadata(PATH_METADATA, controller));

  for (const name of Object.getOwnPropertyNames(prototype)) {
    if (name === 'constructor') continue;
    const handler = prototype[name];
    if (typeof handler !== 'function') continue;

    const methodPath: unknown = Reflect.getMetadata(PATH_METADATA, handler);
    if (methodPath === undefined) continue;

    const verb = RequestMethod[Reflect.getMetadata(METHOD_METADATA, handler) as RequestMethod];
    const fn = handler as (...args: unknown[]) => unknown;

    for (const base of controllerPaths) {
      for (const own of asList(methodPath)) {
        routes.push({
          method: verb,
          path: joinPath(prefix, base, own),
          controller,
          handlerName: name,
          handler: fn,
          rule: ruleOf(fn, controller),
        });
      }
    }
  }

  return routes;
}

export function discoverRoutes(controllers: readonly Type[]): DiscoveredRoute[] {
  return controllers
    .flatMap((controller) => routesOf(controller))
    .sort((a, b) => `${a.path} ${a.method}`.localeCompare(`${b.path} ${b.method}`));
}

/* ── Argument → schema ──────────────────────────────────────────── */

interface ArgumentRecord {
  readonly index: number;
  /** The name given to the decorator: `@Headers('idempotency-key')`. */
  readonly data?: unknown;
  readonly pipes?: readonly unknown[];
}

/** The Zod schema a `ZodValidationPipe` holds, or `undefined` for any other pipe. */
function schemaOfPipe(pipe: unknown): ZodType | undefined {
  if (typeof pipe !== 'object' || pipe === null) return undefined;
  // `ZodValidationPipe.schema` is `private readonly`; it is read here, at
  // runtime, rather than widened to public for the generator's sake.
  const schema = (pipe as { schema?: unknown }).schema;
  return typeof schema === 'object' && schema !== null && '_zod' in schema
    ? (schema as ZodType)
    : undefined;
}

interface ArgumentSummary {
  readonly hasBody: boolean;
  readonly hasQuery: boolean;
  readonly bodySchema: ZodType | undefined;
  readonly querySchema: ZodType | undefined;
  /** The multipart field the file arrives in (`FileUpload`), when the route takes one. */
  readonly uploadField: string | undefined;
}

function argumentsOf(route: DiscoveredRoute): ArgumentSummary {
  const metadata = (Reflect.getMetadata(ROUTE_ARGS_METADATA, route.controller, route.handlerName) ??
    {}) as Record<string, ArgumentRecord>;

  let hasBody = false;
  let hasQuery = false;
  let hasFile = false;
  let bodySchema: ZodType | undefined;
  let querySchema: ZodType | undefined;

  for (const [key, record] of Object.entries(metadata)) {
    const type = Number(key.split(':')[0]);
    if (type === ROUTE_PARAM_FILE) hasFile = true;
    const schema = (record.pipes ?? []).map(schemaOfPipe).find((s) => s !== undefined);
    if (type === ROUTE_PARAM_BODY) {
      hasBody = true;
      bodySchema ??= schema;
    } else if (type === ROUTE_PARAM_QUERY) {
      hasQuery = true;
      querySchema ??= schema;
    }
  }

  const uploadField = Reflect.getMetadata(FILE_UPLOAD_FIELD_METADATA, route.handler) as
    | string
    | undefined;
  // A file read without `FileUpload` would be documented as a JSON body (or
  // no body) — the drift this check exists to stop.
  if (hasFile && uploadField === undefined) {
    throw new Error(
      `${route.controller.name}.${route.handlerName} reads an @UploadedFile() but is not declared with @FileUpload(field), so its multipart body cannot be documented`,
    );
  }

  return {
    hasBody: hasBody || uploadField !== undefined,
    hasQuery,
    bodySchema,
    querySchema,
    uploadField,
  };
}

/**
 * The multipart body of a `FileUpload` route: the validated text fields
 * (if any) plus the binary part, which is always required.
 */
function multipartSchema(fields: Json | undefined, uploadField: string): Json {
  const properties = { ...((fields?.['properties'] ?? {}) as Record<string, Json>) };
  properties[uploadField] = { type: 'string', contentMediaType: 'application/octet-stream' };
  const required = [...new Set([...((fields?.['required'] ?? []) as string[]), uploadField])];
  return { ...(fields ?? {}), type: 'object', properties, required };
}

type Json = Record<string, unknown>;

/** Zod 4's own converter, in the dialect OpenAPI 3.1 uses (JSON Schema 2020-12). */
function toJsonSchema(schema: ZodType): Json | undefined {
  try {
    const converted = z.toJSONSchema(schema, {
      target: 'draft-2020-12',
      io: 'input',
      unrepresentable: 'any',
      cycles: 'ref',
      reused: 'inline',
    }) as Json;
    const { $schema: _dialect, ...rest } = converted;
    return rest;
  } catch {
    return undefined;
  }
}

/* ── Document ───────────────────────────────────────────────────── */

export interface Coverage {
  readonly operations: number;
  readonly withRequestBody: number;
  readonly withRequestBodySchema: number;
  readonly withRequestBodyWithoutSchema: number;
  readonly withQuery: number;
  readonly withQuerySchema: number;
  readonly withQueryWithoutSchema: number;
  /** Operations with no Zod-derived request schema (body or query) to describe. */
  readonly withAnyRequestSchema: number;
  readonly withoutRequestSchema: number;
}

export interface OpenApiOptions {
  readonly version: string;
  /** G-2: response schemas derived from the handlers' return types (`docs/openapi-responses.json`). */
  readonly responses?: ResponseCatalog | undefined;
}

/** The catalog `tools/openapi-responses.ts` writes. */
export interface ResponseCatalog {
  readonly operations: Readonly<Record<string, { readonly kind: 'json' | 'empty' | 'raw'; readonly schema?: Json }>>;
  readonly components: Readonly<Record<string, Json>>;
}

/** `docs/openapi-responses.json` under the backend root, or undefined when it is absent. */
export function loadResponseCatalog(backendRoot: string): ResponseCatalog | undefined {
  const path = join(backendRoot, 'docs', 'openapi-responses.json');
  return existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as ResponseCatalog) : undefined;
}

/**
 * The error envelope `AllExceptionsFilter` sends (`ErrorEnvelope`,
 * BACKEND_API_CONTRACT.md §0.3). `code` is an open vocabulary
 * (`ErrorCode = … | (string & {})`): the known codes are examples, not an enum.
 */
const ERROR_ENVELOPE: Json = {
  type: 'object',
  description:
    'A 429, and a 503 `service_unavailable` sent because the database is busy or a doctor\'s schedule is locked, carry a `Retry-After` header (seconds). Nothing was written; send the same request again after it.',
  additionalProperties: false,
  required: ['code', 'message'],
  properties: {
    message: { type: 'string' },
    code: { type: 'string', examples: [...AUTH_ERROR_CODES, ...COMMON_ERROR_CODES] },
    fieldErrors: { type: 'object', additionalProperties: { type: 'array', items: { type: 'string' } } },
    detail: { type: 'string' },
    ref: { type: 'string', description: 'Correlation id, on 5xx answers.' },
  },
};

function successResponse(entry: ResponseCatalog['operations'][string] | undefined): Json {
  if (entry === undefined) {
    return {
      description:
        'Success status Nest answers with. The payload is the `{ "data": … }` envelope of BACKEND_API_CONTRACT.md §0.2; its shape is not derived from code.',
    };
  }
  if (entry.kind === 'empty') return { description: 'Success, with no response body.' };
  if (entry.kind === 'raw') {
    return { description: 'Success. The handler writes the response itself (a file, a stream or a redirect); its body is not described here.' };
  }
  const schema = entry.schema ?? {};
  const properties = schema['properties'] as Record<string, Json> | undefined;
  // A handler that already returns `{ data }` is passed through unwrapped by the ResponseInterceptor.
  const enveloped = properties !== undefined && Object.keys(properties).length === 1 && properties['data'] !== undefined;
  return {
    description:
      'Success. The `{ "data": … }` envelope of BACKEND_API_CONTRACT.md §0.2; `data` is derived from the TypeScript return type of the handler (tools/openapi-responses.ts) and validated against real responses in the e2e suites.',
    content: {
      'application/json': {
        schema: enveloped ? schema : { type: 'object', additionalProperties: false, required: ['data'], properties: { data: schema } },
      },
    },
  };
}

/** The 409 of a `DocumentsConflicts` route: the error envelope, narrowed per `code`. */
function conflictResponse(conflicts: readonly DocumentedConflict[]): Json {
  const only = (value: Json): Json => ({ type: 'array', minItems: 1, maxItems: 1, items: value });
  const variant = (conflict: DocumentedConflict): Json => ({
    description: conflict.description,
    allOf: [
      { $ref: '#/components/schemas/ErrorEnvelope' },
      {
        type: 'object',
        required: ['code', 'fieldErrors'],
        properties: {
          code: { const: conflict.code },
          fieldErrors: {
            type: 'object',
            additionalProperties: false,
            required: ['reason', ...(conflict.slotIndex ? ['slotIndex'] : [])],
            properties: {
              reason: only({ type: 'string', enum: [...conflict.reasons] }),
              ...(conflict.slotIndex
                ? { slotIndex: only({ type: 'string', pattern: '^[0-9]+$', description: '0-based index of the slot in the request; "0" for a single-object body.' }) }
                : {}),
            },
          },
        },
      },
    ],
  });
  return {
    description: `Conflict: ${conflicts.map((conflict) => `\`${conflict.code}\``).join(' or ')}. Any other 409 is the plain error envelope.`,
    content: {
      'application/json': {
        schema: { anyOf: [...conflicts.map(variant), { $ref: '#/components/schemas/ErrorEnvelope' }] },
      },
    },
  };
}

function toOpenApiPath(path: string): string {
  return path.replace(/:([A-Za-z0-9_]+)/g, '{$1}');
}

function pathParametersOf(path: string): string[] {
  return [...path.matchAll(/:([A-Za-z0-9_]+)/g)].map((match) => match[1]!);
}

function sortKeys<T>(value: T): T {
  if (Array.isArray(value)) return value.map(sortKeys) as T;
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(
    Object.entries(value as Json)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => [k, sortKeys(v)]),
  ) as T;
}

function successStatus(route: DiscoveredRoute): number {
  const declared = Reflect.getMetadata(HTTP_CODE_METADATA, route.handler) as number | undefined;
  if (declared !== undefined) return declared;
  return route.method === 'POST' ? 201 : 200;
}

/**
 * The `Idempotency-Key` header of an `@Idempotent()` route (ADR-014), or none.
 * It is required where the decorator says so, and where the handler reads the
 * header itself: the patient's booking routes do, to refuse its absence.
 */
function idempotencyKeyParameter(route: DiscoveredRoute): Json[] {
  const marked = reflector.getAllAndOverride<IdempotentMetadata | undefined>(IDEMPOTENT, [
    route.handler,
    route.controller,
  ]);
  if (marked === undefined) return [];
  const metadata = (Reflect.getMetadata(ROUTE_ARGS_METADATA, route.controller, route.handlerName) ??
    {}) as Record<string, ArgumentRecord>;
  const readByHandler = Object.entries(metadata).some(
    ([key, { data }]) =>
      Number(key.split(':')[0]) === ROUTE_PARAM_HEADERS &&
      typeof data === 'string' &&
      data.toLowerCase() === 'idempotency-key',
  );
  return [
    {
      name: 'Idempotency-Key',
      in: 'header',
      required: (marked !== true && marked.required === true) || readByHandler,
      description:
        'ADR-014. A key of the client\'s choice, one per action, kept for 24 hours. Sending the same request again with it returns the first result (`Idempotency-Replayed: true`) and does nothing twice; 409 `idempotency_request_in_progress` while the first one runs, 422 `idempotency_key_reused` for a different request.',
      schema: { type: 'string', pattern: '^[\\x21-\\x7e]{1,128}$' },
    },
  ];
}

/** What one bucket counts, and when, as `rate-limit.guard.ts` applies it. */
function describeBucket(bucket: RateLimitBucket): string {
  const key = PRINCIPAL_KEYED_BUCKETS.includes(bucket) ? 'per signed-in account' : 'per client address';
  const only =
    bucket === 'patient_directory_search' ? '; only a request with `q` from a role other than doctor' : '';
  const forced = (AI_BUCKETS as readonly RateLimitBucket[]).includes(bucket) ? 'production and staging' : 'production';
  const when = PROTECTED_BUCKETS.includes(bucket)
    ? `always counted in ${forced}, elsewhere only while \`RATE_LIMIT_ENABLED\` is on`
    : 'counted only while `RATE_LIMIT_ENABLED` is on';
  return `\`${bucket}\` (${key}${only}; ${when})`;
}

/**
 * The refusals of a `@RateLimited` route (#78), read from the metadata the
 * guards read: 429 for every bucket, 503 only where a bucket is protected
 * (the others let the request through when nothing can count it).
 */
function rateLimitResponses(route: DiscoveredRoute): Json {
  const declared = reflector.getAllAndOverride<RateLimitBucket | RateLimitBucket[] | undefined>(
    RATE_LIMIT_BUCKET,
    [route.handler, route.controller],
  );
  if (declared === undefined) return {};
  const buckets = Array.isArray(declared) ? declared : [declared];
  const guarded = buckets.filter((bucket) => PROTECTED_BUCKETS.includes(bucket));

  const refusal = (description: string, always: boolean): Json => ({
    description,
    headers: {
      'Retry-After': {
        description: 'Seconds to wait before trying again.',
        required: always,
        schema: { type: 'integer', minimum: 1 },
      },
    },
    content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorEnvelope' } } },
  });

  return {
    '429': refusal(
      `Too many requests: code \`rate_limited\`. Limited by ${buckets.map(describeBucket).join(' and ')}. Any other limit of the route (such as the sign-in lockout) answers with the same status, code and header.`,
      true,
    ),
    ...(guarded.length === 0
      ? {}
      : {
          '503': refusal(
            `Code \`rate_limit_unavailable\`, \`Retry-After: ${String(RATE_LIMIT_UNAVAILABLE_RETRY_SECONDS)}\`: the request could not be counted against ${guarded.map((bucket) => `\`${bucket}\``).join(', ')}, so it was refused and nothing was done. Sent when no counter can answer, or, with \`RATE_LIMIT_PROTECTED_FALLBACK=refuse\`, whenever the shared counter cannot. A 503 for another reason (such as maintenance mode) carries its own code and may omit the header.`,
            false,
          ),
        }),
  };
}

export function buildOpenApiDocument(controllers: readonly Type[], options: OpenApiOptions): Json {
  const routes = discoverRoutes(controllers);
  const paths: Record<string, Record<string, Json>> = {};
  const componentSchemas: Record<string, Json> = {};

  let withBody = 0;
  let withBodySchema = 0;
  let withQuery = 0;
  let withQuerySchema = 0;
  let withAnySchema = 0;

  for (const route of routes) {
    const args = argumentsOf(route);
    const operationId = `${route.controller.name.replace(/Controller$/, '')}_${route.handlerName}`;
    const parameters: Json[] = pathParametersOf(route.path).map((name) => ({
      name,
      in: 'path',
      required: true,
      schema: { type: 'string' },
    }));

    // `$defs` only appears for recursive schemas; they move to components
    // under a name that cannot collide with another operation's.
    const hoist = (schema: Json, suffix: string): Json => {
      const defs = schema['$defs'] as Record<string, Json> | undefined;
      if (defs === undefined) return schema;
      const { $defs: _defs, ...rest } = schema;
      const rename = (name: string): string => `${operationId}_${suffix}_${name}`;
      const rewrite = (value: unknown): Json =>
        JSON.parse(
          JSON.stringify(value).replace(
            /#\/\$defs\/([^"]+)/g,
            (_m, name: string) => `#/components/schemas/${rename(name)}`,
          ),
        ) as Json;
      for (const [name, def] of Object.entries(defs)) componentSchemas[rename(name)] = rewrite(def);
      return rewrite(rest);
    };

    let bodySchemaJson: Json | undefined;
    if (args.bodySchema !== undefined) {
      const converted = toJsonSchema(args.bodySchema);
      if (converted !== undefined) bodySchemaJson = hoist(converted, 'body');
    }
    if (args.uploadField !== undefined) {
      bodySchemaJson = multipartSchema(bodySchemaJson, args.uploadField);
    }
    const bodyMediaType =
      args.uploadField === undefined ? 'application/json' : 'multipart/form-data';

    let querySchemaJson: Json | undefined;
    if (args.querySchema !== undefined) {
      const converted = toJsonSchema(args.querySchema);
      if (converted !== undefined) querySchemaJson = hoist(converted, 'query');
    }

    if (querySchemaJson !== undefined) {
      const properties = (querySchemaJson['properties'] ?? {}) as Record<string, Json>;
      const required = new Set((querySchemaJson['required'] ?? []) as string[]);
      for (const [name, schema] of Object.entries(properties)) {
        parameters.push({ name, in: 'query', required: required.has(name), schema });
      }
    }

    // ADR-055: `ETag` on a single-resource response, `If-Match` on a write.
    const tagged = Reflect.getMetadata(ENTITY_TAG_METADATA, route.handler) as
      | EntityTagMetadata
      | undefined;
    if (tagged?.ifMatch === true) {
      parameters.push({
        name: 'If-Match',
        in: 'header',
        required: false,
        description:
          'ADR-055. The ETag last read for this resource (`W/"<epoch ms of updated_at>"`), or `*`. When present and not current the write is refused with 412 `precondition_failed` (current ETag in the response header) and nothing is written; malformed is 400 `invalid_if_match`. Optional in this rollout; without it the pre-existing 409 interleaving detection applies.',
        schema: { type: 'string' },
      });
    }

    parameters.push(...idempotencyKeyParameter(route));

    const conflicts = Reflect.getMetadata(DOCUMENTED_CONFLICT_METADATA, route.handler) as
      | readonly DocumentedConflict[]
      | undefined;

    const rule = route.rule;
    const operation: Json = {
      operationId,
      tags: [route.controller.name.replace(/Controller$/, '')],
      security: rule.isPublic ? [] : [{ bearerAuth: [] }],
      'x-medora-authz': {
        public: rule.isPublic,
        authenticated: rule.authenticated,
        roles: [...rule.roles],
        can: [...rule.capabilities],
      },
      ...(parameters.length > 0 ? { parameters } : {}),
      ...(args.hasBody
        ? {
            requestBody: {
              required: true,
              content: {
                [bodyMediaType]: bodySchemaJson === undefined ? {} : { schema: bodySchemaJson },
              },
              ...(bodySchemaJson === undefined
                ? {
                    description:
                      'A request body is read, but the route does not validate it with a Zod schema, so none is derived.',
                  }
                : {}),
            },
          }
        : {}),
      responses: {
        [String(successStatus(route))]: {
          ...successResponse(options.responses?.operations[operationId]),
          ...(tagged === undefined
            ? {}
            : {
                headers: {
                  ETag: {
                    description:
                      'ADR-055. Weak entity tag of the resource version: `W/"<epoch ms of updated_at>"`.',
                    schema: { type: 'string' },
                  },
                },
              }),
        },
        ...(conflicts === undefined ? {} : { '409': conflictResponse(conflicts) }),
        ...(tagged?.ifMatch === true
          ? {
              '412': {
                description:
                  'ADR-055. `If-Match` did not match the resource: code `precondition_failed`; the `ETag` header carries the current version.',
              },
            }
          : {}),
        ...rateLimitResponses(route),
        default: {
          description: 'Error envelope of BACKEND_API_CONTRACT.md §0.3, as AllExceptionsFilter sends it.',
          content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorEnvelope' } } },
        },
      },
    };

    if (args.hasBody) {
      withBody += 1;
      if (bodySchemaJson !== undefined) withBodySchema += 1;
    }
    if (args.hasQuery) {
      withQuery += 1;
      if (querySchemaJson !== undefined) withQuerySchema += 1;
    }
    if (bodySchemaJson !== undefined || querySchemaJson !== undefined) withAnySchema += 1;

    const openApiPath = toOpenApiPath(route.path);
    (paths[openApiPath] ??= {})[route.method.toLowerCase()] = operation;
  }

  const coverage: Coverage = {
    operations: routes.length,
    withRequestBody: withBody,
    withRequestBodySchema: withBodySchema,
    withRequestBodyWithoutSchema: withBody - withBodySchema,
    withQuery,
    withQuerySchema,
    withQueryWithoutSchema: withQuery - withQuerySchema,
    withAnyRequestSchema: withAnySchema,
    withoutRequestSchema: routes.length - withAnySchema,
  };

  return sortKeys({
    openapi: '3.1.0',
    info: {
      title: 'Medora API',
      version: options.version,
      description:
        'Generated from the NestJS controller metadata by `npm run openapi:generate`. Do not edit by hand: `test/openapi-contract.e2e-spec.ts` fails when this file differs from what the code generates. Request schemas are derived from Zod; response schemas from the TypeScript return types of the handlers (`npm run openapi:responses`, G-2), and the e2e suites validate real responses against them.',
    },
    // Paths carry the global prefix themselves, so the server is the origin.
    servers: [{ url: '/' }],
    paths,
    components: {
      securitySchemes: { bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' } },
      schemas: mergeComponents(componentSchemas, options.responses?.components ?? {}),
    },
    'x-medora-coverage': coverage,
  });
}

function mergeComponents(request: Record<string, Json>, response: Readonly<Record<string, Json>>): Record<string, Json> {
  const merged: Record<string, Json> = { ...request, ErrorEnvelope: ERROR_ENVELOPE };
  for (const [name, schema] of Object.entries(response)) {
    if (merged[name] !== undefined) throw new Error(`OpenAPI component name collision: ${name}`);
    merged[name] = schema;
  }
  return merged;
}

/* ── Drift comparison ───────────────────────────────────────────── */

/** `GET /api/v1/patients/{patientId}` for every operation in a document. */
export function operationKeys(document: Json): string[] {
  const keys: string[] = [];
  for (const [path, item] of Object.entries((document['paths'] ?? {}) as Json)) {
    for (const method of Object.keys(item as Json)) {
      keys.push(`${method.toUpperCase()} ${path}`);
    }
  }
  return keys.sort();
}

export interface SpecDiff {
  readonly identical: boolean;
  readonly addedOperations: readonly string[];
  readonly removedOperations: readonly string[];
  /** Operations present in both whose content differs. */
  readonly changedOperations: readonly string[];
}

/** Compares a generated document with the committed one. */
export function diffSpecs(committed: Json, generated: Json): SpecDiff {
  const before = new Set(operationKeys(committed));
  const after = new Set(operationKeys(generated));
  const added = [...after].filter((key) => !before.has(key));
  const removed = [...before].filter((key) => !after.has(key));

  const operationOf = (doc: Json, key: string): unknown => {
    const [method, ...rest] = key.split(' ');
    const path = rest.join(' ');
    return ((doc['paths'] as Json | undefined)?.[path] as Json | undefined)?.[
      method!.toLowerCase()
    ];
  };
  const changed = [...after]
    .filter((key) => before.has(key))
    .filter(
      (key) =>
        JSON.stringify(operationOf(committed, key)) !== JSON.stringify(operationOf(generated, key)),
    );

  return {
    identical: JSON.stringify(committed) === JSON.stringify(generated),
    addedOperations: added,
    removedOperations: removed,
    changedOperations: changed,
  };
}

export function renderDocument(document: Json): string {
  return `${JSON.stringify(document, null, 2)}\n`;
}
