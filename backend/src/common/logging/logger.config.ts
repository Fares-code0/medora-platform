import type { IncomingMessage, ServerResponse } from 'node:http';

import type { Params } from 'nestjs-pino';

import type { RoutedRequest } from '../http/matched-route';

import { getCorrelationId } from './correlation';
import { describeLoggedErrors, serializeLoggedError } from './error-description';
import {
  loggablePath,
  maskLoggedText,
  maskLogArguments,
  REDACTION_CENSOR,
  REDACTION_PATHS,
} from './redaction';

/**
 * pino JSON logging bound to the correlation id (RM M1.3).
 *
 * Structured JSON in every environment except local development, where
 * `pino-pretty` makes it readable. The serialisers deliberately emit no
 * request or response body — see `redaction.ts` for why.
 *
 * Takes its inputs as arguments rather than reading `process.env`
 * (RM M3.1): `common/` sits below `config/` in the layering, so it
 * cannot import the validated environment, and reading the raw one here
 * would put a second, unvalidated source of configuration in the
 * codebase — the exact thing the env contract exists to prevent.
 */
export interface LoggerOptionsInput {
  readonly appEnv: string;
  /**
   * Already validated against pino's levels by the env schema. Absent
   * means "choose for me", which is what the fallback below does.
   */
  readonly logLevel?: string | undefined;
}

export function buildLoggerOptions({ appEnv, logLevel }: LoggerOptionsInput): Params {
  const isDevelopment = appEnv === 'development';

  return {
    pinoHttp: {
      level: logLevel ?? (isDevelopment ? 'debug' : 'info'),

      // Every line carries the id the client sent, so a support
      // reference resolves to one request across every service.
      genReqId: (request: IncomingMessage) =>
        getCorrelationId(request as Parameters<typeof getCorrelationId>[0]),

      redact: {
        paths: [...REDACTION_PATHS],
        censor: REDACTION_CENSOR,
      },

      // #55, ADR-061 §3 item 11: the backstop for free text. `redact`
      // matches keys, so a handle or an address inside a message string a
      // call site built (`Using the platform timezone: ${reason}`) or in a
      // field like `entityId` passes it. Every string argument, and the
      // string values one level into the merge object, are masked here,
      // once, for every logger in the process — see `maskLogArguments`.
      // Errors are described first (`describeLoggedErrors`): pino copies a
      // bare error's raw message into `msg`, and only `err` has a serialiser.
      hooks: {
        logMethod(args, method) {
          method.apply(
            this,
            maskLogArguments(describeLoggedErrors(args)) as Parameters<typeof method>,
          );
        },
      },

      serializers: {
        // No address here: this is bound before the request is routed and stands
        // on every line written meanwhile. `path` below says where it went.
        req: (request: IncomingMessage & { id?: string; method?: string }) => ({
          // The id can be the client's `X-Correlation-Id`, whose character
          // set admits a `PT-…` handle. It is bound to the request's child
          // logger, where the `logMethod` hook never reaches, so it is
          // masked here (#55). A generated uuid has no `pt` and is kept.
          id: typeof request.id === 'string' ? maskLoggedText(request.id) : request.id,
          method: request.method,
        }),
        res: (response: ServerResponse) => ({ statusCode: response.statusCode }),
        // Name, code, stack and (except for Prisma) message — never the
        // enumerable rest, which is where a driver error carries the row
        // it refused. See `error-description.ts`.
        err: serializeLoggedError,
      },

      // The one line per request, written when the response is finished, adds the
      // route it was answered by. Under the name the exception filter uses too.
      customSuccessObject: (request: IncomingMessage, response, line: object) => ({
        ...line,
        path: loggablePath(request as RoutedRequest, response.statusCode),
      }),
      customErrorObject: (request: IncomingMessage, response, _error, line: object) => ({
        ...line,
        path: loggablePath(request as RoutedRequest, response.statusCode),
      }),

      // 4xx is the client's problem and is not an application warning;
      // 5xx is ours. Anything else is routine traffic.
      customLogLevel: (_request, response: ServerResponse, error?: Error) => {
        if (error !== undefined || response.statusCode >= 500) return 'error';
        if (response.statusCode >= 400) return 'info';
        return 'info';
      },

      ...(isDevelopment
        ? {
            transport: {
              target: 'pino-pretty',
              options: { singleLine: true, translateTime: 'HH:MM:ss.l' },
            },
          }
        : {}),
    },
  };
}
