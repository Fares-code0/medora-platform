import { Inject, Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';

import { ConfigService } from '../../../config';
import { AUDIT_DISPATCHER, type AuditDispatcher } from '../../../shared/audit';
import { runAsSystem } from '../../../shared/database';

/** OD-004: how long a staff account may go without a second factor. */
export const STAFF_TWO_FACTOR_GRACE_DAYS = 14;

const DAY_MS = 24 * 60 * 60 * 1_000;

/** The columns the rule reads. All of them are on every loaded account. */
export interface StaffTwoFactorSubject {
  readonly twoFactorEnabled: boolean;
  readonly createdAt: Date;
  /** When the account became usable; `null` cannot sign in at all. */
  readonly emailVerifiedAt: Date | null;
  readonly role: { readonly code: string };
}

/** `GET /me/2fa` — what a client needs for its countdown. */
export interface TwoFactorEnrolmentWindow {
  /** The first instant at which sign-in and refresh are refused. */
  readonly deadline: string;
  /** Whole days left, rounded up: 1 on the last day, 0 once it has passed. */
  readonly daysRemaining: number;
}

/**
 * Mandatory two-factor for every non-patient role (OD-004, ADR-035 §7, #404).
 *
 * ## The rule
 *
 * An unenrolled staff account is refused a session from
 *
 *     max(SECURITY_STAFF_TWO_FACTOR_START, activation) + 14 days
 *
 * Activation (owner decision 2026-11-10) is read as `users.email_verified_at`:
 * no account signs in before it. `users.created_at` stands in while it is
 * null. With the setting unset nothing here applies.
 *
 * Administrators are not covered. They have no grace period, so there is no
 * deadline to count to: `LoginService` refuses them without a factor from the
 * first sign-in (ADR-035 §7).
 *
 * ## Why nobody can extend it
 *
 * Both inputs are out of the account's reach. The start date is deployment
 * configuration, not an administrator's panel. `users.email_verified_at` is
 * stamped once: `EmailVerificationService` writes it only while it is null, and
 * nothing clears it. Signing out, changing a password, a role, a hospital or an
 * employment, or being deactivated and reactivated all leave the deadline where
 * it was. Nothing is computed from a value a client sends.
 *
 * ## An account that became staff after it was created
 *
 * The moment a patient account was given a staff role is not stored in any
 * column. It is on an audit row, but that row is best-effort and is purged, so
 * a sign-in decision must not rest on it. Such an account is measured from its
 * activation as a patient, which can only shorten its grace period. It can
 * still enrol (`SignInEnrolmentService`), so it is never locked out.
 *
 * Every role other than `patient` and `admin` is covered, custom roles
 * included: a role added later is covered without being listed here.
 */
@Injectable()
export class StaffTwoFactorPolicy implements OnApplicationBootstrap {
  private readonly logger = new Logger(StaffTwoFactorPolicy.name);

  constructor(
    private readonly config: ConfigService,
    @Inject(AUDIT_DISPATCHER) private readonly audit: AuditDispatcher,
  ) {}

  /**
   * Records the start date each time a process boots with one. It comes from
   * the environment, so no request ever changes it and there would otherwise
   * be no trace of when it was switched on or moved.
   */
  async onApplicationBootstrap(): Promise<void> {
    const start = this.config.staffTwoFactorStart;
    if (start === null) return;

    this.logger.log({ startsAt: start.toISOString() }, 'Staff two-factor requirement is configured');
    await runAsSystem(() =>
      this.audit.record({
        action: 'auth.staff_two_factor_configured',
        actor: { userId: null, role: null },
        entityType: 'policy',
        entityId: 'staff_two_factor',
        metadata: { startsAt: start.toISOString(), graceDays: STAFF_TWO_FACTOR_GRACE_DAYS },
      }),
    );
  }

  /** Whether a start date is configured at all. */
  get configured(): boolean {
    return this.config.staffTwoFactorStart !== null;
  }

  /** Unenrolled staff, at or past the deadline: no session. */
  isOverdue(account: StaffTwoFactorSubject): boolean {
    const deadline = this.deadlineFor(account);
    return deadline !== null && Date.now() >= deadline;
  }

  /**
   * Whether the requirement has begun for this role. From then on a staff
   * member may not take the factor off: disabling and enrolling again would
   * replace it without proving the current one, which only re-enrolment may
   * do (Q7 / R4).
   */
  isInForceFor(roleCode: string): boolean {
    const start = this.config.staffTwoFactorStart;
    return start !== null && hasGracePeriod(roleCode) && Date.now() >= start.getTime();
  }

  /** Whether a start date is configured and this role is one it reaches. */
  appliesTo(roleCode: string): boolean {
    return this.configured && hasGracePeriod(roleCode);
  }

  /** The countdown, or `null` when the account has no deadline. */
  enrolmentWindow(account: StaffTwoFactorSubject): TwoFactorEnrolmentWindow | null {
    const deadline = this.deadlineFor(account);
    if (deadline === null) return null;
    return {
      deadline: new Date(deadline).toISOString(),
      daysRemaining: Math.max(0, Math.ceil((deadline - Date.now()) / DAY_MS)),
    };
  }

  private deadlineFor(account: StaffTwoFactorSubject): number | null {
    const start = this.config.staffTwoFactorStart;
    if (start === null || account.twoFactorEnabled || !hasGracePeriod(account.role.code)) return null;
    const activation = account.emailVerifiedAt ?? account.createdAt;
    return Math.max(start.getTime(), activation.getTime()) + STAFF_TWO_FACTOR_GRACE_DAYS * DAY_MS;
  }
}

function hasGracePeriod(roleCode: string): boolean {
  return roleCode !== 'patient' && roleCode !== 'admin';
}
