/**
 * Transport TLS for every PostgreSQL connection the application opens (#342).
 *
 * `DATABASE_SSL_MODE`:
 *   - `verify-full`: encrypt, and verify the server certificate against the CA in
 *     `DATABASE_SSL_CA_FILE` AND the hostname (Node's default `checkServerIdentity`
 *     runs because `rejectUnauthorized` is true). Required in production and
 *     staging (`productionRules`).
 *   - `disable` (default): the connection string is used exactly as before. Only
 *     allowed outside production and staging: local development and the CI
 *     PostgreSQL services, which do not offer TLS.
 *
 * ## Why the URL's own TLS parameters are removed
 *
 * `pg` merges what it parses from `connectionString` OVER the explicit options
 * (`connection-parameters.js`: `Object.assign({}, config, parse(connectionString))`).
 * A `?sslmode=disable` in the URL would therefore turn the explicit `ssl` object
 * into `false`, and `?sslmode=no-verify` or `?uselibpqcompat=true&sslmode=require`
 * into `rejectUnauthorized: false` — a silent downgrade. With `verify-full` the
 * TLS parameters are stripped from the URL before it reaches `pg`, so the
 * explicit options are the only TLS configuration; production and staging also
 * refuse a URL that carries them at all, so an operator is told rather than
 * silently overridden.
 *
 * ## The hostname is checked against the configured host, always
 *
 * `pg` passes `servername` to TLS only when the host is NOT an IP address, and
 * never passes `host` (`connection.js` upgradeToSSL). For an IP-addressed server
 * Node then checks the certificate against its default hostname, `localhost`, so
 * any `localhost` certificate from the trusted CA would pass. `checkServerIdentity`
 * here always verifies against the host in `DATABASE_URL` (a name or an IP).
 *
 * ## Failure is closed and secret-free
 *
 * A missing, unreadable or non-PEM CA file throws `DatabaseTlsError`, whose
 * message names the variable and the path (not a secret) and never the URL. An
 * untrusted certificate or a hostname mismatch fails the TLS handshake, so the
 * first query — and the boot, which connects eagerly — fails. Nothing falls
 * back to plaintext: `pg` with `ssl` set refuses a server that declines TLS.
 */
import { readFileSync } from 'node:fs';

import { checkServerIdentity, type ConnectionOptions, type PeerCertificate } from 'node:tls';

export const DATABASE_SSL_MODES = ['disable', 'verify-full'] as const;
export type DatabaseSslMode = (typeof DATABASE_SSL_MODES)[number];

/** Connection-string parameters `pg-connection-string` turns into TLS settings. */
export const URL_TLS_PARAMS = [
  'ssl',
  'sslmode',
  'sslcert',
  'sslkey',
  'sslrootcert',
  'sslnegotiation',
  'uselibpqcompat',
] as const;

export class DatabaseTlsError extends Error {
  override readonly name = 'DatabaseTlsError';
}

/** The TLS parameters present in a connection string (names only, never values). */
export function urlTlsParams(url: string): string[] {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return [];
  }
  return URL_TLS_PARAMS.filter((name) => parsed.searchParams.has(name));
}

/** The connection string without its TLS parameters; every other parameter is kept. */
export function stripTlsParams(url: string): string {
  const parsed = new URL(url);
  for (const name of URL_TLS_PARAMS) parsed.searchParams.delete(name);
  return parsed.toString();
}

/** Reads and checks the CA bundle; throws a secret-free `DatabaseTlsError` on any problem. */
export function readCa(path: string | undefined): string {
  if (path === undefined || path === '') {
    throw new DatabaseTlsError('DATABASE_SSL_MODE=verify-full needs DATABASE_SSL_CA_FILE (a PEM CA bundle).');
  }
  let pem: string;
  try {
    pem = readFileSync(path, 'utf8');
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? 'unreadable';
    throw new DatabaseTlsError(`DATABASE_SSL_CA_FILE could not be read (${code}): ${path}`);
  }
  if (!/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/.test(pem)) {
    throw new DatabaseTlsError(`DATABASE_SSL_CA_FILE is not a PEM certificate bundle: ${path}`);
  }
  return pem;
}

export interface DatabaseTlsEnv {
  readonly DATABASE_URL: string;
  readonly DATABASE_SSL_MODE: DatabaseSslMode;
  readonly DATABASE_SSL_CA_FILE?: string | undefined;
}

export interface DatabaseConnectionTls {
  readonly connectionString: string;
  /** Absent with `disable`: the connection string decides, as before. */
  readonly ssl?: ConnectionOptions;
}

/** The host TLS must verify: the URL's `host` parameter if given (pg prefers it), else its hostname. */
export function verifiedHost(url: string): string {
  const parsed = new URL(url);
  const host = parsed.searchParams.get('host') ?? decodeURIComponent(parsed.hostname).replace(/^\[(.*)\]$/, '$1');
  if (host === '' || host.startsWith('/')) {
    throw new DatabaseTlsError('DATABASE_SSL_MODE=verify-full needs a network host in DATABASE_URL (a name or an IP), not a socket path.');
  }
  return host;
}

/**
 * The connection string and `ssl` option for a `pg` Pool or Client. With
 * `verify-full` the result can never carry `rejectUnauthorized: false` and the
 * URL can never override it.
 */
export function databaseConnectionTls(env: DatabaseTlsEnv, url: string = env.DATABASE_URL): DatabaseConnectionTls {
  // Only an explicit verify-full enables TLS; production and staging cannot reach
  // this with anything else (`productionRules` refuses it at boot).
  if (env.DATABASE_SSL_MODE !== 'verify-full') return { connectionString: url };
  const host = verifiedHost(url);
  return {
    connectionString: stripTlsParams(url),
    ssl: {
      ca: readCa(env.DATABASE_SSL_CA_FILE),
      rejectUnauthorized: true,
      checkServerIdentity: (_servername: string, cert: PeerCertificate) => checkServerIdentity(host, cert),
    },
  };
}
