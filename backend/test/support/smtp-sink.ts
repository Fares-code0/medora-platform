import { createServer, type Server, type Socket } from 'node:net';
import { once } from 'node:events';
import { createSecureContext, TLSSocket } from 'node:tls';

/**
 * A minimal in-process SMTP server that captures what was sent.
 *
 * The roadmap's M6.1 verification is "mailhog shows the email". Mailhog
 * needs Docker, and this environment has no daemon (see the M1 gate
 * note) — so rather than record the check as unverifiable, the same
 * property is proven against a real SMTP conversation held over a real
 * socket. `SmtpMailer` cannot tell this apart from mailhog: it speaks
 * ESMTP on a port and gets the same replies.
 *
 * What that buys over a mocked transport is the part most likely to be
 * wrong — that the message is actually handed to a relay, with the
 * recipient and subject the flow intended, rather than constructed and
 * dropped.
 *
 * Only the subset of RFC 5321 nodemailer uses on a plain connection is
 * implemented: EHLO, MAIL FROM, RCPT TO, DATA, QUIT. No AUTH and no
 * STARTTLS are advertised, which is exactly mailhog's default posture.
 *
 * With `SmtpSinkOptions` it is a relay instead (#496): TLS from the first byte
 * or by STARTTLS, and AUTH advertised, so a test can see what a client sent
 * before it had a verified connection.
 */
export interface SmtpSinkOptions {
  /** PEM key and certificate. Without them the sink speaks no TLS. */
  readonly certificate?: { readonly key: string; readonly cert: string };
  /** TLS from the first byte (port 465) rather than by STARTTLS. */
  readonly implicitTls?: boolean;
  readonly auth?: boolean;
  /** Stops answering at this verb: `GREETING`, `EHLO`, … or `.`, the end of the message. */
  readonly silentAt?: string;
  /** At `silentAt`, sends one byte of a reply that never ends this often (ms). */
  readonly dripMs?: number;
  /** Delays the answer to a complete message (ms). */
  readonly replyDelayMs?: number;
}

/** One line a client sent outside a message, and whether it was encrypted. */
export interface SmtpLine {
  readonly line: string;
  readonly encrypted: boolean;
}

export interface CapturedMail {
  readonly from: string;
  readonly recipients: readonly string[];
  /** The raw DATA payload — headers and body, CRLF line endings. */
  readonly raw: string;
}

export class SmtpSink {
  private readonly server: Server;
  private readonly captured: CapturedMail[] = [];
  private readonly received: SmtpLine[] = [];
  private readonly sockets = new Set<Socket>();

  private constructor(private readonly options: SmtpSinkOptions) {
    this.server = createServer((socket) => {
      this.sockets.add(socket);
      socket.on('close', () => this.sockets.delete(socket));
      if (options.implicitTls === true) this.handle(this.encrypt(socket), true);
      else this.handle(socket, false);
    });
  }

  static async start(options: SmtpSinkOptions = {}): Promise<SmtpSink> {
    const sink = new SmtpSink(options);
    sink.server.listen(0, '127.0.0.1');
    await once(sink.server, 'listening');
    return sink;
  }

  get port(): number {
    const address = this.server.address();
    if (address === null || typeof address === 'string') {
      throw new Error('SMTP sink is not listening on a TCP port');
    }
    return address.port;
  }

  get messages(): readonly CapturedMail[] {
    return this.captured;
  }

  /** Every line received outside a message, in order. */
  get lines(): readonly SmtpLine[] {
    return this.received;
  }

  /** Connections still open. */
  get connections(): number {
    return this.sockets.size;
  }

  /** The most recent message to an address, or `undefined`. */
  lastTo(address: string): CapturedMail | undefined {
    return [...this.captured].reverse().find((mail) => mail.recipients.includes(address));
  }

  clear(): void {
    this.captured.length = 0;
    this.received.length = 0;
  }

  async stop(): Promise<void> {
    // Sockets kept alive by nodemailer's connection pool would hold the
    // server open past `close()`, and Vitest would hang on teardown
    // rather than fail.
    for (const socket of this.sockets) socket.destroy();
    this.server.close();
    await once(this.server, 'close');
  }

  private encrypt(socket: Socket): TLSSocket {
    const secure = new TLSSocket(socket, {
      isServer: true,
      secureContext: createSecureContext(this.options.certificate),
    });
    // A client that refuses the certificate ends the handshake with an alert.
    socket.on('error', () => secure.destroy());
    return secure;
  }

  /** True when the sink stops answering here. */
  private silent(socket: Socket, verb: string): boolean {
    const { silentAt, dripMs } = this.options;
    if (silentAt !== verb) return false;
    if (dripMs !== undefined) {
      const drip = setInterval(() => socket.write('2'), dripMs);
      socket.on('close', () => clearInterval(drip));
    }
    return true;
  }

  private handle(socket: Socket, encrypted: boolean, greet = true): void {
    let buffer = '';
    let inData = false;
    let from = '';
    let recipients: string[] = [];
    let data = '';

    socket.setEncoding('utf8');
    if (greet && !this.silent(socket, 'GREETING')) socket.write('220 smtp-sink ESMTP ready\r\n');

    socket.on('data', (chunk: string) => {
      buffer += chunk;

      for (;;) {
        const index = buffer.indexOf('\r\n');
        if (index === -1) break;
        const line = buffer.slice(0, index);
        buffer = buffer.slice(index + 2);

        if (inData) {
          if (line === '.') {
            inData = false;
            this.captured.push({ from, recipients, raw: data });
            from = '';
            recipients = [];
            data = '';
            if (this.silent(socket, '.')) return;
            const queued = (): void => void socket.write('250 2.0.0 Ok: queued\r\n');
            if (this.options.replyDelayMs === undefined) queued();
            else setTimeout(queued, this.options.replyDelayMs);
          } else {
            // Dot-stuffing: a line that began with '.' was doubled.
            data += (line.startsWith('..') ? line.slice(1) : line) + '\r\n';
          }
          continue;
        }

        this.received.push({ line, encrypted });
        const command = line.slice(0, 4).toUpperCase();
        if (this.silent(socket, command)) return;
        if (command === 'EHLO') {
          // By default no AUTH, no STARTTLS — mailhog's default, and what
          // keeps nodemailer from trying to authenticate.
          const starttls = this.options.certificate !== undefined && !encrypted;
          socket.write(
            `250-smtp-sink\r\n${starttls ? '250-STARTTLS\r\n' : ''}` +
              `${this.options.auth === true ? '250-AUTH PLAIN\r\n' : ''}250 8BITMIME\r\n`,
          );
        } else if (command === 'STAR') {
          if (this.options.certificate === undefined || encrypted) {
            socket.write('502 5.5.1 Not implemented\r\n');
            continue;
          }
          socket.removeAllListeners('data');
          socket.write('220 2.0.0 Ready to start TLS\r\n');
          this.handle(this.encrypt(socket), true, false);
          return;
        } else if (command === 'AUTH') {
          socket.write('235 2.7.0 Accepted\r\n');
        } else if (command === 'HELO') {
          socket.write('250 smtp-sink\r\n');
        } else if (command === 'MAIL') {
          from = extractAddress(line);
          socket.write('250 2.1.0 Ok\r\n');
        } else if (command === 'RCPT') {
          recipients.push(extractAddress(line));
          socket.write('250 2.1.5 Ok\r\n');
        } else if (command === 'DATA') {
          inData = true;
          socket.write('354 End data with <CR><LF>.<CR><LF>\r\n');
        } else if (command === 'QUIT') {
          socket.write('221 2.0.0 Bye\r\n');
          socket.end();
        } else if (command === 'RSET') {
          from = '';
          recipients = [];
          socket.write('250 2.0.0 Ok\r\n');
        } else {
          socket.write('250 2.0.0 Ok\r\n');
        }
      }
    });

    socket.on('error', () => {
      // A client that disconnects mid-conversation is not a test failure;
      // the assertions are about what was captured, not about the socket.
      socket.destroy();
    });
  }
}

/** `MAIL FROM:<a@b>` → `a@b`. */
function extractAddress(line: string): string {
  const match = /<([^>]*)>/.exec(line);
  return match?.[1] ?? '';
}

/** Reads a header out of a captured message's raw payload. */
export function header(mail: CapturedMail, name: string): string | undefined {
  const pattern = new RegExp(`^${name}:\\s*(.*)$`, 'im');
  return pattern.exec(mail.raw)?.[1]?.trim();
}

/**
 * The body, decoded the way a mail client would.
 *
 * Quoted-printable is not an optional nicety here. Nodemailer encodes
 * text parts that way by default, and its **soft line breaks** wrap at
 * 76 characters — which lands in the middle of an auth link, because
 * `http://localhost:5173/reset-password?token=` plus a 43-character
 * base64url token is longer than that. A test that read the raw payload
 * would extract a truncated token and then assert, quite happily, that
 * it does not match the stored hash.
 */
export function body(mail: CapturedMail): string {
  const separator = mail.raw.indexOf('\r\n\r\n');
  const raw = separator === -1 ? mail.raw : mail.raw.slice(separator + 4);

  if ((header(mail, 'Content-Transfer-Encoding') ?? '').toLowerCase() !== 'quoted-printable') {
    return raw;
  }

  return decodeQuotedPrintable(raw);
}

/** RFC 2045 §6.7 — soft line breaks, then `=XX` escapes. */
function decodeQuotedPrintable(text: string): string {
  return text
    .replace(/=\r?\n/g, '')
    .replace(/=([0-9A-Fa-f]{2})/g, (_match, hex: string) =>
      String.fromCharCode(Number.parseInt(hex, 16)),
    );
}
