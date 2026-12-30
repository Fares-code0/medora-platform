/**
 * The PostgreSQL client tools of the test server's own image.
 *
 * pg_dump refuses a server newer than itself, and pg_restore 17+ sets a
 * parameter that a server before 17 does not know, so the tools installed on a
 * machine often cannot copy the server the tests use. The image that server
 * runs from always holds tools of the same major version.
 */
import { execFile } from 'node:child_process';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';

const execute = promisify(execFile);
/** Bounded: a container engine that hangs must not use up the test's own time. */
const run = (file: string, args: readonly string[], env?: NodeJS.ProcessEnv) =>
  execute(file, args, { timeout: 60_000, ...(env === undefined ? {} : { env }) });
const TOOLS = ['psql', 'pg_dump', 'pg_restore', 'pg_dumpall', 'vacuumdb'];
const BACKEND = resolve(__dirname, '../..');

/** The major version `pg_dump` reports, or NaN when it cannot be run. */
export async function clientMajor(pgDump = 'pg_dump'): Promise<number> {
  try {
    return Number(/(\d+)(\.\d+)?/.exec((await run(pgDump, ['--version'])).stdout)?.[1]);
  } catch {
    return Number.NaN;
  }
}

/** Whether tools of `client` can dump a `server` database and restore it into the same server. */
export const canCopy = (client: number, server: number): boolean =>
  client >= server && (server >= 17 || client < 17);

/**
 * Writes a directory of tools (for `PGBIN`) that run in the image of the local
 * container publishing `port`. Undefined when no such container has major
 * `server`, or when its tools cannot connect with `connection` (the PG*
 * variables): some engines do not share the host's network or files.
 */
export async function serverClientTools(
  dir: string,
  port: string,
  server: number,
  connection: Readonly<Record<string, string>>,
): Promise<string | undefined> {
  if (process.platform !== 'linux') return undefined;
  let images: string[];
  try {
    const { stdout } = await run('docker', ['ps', '--no-trunc', '--filter', `publish=${port}`, '--format', '{{.ID}}']);
    const ids = stdout.split('\n').filter(Boolean);
    if (ids.length === 0) return undefined;
    images = (await run('docker', ['inspect', '--format', '{{.Image}}', ...ids])).stdout.split('\n').filter(Boolean);
  } catch {
    return undefined;
  }

  for (const image of new Set(images)) {
    const bin = join(dir, `pgbin-${image.replace(/\W/g, '').slice(0, 24)}`);
    mkdirSync(bin, { recursive: true });
    for (const tool of TOOLS) {
      const file = join(bin, tool);
      writeFileSync(
        file,
        [
          '#!/bin/sh',
          'exec docker run --rm --network host --user "$(id -u):$(id -g)" --entrypoint ' + tool + ' \\',
          '  -e PGPASSWORD -e PGSSLMODE -e PGSSLROOTCERT -e PGTZ -e PGOPTIONS \\',
          `  -v '${dir}:${dir}' -v '${BACKEND}:${BACKEND}:ro' -w "$PWD" '${image}' "$@"`,
          '',
        ].join('\n'),
      );
      chmodSync(file, 0o755);
    }
    if ((await clientMajor(join(bin, 'pg_dump'))) !== server) continue;
    const { PGHOST = '', PGPORT = '', PGUSER = '', PGDATABASE = '', ...settings } = connection;
    const target = ['-X', '-h', PGHOST, '-p', PGPORT, '-U', PGUSER, '-d', PGDATABASE, '-c', 'SELECT 1'];
    try {
      await run(join(bin, 'psql'), target, { PATH: process.env['PATH'], HOME: dir, ...settings });
      return bin;
    } catch {
      continue;
    }
  }
  return undefined;
}
