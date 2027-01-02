/**
 * Child process of `test/smtp-tls.e2e-spec.ts` (#496): sends one message and runs
 * the readiness check through the real `SmtpMailer`, once per case.
 *
 * A process of its own because Node reads NODE_EXTRA_CA_CERTS only at start.
 * Argument: a JSON array of `SmtpProbeCase`. Output, last line: a JSON array of
 * `SmtpProbeResult`, in the same order.
 */
import { Socket } from 'node:net';

import { ConfigService } from '../../src/config/config.service';
import type { Env } from '../../src/config/env.schema';
import { SmtpMailer, smtpDiagnostics } from '../../src/shared/mail/smtp.mailer';

export interface SmtpProbeCase {
  readonly appEnv: string;
  readonly host: string;
  readonly port: number;
  /** Configures the mailer with port 465, as an operator would for implicit TLS. */
  readonly implicitTls: boolean;
  readonly user: string;
  readonly password: string;
  readonly to: string;
  readonly text: string;
}

export interface SmtpProbeResult {
  readonly sent: boolean;
  /** `ok`, or what the mailer logged about the failure. */
  readonly send: unknown;
  readonly verify: unknown;
}

// Only root may listen on 465, so a connection to it is led to the sink's port.
// Nothing about TLS is touched: the mailer still sees and decides on 465.
let sinkPort = 0;
const connect = Socket.prototype.connect as (...args: unknown[]) => Socket;
Socket.prototype.connect = function (this: Socket, ...args: unknown[]) {
  const [first, ...rest] = args;
  if (first === 465) return connect.call(this, sinkPort, ...rest);
  if (typeof first === 'object' && first !== null && (first as { port?: unknown }).port === 465) {
    return connect.call(this, { ...first, port: sinkPort }, ...rest);
  }
  return connect.call(this, ...args);
};

async function run(probe: SmtpProbeCase): Promise<SmtpProbeResult> {
  sinkPort = probe.port;
  const mailer = new SmtpMailer(
    new ConfigService({
      APP_ENV: probe.appEnv,
      SMTP_HOST: probe.host,
      SMTP_PORT: probe.implicitTls ? 465 : probe.port,
      SMTP_USER: probe.user,
      SMTP_PASSWORD: probe.password,
      SMTP_FROM: 'Medora <no-reply@medora.test>',
    } as Env),
  );
  let logged: unknown = 'ok';
  Object.defineProperty(mailer, 'logger', { value: { error: (payload: unknown) => (logged = payload) } });

  const verify = await mailer.verify().then(
    () => 'ok',
    (error: unknown) => smtpDiagnostics(error),
  );
  const { ok } = await mailer.trySend({ to: probe.to, subject: 'Reset your password', text: probe.text });
  return { sent: ok, send: logged, verify };
}

void (async () => {
  const results: SmtpProbeResult[] = [];
  for (const probe of JSON.parse(process.argv[2] ?? '[]') as SmtpProbeCase[]) results.push(await run(probe));
  console.log(JSON.stringify(results));
})();
