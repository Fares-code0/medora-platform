import { Inject, Injectable } from '@nestjs/common';

import { ConfigService } from '../../../config';
import { type Prisma, TokenKind } from '../../../generated/prisma/client';
import { PrismaService } from '../../../shared/database';
import { AUTH_MAIL_TOPIC, OUTBOX, type OutboxMessage, type OutboxPort } from '../../../shared/outbox';
import { IdentityRepository } from '../repositories/identity.repository';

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
 * **One attempt.** The row is marked `failed` before the send and `delivered`
 * after it. A process that stops in between leaves a record and no second mail.
 *
 * **Nothing about an address is revealed.** A public route records a request
 * for every address, also one with no account, and decides nothing itself. The
 * cooldown and the checks on the account are the worker's.
 */
export type AuthMailKind = 'verify_email' | 'password_reset' | 'admin_invitation' | 'recovery_code_used';

/** What a run did. `skipped`: nothing was due (no account, cooldown, already verified). */
export interface AuthMailRunResult {
  readonly sent: number;
  readonly skipped: number;
  readonly failed: number;
}

type Outcome = 'sent' | 'skipped' | { readonly failed: string };

interface ClaimedRequest {
  readonly id: string;
  readonly payload: { readonly kind?: unknown; readonly subjectId?: unknown };
  readonly requestedAt: Date;
}

export const AUTH_MAIL_JOB_TIMEOUT_MS = 120_000;
/** Long enough for a send that starts last to connect and hand its message over. */
const CLAIM_WINDOW_MS = 85_000;

/** Fixed texts for `last_error`: nothing personal to mask. */
export const UNCONFIRMED = 'The send was started and its outcome was not recorded; it is not sent again';
const TOO_OLD = 'The request was older than the link it asks for; not sent';

@Injectable()
export class AuthMailQueueService {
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

  /** Records a request on its own. `subjectId` is `null` for an address with no account. */
  request(kind: AuthMailKind, subjectId: string | null): Promise<void> {
    return this.outbox.publish(message(kind, subjectId));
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
    const counts = { sent: 0, skipped: 0, failed: 0 };
    while (Date.now() < claimUntil && signal?.aborted !== true) {
      const claimed = await this.claimNext();
      if (claimed === null) break;
      const outcome = await this.send(claimed);
      await this.record(claimed, outcome);
      counts[typeof outcome === 'string' ? outcome : 'failed'] += 1;
    }
    return counts;
  }

  /** Takes the oldest waiting request for exactly one worker, and spends its one attempt. */
  private async claimNext(): Promise<ClaimedRequest | null> {
    const rows = await this.prisma.$queryRaw<ClaimedRequest[]>`
      WITH next AS (
        SELECT id
        FROM domain_events
        WHERE status = 'pending' AND topic = ${AUTH_MAIL_TOPIC}
        ORDER BY created_at, id
        FOR UPDATE SKIP LOCKED
        LIMIT 1
      )
      UPDATE domain_events AS e
      SET status = 'failed', attempts = e.attempts + 1, last_error = ${UNCONFIRMED}
      FROM next
      WHERE e.id = next.id
      RETURNING e.id, e.payload, e.created_at AS "requestedAt"
    `;
    return rows[0] ?? null;
  }

  private async send({ payload, requestedAt }: ClaimedRequest): Promise<Outcome> {
    const { kind, subjectId } = payload;
    if (typeof subjectId !== 'string') return 'skipped';
    if (kind === 'admin_invitation') return this.sendInvitation(subjectId);

    const user = await this.identity.findById(subjectId);
    if (user === null) return 'skipped';

    switch (kind) {
      case 'recovery_code_used':
        return outcomeOf(await this.mail.sendRecoveryCodeUsed(user.email, user.displayName, requestedAt));
      case 'verify_email': {
        if (user.emailVerifiedAt !== null) return 'skipped';
        const token = await this.newToken(user.id, TokenKind.EMAIL_VERIFICATION, EMAIL_VERIFICATION_TTL_SECONDS, requestedAt);
        if (typeof token !== 'string') return token.outcome;
        return outcomeOf(await this.mail.sendEmailVerification(user.email, token, user.displayName));
      }
      case 'password_reset': {
        const token = await this.newToken(user.id, TokenKind.PASSWORD_RESET, PASSWORD_RESET_TTL_SECONDS, requestedAt);
        if (typeof token !== 'string') return token.outcome;
        return outcomeOf(await this.mail.sendPasswordReset(user.email, token, user.displayName));
      }
      default:
        return { failed: 'Unknown kind of mail' };
    }
  }

  /** A new link's token, or why there is none: asked for too long ago, or one was just sent. */
  private async newToken(
    userId: string,
    kind: TokenKind,
    ttlSeconds: number,
    requestedAt: Date,
  ): Promise<string | { readonly outcome: Outcome }> {
    if (Date.now() - requestedAt.getTime() > ttlSeconds * 1_000) return { outcome: { failed: TOO_OLD } };

    const last = await this.tokens.lastIssuedAt(userId, kind);
    if (last !== null && Date.now() - last.getTime() < RESEND_COOLDOWN_SECONDS * 1_000) return { outcome: 'skipped' };

    return (await this.tokens.issue(userId, kind, ttlSeconds)).raw;
  }

  /**
   * The invitation has held the hash of a value nobody was told. It gets its
   * real one here, while it can still be accepted; its end date does not move.
   */
  private async sendInvitation(invitationId: string): Promise<Outcome> {
    const raw = this.secrets.randomToken();
    const open = { id: invitationId, acceptedAt: null, revokedAt: null, expiresAt: { gt: new Date() } };
    const { count } = await this.prisma.db.adminInvitation.updateMany({
      where: open,
      data: { tokenHash: this.secrets.hash(raw) },
    });
    if (count === 0) return 'skipped';

    const invitation = await this.prisma.db.adminInvitation.findUniqueOrThrow({
      where: { id: invitationId },
      select: { email: true, expiresAt: true, role: { select: { code: true } } },
    });
    return outcomeOf(
      await this.mail.sendAdminInvitation(invitation.email, raw, invitation.role.code, invitation.expiresAt),
    );
  }

  private async record({ id, payload }: ClaimedRequest, outcome: Outcome): Promise<void> {
    // An address with no account leaves nothing behind.
    if (payload.subjectId === null) {
      await this.prisma.db.domainEvent.deleteMany({ where: { id } });
      return;
    }
    await this.prisma.db.domainEvent.updateMany({
      where: { id },
      data:
        typeof outcome === 'string'
          ? { status: 'delivered', deliveredAt: new Date(), lastError: null }
          : { lastError: outcome.failed },
    });
  }
}

function message(kind: AuthMailKind, subjectId: string | null): OutboxMessage {
  return { topic: AUTH_MAIL_TOPIC, payload: { kind, subjectId } };
}

function outcomeOf(result: { readonly ok: boolean; readonly error?: string }): Outcome {
  return result.ok ? 'sent' : { failed: result.error ?? 'The mail was not sent' };
}
