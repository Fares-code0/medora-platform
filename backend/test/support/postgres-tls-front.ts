import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { connect, createServer, type AddressInfo, type Socket } from 'node:net';
import { join } from 'node:path';
import { TLSSocket } from 'node:tls';

const SSL_REQUEST = 80877103;

export interface ServerCertificate {
  readonly key: string;
  readonly cert: string;
}

/** Both server certificates name `localhost` only, not `127.0.0.1`. */
export interface TestCertificates {
  readonly trustedCa: string;
  readonly untrustedCa: string;
  /** Signed by the trusted CA. */
  readonly server: ServerCertificate;
  /** Signed by the untrusted CA: an impostor with the right name. */
  readonly impostor: ServerCertificate;
}

/** Two CAs, and a server certificate for `localhost` from each, generated in `dir`. */
export function createTestCertificates(dir: string): TestCertificates {
  const file = (name: string) => join(dir, name);
  const openssl = (...args: string[]) => execFileSync('openssl', args, { stdio: 'pipe' });
  writeFileSync(file('ext.cnf'), 'subjectAltName=DNS:localhost\n');
  const issue = (ca: string, name: string): ServerCertificate => {
    openssl('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', `/CN=medora-test-${ca}-ca`,
      '-keyout', file(`${ca}-ca.key`), '-out', file(`${ca}-ca.pem`));
    openssl('req', '-newkey', 'rsa:2048', '-nodes', '-subj', '/CN=localhost', '-keyout', file(`${name}.key`), '-out', file(`${name}.csr`));
    openssl('x509', '-req', '-in', file(`${name}.csr`), '-CA', file(`${ca}-ca.pem`), '-CAkey', file(`${ca}-ca.key`),
      '-CAcreateserial', '-days', '2', '-extfile', file('ext.cnf'), '-out', file(`${name}.pem`));
    return { key: file(`${name}.key`), cert: file(`${name}.pem`) };
  };
  const server = issue('trusted', 'server');
  const impostor = issue('untrusted', 'impostor');
  return { trustedCa: file('trusted-ca.pem'), untrustedCa: file('untrusted-ca.pem'), server, impostor };
}

export interface PostgresTlsFront {
  readonly port: number;
  /** Sessions whose client accepted the certificate and sent its startup message. */
  readonly accepted: () => number;
  /** Clients that spoke without asking for TLS first. */
  readonly plaintext: () => number;
  readonly reset: () => void;
  readonly close: () => void;
}

/**
 * A TLS-only front for the suite's PostgreSQL, which offers no TLS: answers the
 * SSLRequest, terminates TLS and relays the session. A session reaches the
 * database through it only over TLS that the client accepted. Without a
 * certificate it is a server that declines TLS.
 */
export function startPostgresTlsFront(databaseUrl: string, certificate?: ServerCertificate): Promise<PostgresTlsFront> {
  const upstream = new URL(databaseUrl);
  const identity = certificate && { key: readFileSync(certificate.key), cert: readFileSync(certificate.cert) };
  let accepted = 0;
  let plaintext = 0;
  const server = createServer((socket: Socket) => {
    socket.on('error', () => undefined);
    socket.once('data', (hello: Buffer) => {
      if (hello.length < 8 || hello.readInt32BE(4) !== SSL_REQUEST) {
        plaintext += 1;
        socket.destroy();
        return;
      }
      if (identity === undefined) {
        socket.write('N');
        // Anything the client still sends is a fallback to plaintext.
        socket.once('data', () => {
          plaintext += 1;
          socket.destroy();
        });
        return;
      }
      socket.write('S');
      const tls = new TLSSocket(socket, { isServer: true, ...identity });
      tls.on('error', () => tls.destroy());
      tls.once('data', (startup: Buffer) => {
        accepted += 1;
        tls.pause();
        const pg = connect(Number(upstream.port || '5432'), upstream.hostname, () => {
          pg.write(startup);
          tls.pipe(pg).pipe(tls);
        });
        pg.on('error', () => tls.destroy());
        tls.on('close', () => pg.destroy());
      });
    });
  });
  return new Promise((done) => {
    server.listen(0, '127.0.0.1', () =>
      done({
        port: (server.address() as AddressInfo).port,
        accepted: () => accepted,
        plaintext: () => plaintext,
        reset: () => {
          accepted = 0;
          plaintext = 0;
        },
        close: () => server.close(),
      }),
    );
  });
}
