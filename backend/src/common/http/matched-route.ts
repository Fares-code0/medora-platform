/**
 * The route a request was answered by, for what is kept about a request
 * after it: the metrics labels and the request log. Both name the matched
 * **pattern** (`/api/v1/patients/:patientId`), never the path a client sent.
 */

/** Stands for every request no controller serves. */
export const UNMATCHED_ROUTE = '<unmatched>';

/** The part of an Express request the router fills in. */
export interface RoutedRequest {
  readonly route?: unknown;
  readonly baseUrl?: string;
  readonly params?: Readonly<Record<string, unknown>>;
}

/**
 * The matched pattern. Read it when the response finishes or from inside the
 * handler, because Express matches the route after the middleware has run.
 *
 * A wildcard is not an endpoint: Nest mounts module middleware registered
 * `forRoutes('*')` (the correlation id) as two route layers, so a path no
 * controller serves arrives here with `/api/v1/*` as its route, and the bare
 * prefix with `/api/v1$`. Both are counted as unmatched, which is what they are.
 */
export function routeOf(request: RoutedRequest): string {
  const route = request.route;
  if (typeof route !== 'object' || route === null || !('path' in route)) return UNMATCHED_ROUTE;
  const path = route.path;
  if (typeof path !== 'string' || path === '*') return UNMATCHED_ROUTE;
  if (path.endsWith('/*') || path.endsWith('$')) return UNMATCHED_ROUTE;
  return `${request.baseUrl ?? ''}${path}`;
}
