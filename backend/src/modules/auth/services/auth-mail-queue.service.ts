import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';

import { AppException } from '../../../common/errors/app.exception';
import { describeError } from '../../../common/logging/error-description';
import { ConfigService } from '../../../config';
import { type Prisma, TokenKind } from '../../../generated/prisma/client';
import { DATABASE_BUSY_RETRY_AFTER_SECONDS, PrismaService } from '../../../shared/database';
import type { MailResult } from '../../../shared/mail';
import { AUTH_MAIL_TOPIC, OUTBOX, type OutboxMessage, type OutboxPort } from '../../../shared/outbox';
import { IdentityRepository, type UserWithCredentials } from '../repositories/identity.repository';

import { AuthMailService } from './auth-mail.service';
import { RESEND_COOLDOWN_SECONDS } from './otp-challenge.service';
import { SecretService } from './secret.service';
import {
  EMAIL_VERIFICATION_TTL_SECONDS,
  PASSWORD_RESET_TTL_SECONDS,
  VerificationTokenService,
} from './verification-token.service';

/**
 * Sends the account mails outside the request (#537), so a slow mail relay no
 * longer holds up registration, a resend, password recovery, an administrator
 * invitation or a sign-in with a recovery code.
 *
 * Off until `AUTH_MAIL_QUEUE_ENABLED` is set, which waits for Security's
 * approval. See `backend/docs/AUTH_MAIL_QUEUE.md`.
 *
 * **What is stored.** One `domain_events` row with the kind of mail and the id
 * of the account (or invitation) it is for. No link, code, address or text: the
 * worker creates the one-time token when it sends.
 *
 * **One send, never two.** The transaction that creates the link also marks the
 * row `failed`; only then is the relay contacted, and `delivered` is written
 * after it. A process that stops in between leaves a record and no second mail.
 *
 * **Nothing is lost before that.** Until that transaction commits the row stays
 * `pending`, so an error, or a worker that stopped, is tried again by a later
 * run, `AUTH_MAIL_MAX_ATTEMPTS` times in all.
 *
 * **Nothing about an address is revealed.** A public route records a request
 * for every address, also one with no account, and decides nothing itself. The
 * cooldown and the checks on the account are the worker's.
 */
export type AuthMailKind = 'verify_email' | 'password_reset' | 'admin_invitation' | 'recovery_code_used';

/**
 * What a run did. `skipped`: nothing was due (no account, cooldown, already
 * verified). `retried`: an error before the send; the request waits for a later run.
 */
export interface AuthMailRunResult {
  readonly sent: number;
  readonly skipped: number;
  readonly failed: number;
  readonly retried: number;
}

/** Contacts the relay. Whoever holds one has spent the request's one send. */
type Send = () => Promise<MailResult>;
type Outcome = 'sent' | 'skipped' | { readonly failed: string };

interface ClaimedRequest {
  readonly id: string;
  readonly payload: { readonly kind?: unknown; readonly subjectId?: unknown };
  readonly requestedAt: Date;
  /** This attempt's number. A row that shows another one belongs to another worker. */
  readonly attempts: number;
}

export const AUTH_MAIL_JOB_TIMEOUT_MS = 120_000;
/** Long enough for a send that starts last to connect and hand its message over. */
const CLAIM_WINDOW_MS = 85_000;

/**
 * How often a request is tried while nothing has reached the relay, and how long
 * after an attempt starts the next one may. Technical values, as the notification
 * outbox has them. The job runs every minute, so the attempts are one or two
 * minutes apart.
 */
export const AUTH_MAIL_MAX_ATTEMPTS = 5;
const RETRY_DELAY_SECONDS = 50;

/** Fixed texts for `last_error`: nothing personal to mask. */
export const UNCONFIRMED = 'The send was started and its outcome was not recorded; it is not sent again';
export const NOT_PREPARED = 'An error before the mail relay was contacted; nothing was sent';
const TOO_OLD = 'The request was older than the link it asks for; not sent';

@Injectable()
export class AuthMailQueueService {
  private readonly logger = new Logger(AuthMailQueueService.name);

  constructor(
    private readonly config: ConfigService,
    private readonly prisma: PrismaService,
    private readonly identity: IdentityRepository,
    private readonly tokens: VerificationTokenService,
    private readonly secrets: SecretService,
    private readonly mail: AuthMailService,
    @Inject(OUTBOX) private readonly outbox: OutboxPort,
  ) {}

  get enabled(): boolean {
    return this.config.env.AUTH_MAIL_QUEUE_ENABLED;
  }

  /**
   * Records a request on its own. `subjectId` is `null` for an address with no account.
   *
   * 503 when it cannot be stored. The public routes store one row for every
   * address, so this answer is the same for all of them and says nothing about an
   * account. An "accepted" would promise a mail that nobody is going to send.
   */
  async request(kind: AuthMailKind, subjectId: string | null): Promise<void> {
    try {
      // Not `publish`: it logs a failure and lets the caller go on.
      await this.outbox.publishWithin(this.prisma, message(kind, subjectId));
    } catch (error) {
      this.logger.error({ err: describeError(error), kind }, 'Could not store a request for an account mail');
      throw new AppException(HttpStatus.SERVICE_UNAVAILABLE, {
        message: 'The request could not be accepted. Try again in a moment.',
        code: 'service_unavailable',
        // The wait every other retryable 503 of the database gives (#281).
        retryAfterSeconds: DATABASE_BUSY_RETRY_AFTER_SECONDS,
      });
    }
  }

  /** Records a request with the change it belongs to: both are saved or neither. */
  requestWithin(tx: Prisma.TransactionClient, kind: AuthMailKind, subjectId: string): Promise<void> {
    return this.outbox.publishWithin(tx, message(kind, subjectId));
  }

  /**
   * The job. Runs whether or not the queue is on, so turning it off loses
   * nothing. The job runner gives it the `system` scope it needs.
   */
  async run(signal?: AbortSignal, claimWindowMs: number = CLAIM_WINDOW_MS): Promise<AuthMailRunResult> {
    const claimUntil = Date.now() + claimWindowMs;
    const counts = { sent: 0, skipped: 0, failed: 0, retried: 0 };
    while (Date.now() < claimUntil && signal?.aborted !== true) {
      const claimed = await this.claimNext();
      if (claimed === null) break;
      const result = await this.handle(claimed);
      if (result !== 'superseded') counts[result] += 1;
    }
    return counts;
  }

  /**
   * Grants one worker an attempt on the next request that is due. The row stays
   * `pending`: until `prepare` commits, a worker that stops has lost nothing.
   * Both times are the database's clock.
   */
  private async claimNext(): Promise<ClaimedRequest | null> {
    const rows = await this.prisma.$queryRaw<ClaimedRequest[]>`
      WITH next AS (
        SELECT id
        FROM domain_events
        WHERE status = 'pending' AND topic = ${AUTH_MAIL_TOPIC}
          AND (next_attempt_at IS NULL OR next_attempt_at <= now())
        ORDER BY attempts, created_at, id
        FOR UPDATE SKIP LOCKED
        LIMIT 1
      )
      UPDATE domain_events AS e
      SET attempts = e.attempts + 1,
          next_attempt_at = now() + make_interval(secs => ${RETRY_DELAY_SECONDS}::double precision)
      FROM next
      WHERE e.id = next.id
      RETURNING e.id, e.payload, e.created_at AS "requestedAt", e.attempts
    `;
    return rows[0] ?? null;
  }

  private async handle(claimed: ClaimedRequest): Promise<keyof AuthMailRunResult | 'superseded'> {
    // Every attempt it had was started and never finished.
    if (claimed.attempts > AUTH_MAIL_MAX_ATTEMPTS) return this.putBack(claimed, true);

    let next: Send | Outcome | 'superseded';
    try {
      next = await this.prepare(claimed);
    } catch (error) {
      const last = claimed.attempts === AUTH_MAIL_MAX_ATTEMPTS;
      this.logger.error(
        { err: describeError(error), eventId: claimed.id, attempt: claimed.attempts, last },
        'Could not prepare an account mail',
      );
      return this.putBack(claimed, last);
    }

    if (next === 'superseded') return next;
    if (typeof next !== 'function') return countedAs(next);
    const outcome = outcomeOf(await next());
    await this.record(this.prisma, claimed, outcome);
    return countedAs(outcome);
  }

  /**
   * Everything before the relay, in one transaction: the request is spent, and
   * the link it needs is created. An error undoes both, so the next attempt finds
   * neither a spent request nor a link that starts the cooldown.
   *
   * Spending comes first and decides. A worker that was so slow that another one
   * has taken its request changes nothing here, and sends nothing.
   */
  private async prepare(claimed: ClaimedRequest): Promise<Send | Outcome | 'superseded'> {
    const { kind, subjectId } = claimed.payload;
    const id = typeof subjectId === 'string' ? subjectId : null;
    const user = id === null || kind === 'admin_invitation' ? null : await this.identity.findById(id);

    return this.prisma.$transaction(async (tx) => {
      const { count } = await tx.domainEvent.updateMany({
        where: waiting(claimed),
        data: { status: 'failed', lastError: UNCONFIRMED, nextAttemptAt: null },
      });
      if (count === 0) return 'superseded';

      const next =
        id !== null && kind === 'admin_invitation'
          ? await this.invitation(tx, id)
          : user === null
            ? 'skipped'
            : await this.accountMail(tx, user, claimed);
      if (typeof next !== 'function') await this.record(tx, claimed, next);
      return next;
    });
  }

  private async accountMail(
    tx: Prisma.TransactionClient,
    user: UserWithCredentials,
    { payload, requestedAt }: ClaimedRequest,
  ): Promise<Send | Outcome> {
    switch (payload.kind) {
      case 'recovery_code_used':
        return () => this.mail.sendRecoveryCodeUsed(user.email, user.displayName, requestedAt);
      case 'verify_email': {
        if (user.emailVerifiedAt !== null) return 'skipped';
        const token = await this.newToken(tx, user.id, TokenKind.EMAIL_VERIFICATION, EMAIL_VERIFICATION_TTL_SECONDS, requestedAt);
        if (typeof token !== 'string') return token.outcome;
        return () => this.mail.sendEmailVerification(user.email, token, user.displayName);
      }
      case 'password_reset': {
        const token = await this.newToken(tx, user.id, TokenKind.PASSWORD_RESET, PASSWORD_RESET_TTL_SECONDS, requestedAt);
        if (typeof token !== 'string') return token.outcome;
        return () => this.mail.sendPasswordReset(user.email, token, user.displayName);
      }
      default:
        return { failed: 'Unknown kind of mail' };
    }
  }

  /** A new link's token, or why there is none: asked for too long ago, or one was just sent. */
  private async newToken(
    tx: Prisma.TransactionClient,
    userId: string,
    kind: TokenKind,
    ttlSeconds: number,
    requestedAt: Date,
  ): Promise<string | { readonly outcome: Outcome }> {
    if (Date.now() - requestedAt.getTime() > ttlSeconds * 1_000) return { outcome: { failed: TOO_OLD } };

    // One worker at a time per account, so the second one sees the link of the first.
    await tx.$queryRaw`SELECT id FROM users WHERE id = ${userId}::uuid FOR NO KEY UPDATE`;
    const last = await this.tokens.lastIssuedAt(userId, kind, tx);
    if (last !== null && Date.now() - last.getTime() < RESEND_COOLDOWN_SECONDS * 1_000) return { outcome: 'skipped' };

    return (await this.tokens.issue(userId, kind, ttlSeconds, tx)).raw;
  }

  /**
   * The invitation has held the hash of a value nobody was told. It gets its
   * real one here, while it can still be accepted; its end date does not move.
   */
  private async invitation(tx: Prisma.TransactionClient, invitationId: string): Promise<Send | Outcome> {
    const raw = this.secrets.randomToken();
    const open = { id: invitationId, acceptedAt: null, revokedAt: null, expiresAt: { gt: new Date() } };
    const { count } = await tx.adminInvitation.updateMany({
      where: open,
      data: { tokenHash: this.secrets.hash(raw) },
    });
    if (count === 0) return 'skipped';

    const { email, expiresAt, role } = await tx.adminInvitation.findUniqueOrThrow({
      where: { id: invitationId },
      select: { email: true, expiresAt: true, role: { select: { code: true } } },
    });
    return () => this.mail.sendAdminInvitation(email, raw, role.code, expiresAt);
  }

  /** Nothing reached the relay: the request waits for its next attempt, or ends here after the last one. */
  private async putBack(claimed: ClaimedRequest, last: boolean): Promise<'retried' | 'failed' | 'superseded'> {
    const { count } = await this.prisma.domainEvent.updateMany({
      where: waiting(claimed),
      data: { lastError: NOT_PREPARED, ...(last ? { status: 'failed', nextAttemptAt: null } : {}) },
    });
    if (count === 0) return 'superseded';
    return last ? 'failed' : 'retried';
  }

  /** The result of a request this worker has spent; nobody else writes the row any more. */
  private async record(
    client: Prisma.TransactionClient,
    { id, payload }: ClaimedRequest,
    outcome: Outcome,
  ): Promise<void> {
    // An address with no account leaves nothing behind.
    if (payload.subjectId === null) {
      await client.domainEvent.deleteMany({ where: { id } });
      return;
    }
    await client.domainEvent.updateMany({
      where: { id },
      data:
        typeof outcome === 'string'
          ? { status: 'delivered', deliveredAt: new Date(), lastError: null }
          : { lastError: outcome.failed },
    });
  }
}

/** The row while this worker's attempt is the current one and nothing was sent. */
function waiting({ id, attempts }: ClaimedRequest) {
  return { id, attempts, status: 'pending' };
}

function message(kind: AuthMailKind, subjectId: string | null): OutboxMessage {
  return { topic: AUTH_MAIL_TOPIC, payload: { kind, subjectId } };
}

function outcomeOf(result: MailResult): Outcome {
  return result.ok ? 'sent' : { failed: result.error ?? 'The mail was not sent' };
}

function countedAs(outcome: Outcome): 'sent' | 'skipped' | 'failed' {
  return typeof outcome === 'string' ? outcome : 'failed';
}
