import { SetMetadata, type CustomDecorator } from '@nestjs/common';

/**
 * Lets a route accept a live session that is locked for inactivity.
 *
 * The access-token guard refuses such a session everywhere with 401
 * `session_locked`. `POST /me/password/verify` is how it is unlocked, so it
 * is the only route that carries this marker; `POST /auth/logout` gets
 * through on `@AllowEndedSession()`. Everything else about the session is
 * still checked. Read from the handler only, never the controller, and
 * `test/session-idle.e2e-spec.ts` pins which handlers carry it.
 */
export const ALLOW_IDLE_SESSION_KEY = 'auth:allow-idle-session';

export const AllowIdleSession = (): CustomDecorator<string> =>
  SetMetadata(ALLOW_IDLE_SESSION_KEY, true);
