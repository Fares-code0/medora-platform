import { Socket } from 'node:net';

import { Injectable, Logger } from '@nestjs/common';
import { createTransport, type Transporter } from 'nodemailer';
import type SMTPTransport from 'nodemailer/lib/smtp-transport';

import { ConfigService } from '../../config';

import type { Mailer, MailMessage, MailResult } from './mail.types';

interface TimeLimits {
  /** DNS, TCP, the greeting and the TLS handshake together. */
  readonly connectMs: number;
  /** Everything up to the end of the message. */
  readonly beforeHandoverMs: number;
  /** The relay's answer to the message. */
  readonly afterHandoverMs: number;
}

export const SEND_LIMITS: TimeLimits = { connectMs: 10_000, beforeHandoverMs: 30_000, afterHandoverMs: 120_000 };
/** Shorter: load balancers poll the probe, and it hands nothing over. */
const PROBE_LIMITS: TimeLimits = { connectMs: 3_000, beforeHandoverMs: 5_000, afterHandoverMs: 0 };

/**
 * SMTP delivery (RM M6.1).
 *
 * Points at mailhog in development (`SMTP_HOST=localhost`, `SMTP_PORT=1025`,
 * no authentication; `SMTP_HOST=mailhog` when the API itself runs inside
 * the compose network) and at a real relay everywhere else. `secure` follows
 * the port and credentials are sent only when both are present.
 *
 * ## TLS (#496)
 *
 * In production and staging no credential, address or message is sent before a
 * TLS handshake that verified the certificate and the host name: implicit TLS
 * on 465, mandatory STARTTLS on any other port. A relay that offers no TLS,
 * an untrusted certificate or a wrong name fails the send and the readiness
 * probe alike, because both use the same options. A private CA is trusted
 * through `NODE_EXTRA_CA_CERTS`, as for Redis and object storage
 * (`config/service-tls.ts`); no setting turns the verification off.
 * Elsewhere STARTTLS stays opportunistic, for mailhog and the test sink.
 *
 * ## Time limits (#491)
 *
 * nodemailer has no limit for a whole send, only for a connection and for
 * silence, and a relay that trickles bytes never trips the second. So each
 * send has its own socket, which is destroyed at the limit: a send reported
 * as failed cannot still be going on. There are two limits, because only one
 * side of the hand-over is safe to give up on early:
 *
 *  - **Before the message has been handed over** the relay cannot have
 *    accepted it, so a retry cannot duplicate it: 30 s.
 *  - **After it**, only the relay's answer is missing. Giving up is ambiguous:
 *    the relay may have the message, and the notification worker will send it
 *    again. That job is itself cut off after 120 s, so the wait is as long;
 *    a shorter one would turn slow answers that are recorded today into
 *    duplicates. Together they stay well inside the 10-minute delivery lease.
 *
 * ## Failure is logged, not thrown
 *
 * See the port's own comment. The one thing this class must never do is
 * log the message body: a reset link in a log file is a password reset
 * anyone with log access can complete. `logFailure` records the
 * recipient's domain and the subject, and nothing else.
 */
@Injectable()
export class SmtpMailer implements Mailer {
  private readonly logger = new Logger(SmtpMailer.name);
  private readonly options: SMTPTransport.Options;
  private readonly from: string;
  private readonly sendLimits = SEND_LIMITS;

  constructor(config: ConfigService) {
    const { env } = config;
    const user = env.SMTP_USER ?? '';
    const password = env.SMTP_PASSWORD ?? '';

    this.from = env.SMTP_FROM;
    this.options = {
      host: env.SMTP_HOST,
      port: env.SMTP_PORT,
      // 465 is implicit TLS; everything else negotiates STARTTLS if the
      // server offers it. mailhog offers neither, which is why this is
      // driven by the port rather than hard-coded to true.
      secure: env.SMTP_PORT === 465,
      ...(config.enforcesBootSafety
        ? { requireTLS: true, tls: { rejectUnauthorized: true, minVersion: 'TLSv1.2' as const } }
        : {}),
      ...(user.length > 0 && password.length > 0 ? { auth: { user, pass: password } } : {}),
    };
  }

  /** Connects, greets and (when configured) authenticates; sends nothing. */
  async verify(): Promise<void> {
    await this.withTransport(PROBE_LIMITS, (transporter) => transporter.verify());
  }

  /** One SMTP session on a socket of its own, destroyed when a limit passes. */
  private async withTransport<T>(
    limits: TimeLimits,
    use: (transporter: Transporter) => Promise<T>,
  ): Promise<T> {
    const socket = new Socket();
    const transporter = createTransport({
      ...this.options,
      socket,
      connectionTimeout: limits.connectMs,
      greetingTimeout: limits.connectMs,
      socketTimeout: Math.max(limits.beforeHandoverMs, limits.afterHandoverMs),
    });

    let expired: string | undefined;
    const limit = (ms: number, timeoutType: string): NodeJS.Timeout =>
      setTimeout(() => {
        expired = timeoutType;
        socket.destroy();
      }, ms);
    let timer = limit(limits.beforeHandoverMs, 'SEND_TIMEOUT');

    transporter.use('stream', (mail, done) => {
      mail.message.processFunc((message) => {
        // Read to its end only once the relay has accepted DATA.
        message.once('end', () => {
          clearTimeout(timer);
          if (expired === undefined) timer = limit(limits.afterHandoverMs, 'REPLY_TIMEOUT');
        });
        return message;
      });
      done();
    });

    try {
      return await use(transporter);
    } catch (error) {
      if (expired === undefined) throw error;
      throw Object.assign(new Error('SMTP time limit exceeded'), { code: 'ETIMEDOUT', timeoutType: expired });
    } finally {
      clearTimeout(timer);
      // The result is known; what is left is QUIT, which nodemailer does not wait
      // for. A relay that never finishes answering it must not keep the socket.
      setTimeout(() => socket.destroy(), limits.connectMs).unref();
    }
  }

  async send(message: MailMessage): Promise<void> {
    await this.trySend(message);
  }

  /**
   * One transport call, two callers.
   *
   * `send` discards the result and `trySend` returns it, so auth mail
   * keeps its fire-and-forget contract while M19.5 can write an honest
   * `sent`/`failed` into `notification_deliveries`. Writing them as two
   * methods over two `sendMail` calls would let the headers, the `from`
   * and the TLS decision drift apart.
   */
  async trySend(message: MailMessage): Promise<MailResult> {
    try {
      const info: unknown = await this.withTransport(this.sendLimits, (transporter) =>
        transporter.sendMail({
          from: this.from,
          to: message.to,
          subject: message.subject,
          text: message.text,
          ...(message.html === undefined ? {} : { html: message.html }),
        }),
      );

      const providerRef =
        typeof info === 'object' && info !== null && 'messageId' in info
          ? String(info.messageId)
          : undefined;

      return providerRef === undefined ? { ok: true } : { ok: true, providerRef };
    } catch (error) {
      this.logFailure(message, error);

      // The *reason* travels no further than the class that logged it:
      // an SMTP rejection can quote the recipient back, and
      // `notification_deliveries.error` is read by an administrator, not
      // by the addressee. A stable string is what the column needs.
      return { ok: false, error: 'smtp-delivery-failed' };
    }
  }

  /**
   * The recipient's **domain**, never the address, and never the body.
   * MG §11.6 keeps identifiers out of logs; the domain is enough to tell
   * "our relay is down" from "that one tenant's server is rejecting us".
   *
   * Nor the error itself: a refused recipient comes back in nodemailer's
   * `message` ("all recipients were rejected: 550 5.1.1 <addr>…"), its
   * `response` and its `rejected[]`. The error's code, the server's reply
   * code and the SMTP verb are the diagnostic part, and none quotes data.
   */
  private logFailure(message: MailMessage, error: unknown): void {
    const domain = message.to.split('@')[1] ?? 'unknown';
    this.logger.error(
      { smtp: smtpDiagnostics(error), domain, subject: message.subject },
      'Mail delivery failed',
    );
  }
}

/**
 * The fields of a nodemailer error that identify a failure without quoting it.
 *
 * Spelled `type` and `errorCode`, not `name` and `code`: `redaction.ts`
 * censors those two keys one level down in every logged object, so under
 * `smtp.name` and `smtp.code` the line reached the log store as
 * `[redacted]` — the same trap `error-description.ts` records for `err`.
 * `failureReason` is not `reason` for that cause too: `reason` is a clinical key.
 *
 * `failureReason` is why a connection failed: the TLS or system code nodemailer keeps
 * in `originalCode` (`SELF_SIGNED_CERT_IN_CHAIN`, `ERR_TLS_CERT_ALTNAME_INVALID`,
 * `ECONNREFUSED`), or which time limit passed. `REPLY_TIMEOUT` means the
 * relay may have accepted the message; so can a connection lost at that point
 * (`errorCode` `ECONNECTION` or `ESOCKET`). Constants only, never a message text.
 */
export function smtpDiagnostics(error: unknown): Record<string, string | number> {
  if (!(error instanceof Error)) return { thrown: typeof error };

  const { code, originalCode, timeoutType, responseCode, command } = error as {
    code?: unknown;
    originalCode?: unknown;
    timeoutType?: unknown;
    responseCode?: unknown;
    command?: unknown;
  };

  const failureReason = originalCode ?? timeoutType;

  return {
    type: error.name,
    ...(typeof code === 'string' ? { errorCode: code } : {}),
    ...(typeof failureReason === 'string' ? { failureReason } : {}),
    ...(typeof responseCode === 'number' ? { responseCode } : {}),
    ...(typeof command === 'string' ? { command } : {}),
  };
}
