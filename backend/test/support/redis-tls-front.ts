import { readFileSync } from 'node:fs';
import { connect, type AddressInfo } from 'node:net';
import { createServer } from 'node:tls';

export interface RedisTlsFront {
  readonly port: number;
  /** Sessions whose client accepted the certificate and sent a first command. */
  readonly sessions: () => number;
  /** Connections that did not complete a TLS handshake: refused certificates, or cleartext. */
  readonly refused: () => number;
  readonly close: () => void;
}

/**
 * A TLS-only Redis for #341: terminates TLS with the given certificate and
 * relays the session to the suite's own (cleartext) Redis. The relay opens only
 * when the client has sent a command, so a session reaches Redis through it only
 * over TLS that the client accepted.
 */
export function startRedisTlsFront(certificate: { readonly key: string; readonly cert: string }): Promise<RedisTlsFront> {
  const upstream = new URL(process.env['REDIS_URL'] ?? 'redis://localhost:6379');
  let sessions = 0;
  let refused = 0;
  const server = createServer({ key: readFileSync(certificate.key), cert: readFileSync(certificate.cert) }, (client) => {
    client.on('error', () => client.destroy());
    client.once('data', (first: Buffer) => {
      sessions += 1;
      client.pause();
      const redis = connect(Number(upstream.port || '6379'), upstream.hostname, () => {
        redis.write(first);
        client.pipe(redis).pipe(client);
      });
      redis.on('error', () => client.destroy());
      client.on('close', () => redis.destroy());
    });
  });
  server.on('tlsClientError', () => {
    refused += 1;
  });
  return new Promise((done) => {
    server.listen(0, '127.0.0.1', () =>
      done({
        port: (server.address() as AddressInfo).port,
        sessions: () => sessions,
        refused: () => refused,
        close: () => server.close(),
      }),
    );
  });
}
