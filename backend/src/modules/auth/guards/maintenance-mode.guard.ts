import { type CanActivate, type ExecutionContext, HttpStatus, Injectable, Logger } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';

import { ALLOW_ENDED_SESSION_KEY } from '../../../common/auth/allow-ended-session.decorator';
import { AUTHENTICATED_USER, type RequestWithUser } from '../../../common/auth/authenticated-user';
import { IS_PUBLIC_KEY } from '../../../common/auth/public.decorator';
import { AppException } from '../../../common/errors/app.exception';
import { describeError } from '../../../common/logging/error-description';
import { PolicyService, type PolicySettings } from '../../../config';

/**
 * Shown when an administrator switched maintenance on without writing a
 * message. The settings panel allows an empty one (`maintenanceMessage`
 * is `text(300)`), and a 503 with an empty `message` would leave the
 * client nothing to display.
 */
export const DEFAULT_MAINTENANCE_MESSAGE = 'Medora is undergoing maintenance. Please try again later.';

/** Shown when the setting could not be read; says nothing about maintenance. */
export const MAINTENANCE_UNKNOWN_MESSAGE = 'The service is temporarily unavailable. Please try again.';

/** The role that keeps working through a maintenance window. */
const ADMIN_ROLE = 'admin';

/**
 * Maintenance mode (RM M38.3, API §19.7).
 *
 * > API §19.7 — "via 19.2 general slice — when on, middleware returns 503
 * > + message to non-admin requests"
 *
 * The flag has been settable since M24.6 and resolved by `PolicyService`
 * (database over `MAINTENANCE_MODE`), but nothing read it: an
 * administrator could switch maintenance on and every user carried on as
 * before. This is the reader.
 *
 * ## Why a guard and not middleware
 *
 * §19.7 says "middleware", but the decision it describes needs the
 * caller's role, and the role is known only once `AccessTokenGuard` has
 * verified the token. Nest middleware runs before every guard, so a
 * middleware would have to verify the token a second time. A global
 * guard registered after authentication reads the principal that is
 * already there — the behaviour §19.7 states, in the place that can
 * implement it.
 *
 * ## Who passes
 *
 * - **Administrators** — the contract's exception, and the people who
 *   switch it off again.
 * - **`@Public()` routes** — sign-in, refresh, registration, the
 *   invitation flow and the health probe. An administrator has to be able
 *   to *obtain* a session during a window, which means login cannot be
 *   closed to an anonymous caller who has not yet said who they are; and
 *   an orchestrator's health check must keep answering, or a maintenance
 *   window becomes a restart loop. A non-administrator who signs in is
 *   refused on the first authenticated call that follows.
 *
 * Everyone else receives 503 `service_unavailable` carrying the
 * configured message (API §0.3: 5xx carries `ref`).
 *
 * ## Cost
 *
 * The flag is read on each authenticated, non-administrator request.
 * The policy is deliberately uncached (M3.3: caching a policy needs M31's
 * invalidation story), so this is one small read of `platform_settings` per
 * request — the price of a switch that takes effect immediately on every
 * instance. For a doctor the authorization guard's own statement has just
 * read it (#175, `guard-policy-rows.ts`).
 *
 * ## When the flag cannot be read
 *
 * When the read fails, the request is refused, 503. The environment default is
 * "off", so falling back to it would let everyone in while an administrator
 * has the platform closed. A read that succeeds and finds no stored switch, or
 * one that is not a boolean, still means the environment default
 * (`PolicyService`). A doctor's switch is read by the authorization guard's
 * statement, so on most routes that guard fails first: with a retryable 503
 * when the database is busy, otherwise with a 500.
 *
 * Signing out is the exception (owner decision, 2026-12-26): when the read
 * fails, the `@AllowEndedSession()` route, `POST /auth/logout`, goes ahead.
 * Refusing it would leave the session open, and all it can do is end the
 * caller's own; `AccessTokenGuard` has already checked whose it is. A
 * maintenance window that was read still refuses it.
 */
@Injectable()
export class MaintenanceModeGuard implements CanActivate {
  private readonly logger = new Logger(MaintenanceModeGuard.name);

  constructor(
    private readonly reflector: Reflector,
    private readonly policy: PolicyService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic === true) return true;

    const request = context.switchToHttp().getRequest<Request & RequestWithUser>();
    // Registered after `AccessTokenGuard`, so a non-public route always
    // has a principal here. Its absence is not ours to decide.
    if (request[AUTHENTICATED_USER]?.role === ADMIN_ROLE) return true;

    const policy = await this.policyOrRefuse(context);
    if (policy === 'signing-out' || !policy.maintenanceMode) return true;

    const message = policy.maintenanceMessage.trim();
    throw new AppException(HttpStatus.SERVICE_UNAVAILABLE, {
      message: message.length > 0 ? message : DEFAULT_MAINTENANCE_MESSAGE,
      code: 'service_unavailable',
    });
  }

  private async policyOrRefuse(context: ExecutionContext): Promise<PolicySettings | 'signing-out'> {
    try {
      return await this.policy.currentStrict();
    } catch (error) {
      if (this.reflector.get<boolean | undefined>(ALLOW_ENDED_SESSION_KEY, context.getHandler()) === true) {
        this.logger.error({ err: describeError(error) }, 'Maintenance setting unreadable; allowing the sign-out');
        return 'signing-out';
      }
      this.logger.error({ err: describeError(error) }, 'Maintenance setting unreadable; refusing the request');
      throw new AppException(HttpStatus.SERVICE_UNAVAILABLE, {
        message: MAINTENANCE_UNKNOWN_MESSAGE,
        code: 'service_unavailable',
      });
    }
  }
}
