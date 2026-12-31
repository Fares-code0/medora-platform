import { createHash } from 'node:crypto';

import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';

import { AppException } from '../../../common/errors/app.exception';
import { describeError } from '../../../common/logging/error-description';
import { ACTIVITY_RECORDER, type ActivityRecorder } from '../../../shared/activity';
import { AUDIT_DISPATCHER, type AuditDispatcher } from '../../../shared/audit';
import { EnvelopeService } from '../../../shared/crypto';
import { PrismaService, runAsSystem } from '../../../shared/database';
import type { SignInEnrolmentSetupInput } from '../dto/two-factor.schema';
import { IdentityRepository, type UserWithCredentials } from '../repositories/identity.repository';

import { AuthMailService } from './auth-mail.service';
import { CredentialLockoutService } from './credential-lockout.service';
import { LoginService, type RequestContext } from './login.service';
import { OTP_CHALLENGE_TTL_SECONDS } from './otp-challenge.service';
import { RecoveryCodeService } from './recovery-code.service';
import { SessionService } from './session.service';
import { StaffTwoFactorPolicy } from './staff-two-factor.policy';
import { claimTotpStep } from './totp-claim';
import { type TotpEnrolment, TotpService } from './totp.service';
import { TwoFactorService } from './two-factor.service';

/** `POST /auth/2fa/setup` — shown once, exactly as at `POST /me/2fa/setup`. */
export interface SignInEnrolment extends TotpEnrolment {
  /** Presented to `/auth/2fa/enable` with a code from the new secret. */
  readonly enrolmentToken: string;
}

interface SignInEnrolmentClaims {
  readonly typ: '2fa_sign_in_enrol';
  readonly sub: string;
  /** Digest of the pending secret and the password hash it was issued under. */
  readonly bas: string;
}

/**
 * Enrolment for staff whom sign-in refuses for want of a second factor: the
 * grace period has ended (OD-004, #404), or the platform demands a factor of
 * everyone. Only while a start date is configured.
 *
 * Such an account gets no session, and `/me/2fa` needs one. These two public
 * calls are the only thing left open to it. They ask for everything the
 * signed-in route does:
 *
 *  1. `setup` proves the password through sign-in's own check (same budget,
 *     lockout, history, timing and account-state refusals), then issues the
 *     secret and the recovery codes.
 *  2. `enable` proves a code from that secret, and only then turns the factor
 *     on.
 *
 * Neither answers with a session. The user signs in afterwards, with the
 * password and a code, like any enrolled account. The token between the two
 * steps opens nothing else, lasts as long as a step-up challenge, and dies when
 * the pending secret or the password changes.
 *
 * Administrators are refused: they have no grace period, and an administrator
 * account gets its factor through the invitation (ADR-035 §7).
 */
@Injectable()
export class SignInEnrolmentService {
  private readonly logger = new Logger(SignInEnrolmentService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly identity: IdentityRepository,
    private readonly login: LoginService,
    private readonly policy: StaffTwoFactorPolicy,
    private readonly twoFactor: TwoFactorService,
    private readonly totp: TotpService,
    private readonly envelope: EnvelopeService,
    private readonly recoveryCodes: RecoveryCodeService,
    private readonly lockout: CredentialLockoutService,
    private readonly sessions: SessionService,
    private readonly jwt: JwtService,
    private readonly mail: AuthMailService,
    @Inject(AUDIT_DISPATCHER) private readonly audit: AuditDispatcher,
    @Inject(ACTIVITY_RECORDER) private readonly activity: ActivityRecorder,
  ) {}

  setup(input: SignInEnrolmentSetupInput, context: RequestContext = {}): Promise<SignInEnrolment> {
    this.assertConfigured();
    // Pre-authentication (D-02), like every other sign-in step.
    return runAsSystem(() => this.setupAsSystem(input, context));
  }

  private async setupAsSystem(
    input: SignInEnrolmentSetupInput,
    context: RequestContext,
  ): Promise<SignInEnrolment> {
    const user = await this.login.provePassword(input, context);
    // Before the lockout counter is touched: for an enrolled account it also
    // holds second-factor guesses, which a password must not clear (AUTH-07).
    await this.assertEligible(user, context, input.email.trim());
    await this.lockout.clear(user.id);

    const enrolment = this.totp.enrol(user.email);
    const secretEnc = this.envelope.encrypt(enrolment.secret);
    const stored = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT user_id FROM user_credentials WHERE user_id = ${user.id}::uuid FOR UPDATE`;
      const credential = await tx.userCredential.findUnique({
        where: { userId: user.id },
        select: { passwordHash: true, user: { select: { twoFactorEnabled: true } } },
      });
      if (
        credential === null ||
        credential.user.twoFactorEnabled ||
        credential.passwordHash !== user.credentials?.passwordHash
      ) {
        return false;
      }
      await tx.userCredential.update({
        where: { userId: user.id },
        data: {
          totpSecretEnc: secretEnc,
          totpLastStep: null,
          recoveryCodesEnc: this.recoveryCodes.seal(enrolment.recoveryCodes),
        },
      });
      return true;
    });
    if (!stored) throw await this.notApplicable(user, context, input.email.trim());

    await this.record('auth.two_factor_setup', user, context);

    const claims: SignInEnrolmentClaims = {
      typ: '2fa_sign_in_enrol',
      sub: user.id,
      bas: digestOf(secretEnc, user.credentials?.passwordHash ?? ''),
    };
    return {
      ...enrolment,
      enrolmentToken: await this.jwt.signAsync(claims, { expiresIn: OTP_CHALLENGE_TTL_SECONDS }),
    };
  }

  enable(enrolmentToken: string, code: string, context: RequestContext = {}): Promise<void> {
    this.assertConfigured();
    return runAsSystem(() => this.enableAsSystem(enrolmentToken, code, context));
  }

  private async enableAsSystem(
    enrolmentToken: string,
    code: string,
    context: RequestContext,
  ): Promise<void> {
    const claims = await this.claimsOf(enrolmentToken);
    const user = claims === null ? null : await this.identity.findById(claims.sub);
    if (claims === null || user === null || !isCurrent(user.credentials, claims)) {
      throw tokenInvalid();
    }
    // Suspended, terminated or given another role since step 1.
    await this.login.assertMaySignIn(user, context);
    await this.assertEligible(user, context);

    // The account's one guess budget, reserved first (AUTH-07).
    // Refusals are in the sign-in history, as wrong passwords are.
    const lockedFor = await this.lockout.reserveSecondFactorAttempt(user.id);
    if (lockedFor > 0) {
      await this.login.fail(user.email, user.id, 'rate_limited', context);
      throw AppException.rateLimited(lockedFor, 'Too many failed attempts');
    }

    const secret = await this.twoFactor.secretFor(user.id);
    const step = secret === null ? null : this.totp.matchStep(secret, code);
    if (step === null) {
      const locked = await this.lockout.lockedForSeconds(user.id);
      await this.login.fail(user.email, user.id, locked > 0 ? 'rate_limited' : 'otp_invalid', context);
      if (locked > 0) throw AppException.rateLimited(locked, 'Too many failed attempts');
      throw AppException.unauthorized('otp_invalid', 'That code is not valid');
    }

    const enabled = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT user_id FROM user_credentials WHERE user_id = ${user.id}::uuid FOR UPDATE`;
      const credential = await tx.userCredential.findUnique({
        where: { userId: user.id },
        select: {
          totpSecretEnc: true,
          passwordHash: true,
          user: { select: { twoFactorEnabled: true } },
        },
      });
      // Replaced by a later setup, or already enabled, while this one waited.
      const secretEnc = credential?.totpSecretEnc ?? null;
      if (credential === null || secretEnc === null || credential.user.twoFactorEnabled || !isCurrent(credential, claims)) {
        return false;
      }
      // Used up here, so the same code does not also open the first sign-in.
      if (!(await claimTotpStep(tx, user.id, secretEnc, step))) return false;
      // eslint-disable-next-line local/soft-delete-write-where -- the account was resolved by a filtered read in this request, and no application path writes users.deleted_at
      await tx.user.update({ where: { id: user.id }, data: { twoFactorEnabled: true } });
      // A session opened by the password alone must not become refreshable
      // again because the factor now exists.
      await this.sessions.revokeAllFor(user.id, tx);
      return true;
    });
    if (!enabled) throw tokenInvalid();

    await this.lockout.clear(user.id);
    await this.activity.record({
      userId: user.id,
      kind: 'security',
      summary: 'Two-factor authentication enabled',
    });
    await this.record('auth.two_factor_enable', user, context);

    // No session shows the account holder this happened, so mail does. Not
    // awaited: a slow relay must not hold up an enrolment already committed.
    void this.mail
      .sendTwoFactorEnabledAtSignIn(user.email, user.displayName, new Date())
      .catch((error: unknown) => {
        this.logger.warn({ err: describeError(error) }, 'Two-factor notice was not sent');
      });
  }

  /** With no start date there is nothing to enrol for here, for anybody. */
  private assertConfigured(): void {
    if (!this.policy.configured) throw AppException.notFound();
  }

  /**
   * Only an account sign-in would refuse for want of a factor. The password was
   * right, so a refusal is recorded in the sign-in history, as sign-in's own
   * refusals are. Without `attemptedEmail` no password was given (`enable`
   * repeated by a double click), and nothing is recorded.
   */
  private async assertEligible(
    user: UserWithCredentials,
    context: RequestContext,
    attemptedEmail?: string,
  ): Promise<void> {
    if (user.role.code === 'admin') {
      if (attemptedEmail !== undefined) {
        await this.login.fail(attemptedEmail, user.id, 'two_factor_required', context);
      }
      throw new AppException(HttpStatus.FORBIDDEN, {
        message: 'This account requires two-factor authentication. Contact your administrator.',
        code: 'two_factor_required',
      });
    }
    if (this.policy.isOverdue(user)) return;
    // Still in the grace period, but sign-in demands a factor of everyone.
    if (
      !user.twoFactorEnabled &&
      this.policy.appliesTo(user.role.code) &&
      (await this.login.secondFactorDemanded(user, context, attemptedEmail ?? user.email))
    ) {
      return;
    }
    throw await this.notApplicable(user, context, attemptedEmail);
  }

  private async notApplicable(
    user: UserWithCredentials,
    context: RequestContext,
    attemptedEmail?: string,
  ): Promise<AppException> {
    if (attemptedEmail !== undefined) {
      await this.login.fail(attemptedEmail, user.id, 'enrolment_not_applicable', context);
    }
    return AppException.conflict('This account cannot enrol here. Sign in instead.');
  }

  private async claimsOf(token: string): Promise<SignInEnrolmentClaims | null> {
    let claims: Partial<SignInEnrolmentClaims>;
    try {
      claims = await this.jwt.verifyAsync<Partial<SignInEnrolmentClaims>>(token);
    } catch {
      return null;
    }
    // Access, step-up and re-enrolment tokens are signed with the same key.
    if (claims.typ !== '2fa_sign_in_enrol') return null;
    if (typeof claims.sub !== 'string' || typeof claims.bas !== 'string') return null;
    return claims as SignInEnrolmentClaims;
  }

  private record(action: string, user: UserWithCredentials, context: RequestContext): Promise<void> {
    return this.audit.record({
      action,
      actor: {
        userId: user.id,
        role: user.role.code,
        ...(context.ipAddress === undefined ? {} : { ipAddress: context.ipAddress }),
      },
      entityType: 'user',
      entityId: user.publicId,
      metadata: { atSignIn: true },
    });
  }
}

function isCurrent(
  credential: { readonly totpSecretEnc: Uint8Array | null; readonly passwordHash: string } | null,
  claims: SignInEnrolmentClaims,
): boolean {
  if (credential === null || credential.totpSecretEnc === null) return false;
  return digestOf(credential.totpSecretEnc, credential.passwordHash) === claims.bas;
}

function digestOf(secretEnc: Uint8Array, passwordHash: string): string {
  return createHash('sha256').update(secretEnc).update(passwordHash).digest('hex');
}

function tokenInvalid(): AppException {
  return AppException.unauthorized('token_invalid', 'Enrollment is not valid');
}
