import type { INestApplication } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';

import { routeOf } from '../../common/http/matched-route';

import { MetricsRegistry } from './metrics.registry';

/**
 * Records every HTTP request in the registry (M38.1).
 *
 * Express middleware registered **before** the body parsers, not a Nest
 * interceptor: an interceptor never sees a request the router did not
 * match, or one a body parser refused (413, 415), and those are exactly
 * the responses an error-rate panel exists to show. The route is read
 * when the response finishes, because Express matches it after this runs.
 */
export function applyHttpMetrics(app: INestApplication): void {
  const registry = app.get(MetricsRegistry);

  app.use((request: Request, response: Response, next: NextFunction) => {
    const started = process.hrtime.bigint();

    response.on('finish', () => {
      const seconds = Number(process.hrtime.bigint() - started) / 1e9;
      registry.observeHttp(request.method, routeOf(request), response.statusCode, seconds);
    });

    next();
  });
}
