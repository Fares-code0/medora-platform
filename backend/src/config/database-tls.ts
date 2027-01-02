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
import { isAbsolute, resolve as resolvePath } from 'node:path';

import { checkServerIdentity, type ConnectionOptions, type PeerCertificate } from 'node:tls';

export const DATABASE_SSL_MODES = ['disable', 'verify-full'] as const;
export type DatabaseSslMode = (typeof DATABASE_SSL_MODES)[number];

/**
 * Connection-string parameters that change TLS, for either client:
 * `pg-connection-string` (ssl, sslmode, sslcert, sslkey, sslrootcert,
 * sslnegotiation, uselibpqcompat) and the Prisma CLI's schema engine (sslmode,
 * sslcert, sslaccept, sslidentity, sslpassword).
 */
export const URL_TLS_PARAMS = [
  'ssl',
  'sslmode',
  'sslcert',
  'sslkey',
  'sslrootcert',
  'sslnegotiation',
  'uselibpqcompat',
  'sslaccept',
  'sslidentity',
  'sslpassword',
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
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    // Without the cause: Node's ERR_INVALID_URL carries the whole input, password included.
    throw new DatabaseTlsError('The database URL is not a valid URL (percent-encode special characters in the password).');
  }
  if (parsed.searchParams.getAll('host').length > 1) {
    // pg connects to the last one; the first is what would be verified here.
    throw new DatabaseTlsError('The database URL must not repeat the host parameter.');
  }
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

/* ── The Prisma CLI (migrations) ──────────────────────────────────────── */

/**
 * The URL the Prisma CLI (`migrate deploy`, `migrate status`, `db:check` …) uses,
 * under the SAME policy as the application (#342). The CLI does not use `pg`; its
 * schema engine reads TLS from the URL, with its own vocabulary, measured against
 * a TLS-only PostgreSQL 19 (Prisma 7.10):
 *   - `sslmode=require` alone encrypts WITHOUT verifying the certificate;
 *   - `sslaccept=accept_invalid_certs` switches verification off;
 *   - the libpq spelling `sslmode=verify-full&sslrootcert=…` is NOT honoured: an
 *     untrusted certificate and a wrong hostname both connect;
 *   - `sslmode=require&sslcert=<CA>&sslaccept=strict` verifies the chain against
 *     the CA and the hostname (P1011 otherwise). `sslcert` is the CA here.
 * So with `verify-full` every TLS parameter of the URL is removed and exactly
 * that verifying form is appended, with the CA path from DATABASE_SSL_CA_FILE
 * (checked like the application's, made absolute: Prisma resolves a relative
 * `sslcert` against the schema directory).
 */
export function prismaCliUrl(env: DatabaseTlsEnv, url: string = env.DATABASE_URL, cwd: string = process.cwd()): string {
  if (env.DATABASE_SSL_MODE !== 'verify-full') return url;
  const configured = env.DATABASE_SSL_CA_FILE;
  const ca = configured === undefined || configured === '' || isAbsolute(configured) ? configured : resolvePath(cwd, configured);
  // The very file the CLI will be given is the one checked.
  readCa(ca);
  verifiedHost(url);
  const stripped = stripTlsParams(url);
  const join = stripped.includes('?') ? '&' : '?';
  // Encoded by hand: URLSearchParams writes a space as `+`, which is not a space in a path.
  return `${stripped}${join}sslmode=require&sslcert=${encodeURIComponent(ca as string)}&sslaccept=strict`;
}

export interface CliTlsEnv {
  readonly APP_ENV?: string | undefined;
  readonly DATABASE_URL?: string | undefined;
  readonly SHADOW_DATABASE_URL?: string | undefined;
  readonly DATABASE_SSL_MODE?: string | undefined;
  readonly DATABASE_SSL_CA_FILE?: string | undefined;
}

/** `CliTlsEnv` for what an operator may run with NODE_ENV alone. */
export type ScriptTlsEnv = CliTlsEnv & { readonly NODE_ENV?: string | undefined };

/**
 * The refusal rules every process outside the Nest application shares: the
 * Prisma CLI and the standalone scripts. With `where` set (the environment that
 * requires verified TLS), anything but verify-full, a missing CA setting or a
 * TLS parameter in a URL throws a secret-free `DatabaseTlsError`. An APP_ENV the
 * application would reject (`Production`, `prod`) is refused, not read as "not
 * production"; unset is allowed (`prisma generate` at install time has none).
 */
function requiredTlsMode(
  env: CliTlsEnv,
  where: string | undefined,
  what: string,
  urls: readonly (readonly [name: string, url: string | undefined])[],
): DatabaseSslMode {
  if (env.APP_ENV !== undefined && !SCRIPT_APP_ENVS.includes(env.APP_ENV)) {
    throw new DatabaseTlsError(`APP_ENV must be one of ${SCRIPT_APP_ENVS.join(', ')}: the TLS policy depends on it.`);
  }
  const mode = env.DATABASE_SSL_MODE ?? 'disable';
  if (!(DATABASE_SSL_MODES as readonly string[]).includes(mode)) {
    throw new DatabaseTlsError(`DATABASE_SSL_MODE must be one of ${DATABASE_SSL_MODES.join(', ')}.`);
  }
  if (where !== undefined) {
    if (mode !== 'verify-full') {
      throw new DatabaseTlsError(`DATABASE_SSL_MODE must be verify-full in ${where}: ${what} must use verified TLS.`);
    }
    if (env.DATABASE_SSL_CA_FILE === undefined || env.DATABASE_SSL_CA_FILE === '') {
      throw new DatabaseTlsError(`DATABASE_SSL_CA_FILE is required in ${where} (the PEM CA bundle that signs the server certificate).`);
    }
    for (const [name, value] of urls) {
      const params = value === undefined ? [] : urlTlsParams(value);
      if (params.length > 0) {
        // Parameter NAMES only: the URL carries the password.
        throw new DatabaseTlsError(
          `${name} must not carry TLS parameters (${params.join(', ')}) in ${where}: set DATABASE_SSL_MODE and DATABASE_SSL_CA_FILE instead.`,
        );
      }
    }
  }
  return mode as DatabaseSslMode;
}

/**
 * The Prisma CLI's datasource URLs (`prisma.config.ts`), or a secret-free
 * `DatabaseTlsError`. Production and staging (the ADR-056 rule, as the
 * application applies it) refuse to migrate unless DATABASE_SSL_MODE is
 * verify-full, a CA file is set and readable, and DATABASE_URL carries no TLS
 * parameter. Elsewhere `disable` (the default) leaves the URLs as they are.
 *
 * NODE_ENV=production alone counts as production (#398): the image sets only
 * that one. A stated APP_ENV decides (CI runs the image with `test`), and a
 * command with no database URL (`prisma generate` in `npm ci`) connects nowhere.
 */
export function prismaCliDatasource(env: ScriptTlsEnv, cwd: string = process.cwd()): { url?: string; shadowDatabaseUrl?: string } {
  const connects = env.DATABASE_URL !== undefined || env.SHADOW_DATABASE_URL !== undefined;
  const where =
    env.APP_ENV === 'production' || env.APP_ENV === 'staging'
      ? env.APP_ENV
      : env.APP_ENV === undefined && env.NODE_ENV === 'production' && connects
        ? 'production (NODE_ENV)'
        : undefined;
  const mode = requiredTlsMode(env, where, 'migrations', [
    ['DATABASE_URL', env.DATABASE_URL],
    ['SHADOW_DATABASE_URL', env.SHADOW_DATABASE_URL],
  ]);
  const tls: DatabaseTlsEnv = {
    DATABASE_URL: env.DATABASE_URL ?? '',
    DATABASE_SSL_MODE: mode,
    DATABASE_SSL_CA_FILE: env.DATABASE_SSL_CA_FILE,
  };
  return {
    ...(env.DATABASE_URL === undefined ? {} : { url: withUtcSession(prismaCliUrl(tls, env.DATABASE_URL, cwd)) }),
    ...(env.SHADOW_DATABASE_URL === undefined
      ? {}
      : { shadowDatabaseUrl: withUtcSession(prismaCliUrl(tls, env.SHADOW_DATABASE_URL, cwd)) }),
  };
}

/* ── Standalone scripts (seeds, dry-run reports) ──────────────────────── */

/** The APP_ENV values the application accepts (`APP_ENVS`, which this file cannot import: env.schema imports it). */
export const SCRIPT_APP_ENVS: readonly string[] = ['development', 'test', 'staging', 'production'];

/**
 * The `pg` connection of a script that runs outside the Nest application and may
 * be pointed at production or staging (#395): `prisma/seed-production.ts`,
 * `prisma/seed.ts` and the `prisma/backfill/` dry runs. The Prisma CLI's refusal
 * rules, then the application's own `databaseConnectionTls`. Call it before
 * connecting; spread the result into the `Client`, `Pool` or `PrismaPg` options.
 *
 * NODE_ENV=production counts as production too: the dry runs recognise
 * production by it, and an operator who sets only that one must not get an
 * unverified connection. `name` is the variable `url` came from, for the message.
 */
export function databaseScriptConnection(
  env: ScriptTlsEnv,
  url: string,
  name = 'DATABASE_URL',
): DatabaseConnectionTls {
  const where =
    env.APP_ENV === 'production' || env.APP_ENV === 'staging'
      ? env.APP_ENV
      : env.NODE_ENV === 'production'
        ? 'production (NODE_ENV)'
        : undefined;
  const mode = requiredTlsMode(env, where, 'this script', [[name, url]]);
  return databaseConnectionTls({ DATABASE_URL: url, DATABASE_SSL_MODE: mode, DATABASE_SSL_CA_FILE: env.DATABASE_SSL_CA_FILE });
}

/* ── The Prisma CLI session time zone (G-9) ───────────────────────────── */

export class DatabaseSessionError extends Error {
  override readonly name = 'DatabaseSessionError';
}

/** The startup option every Prisma CLI connection carries. */
export const CLI_UTC_SESSION_OPTION = '-c TimeZone=UTC';

const UTC_NAMES = new Set(['UTC', 'ETC/UTC']);

/**
 * `url` with the libpq startup option `-c TimeZone=UTC` (G-9).
 *
 * Migrations run SQL whose result depends on the SESSION time zone: the first
 * audit migration (20260826124528) bounds a year of `audit_events` partitions
 * with `date_trunc('month', now())::date`, and `create_audit_events_partition`
 * keeps later partitions contiguous with their neighbours. On a database or
 * server that is not UTC those bounds land on local midnight (12 partitions at
 * Europe/Bucharest midnight in the 2026-12-16 audit). The application and the
 * seeds already pin UTC on their own connections; this pins it for the CLI.
 * Prisma 7.10's schema engine honours the `options` URL parameter (measured:
 * 12/12 partitions on UTC month starts with it on a Europe/Bucharest server,
 * 0/12 without). The database-level `ALTER DATABASE … SET timezone = 'UTC'`
 * stays required (preflight) for every other client.
 *
 * An existing `options` parameter is kept and extended. One that already sets
 * a TimeZone other than UTC is refused: silently overriding it would hide a
 * misconfiguration, and honouring it would build partitions on the wrong
 * boundaries. Encoded by hand: URLSearchParams writes a space as `+`.
 */
export function withUtcSession(url: string): string {
  const at = url.indexOf('?');
  const base = at === -1 ? url : url.slice(0, at);
  const params = at === -1 ? [] : url.slice(at + 1).split('&').filter((part) => part !== '');
  const index = params.findIndex((part) => part.split('=')[0]?.toLowerCase() === 'options');
  if (index === -1) {
    params.push(`options=${encodeURIComponent(CLI_UTC_SESSION_OPTION)}`);
  } else {
    const raw = params[index] as string;
    const value = decodeURIComponent(raw.slice(raw.indexOf('=') + 1).replace(/\+/g, ' '));
    const zone = /(?:^|\s)(?:-c\s*|--)timezone=(\S+)/i.exec(value)?.[1]?.replace(/^['"]|['"]$/g, '');
    if (zone === undefined) {
      params[index] = `options=${encodeURIComponent(`${value} ${CLI_UTC_SESSION_OPTION}`.trim())}`;
    } else if (!UTC_NAMES.has(zone.toUpperCase())) {
      throw new DatabaseSessionError(
        'The database URL sets a non-UTC TimeZone in its options parameter: Prisma CLI sessions must run in UTC (G-9).',
      );
    }
  }
  return `${base}?${params.join('&')}`;
}
