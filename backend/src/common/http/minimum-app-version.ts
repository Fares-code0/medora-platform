import type { NestExpressApplication } from '@nestjs/platform-express';
import type { NextFunction, Request, Response } from 'express';

import { isMobileClient } from './client-type';

/** The spelling `patient-app/src/features/app-version/version.ts` reads. */
export const MINIMUM_APP_VERSION_HEADER = 'X-Minimum-App-Version';

/**
 * Tells the patient app the oldest version still allowed to run (#500).
 *
 * Registered with the header policy, ahead of the body parsers, guards and
 * routes, so a 401, 404, 413 or 429 carries it as a 200 does: a build whose
 * every call is failing is one a forced upgrade has to reach.
 *
 * Only a request that declares `X-Client-Type: mobile` is answered with it.
 * A web response is unchanged, so the header is not in
 * `CORS_EXPOSED_HEADERS`, and no `Vary` is added: every response is
 * `no-store` or `private` (`cache-policy.ts`), so no shared cache can hand
 * one client's response to another.
 *
 * With no version configured nothing is registered.
 */
export function applyMinimumAppVersion(
  app: NestExpressApplication,
  version: string | undefined,
): void {
  if (version === undefined) return;

  app.use((request: Request, response: Response, next: NextFunction) => {
    if (isMobileClient(request)) response.setHeader(MINIMUM_APP_VERSION_HEADER, version);
    next();
  });
}
