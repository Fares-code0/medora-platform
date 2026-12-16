import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

/**
 * A backend dependency's command-line tool, run by this Node binary with an
 * explicit argv and no shell, on every platform.
 *
 * Why not `npx <tool>` or `node_modules/.bin/<tool>`: on Windows those are
 * `npx.cmd` and a POSIX shell shim (with `<tool>.cmd` beside it). Neither
 * starts without a shell: `spawnSync`/`execFileSync` fail to launch them
 * (`status: null`, no output), and running them through `shell: true` with an
 * argument array is deprecated (DEP0190) because the arguments are then
 * concatenated into a command line unescaped. Running the package's own `bin`
 * script through `process.execPath` needs neither.
 */
const BACKEND = resolve(__dirname, '..', '..');

/** The `bin` entry of `node_modules/<pkg>/package.json`, as an absolute path. */
export function cliScript(pkg: string, bin: string = pkg): string {
  const dir = join(BACKEND, 'node_modules', pkg);
  const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as {
    bin?: string | Record<string, string>;
  };
  const entry = typeof manifest.bin === 'string' ? manifest.bin : manifest.bin?.[bin];
  if (entry === undefined) throw new Error(`${pkg} declares no "${bin}" command`);
  return join(dir, entry);
}

/** `[command, args]` for `spawnSync`/`execFile`: `node <pkg's bin script> ...args`. */
export function nodeCli(pkg: string, args: readonly string[]): [string, string[]] {
  return [process.execPath, [cliScript(pkg), ...args]];
}
