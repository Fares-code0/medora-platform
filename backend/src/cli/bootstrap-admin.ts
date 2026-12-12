import 'reflect-metadata';
// #301: a crash is reported through the ADR-061 redaction, then exit 1.
import '../common/logging/install-process-crash';

import { AppModule } from '../app.module';
import { loadDotenvFile, loadEnv } from '../config/env';
import { AdminBootstrapService } from '../modules/auth/services/admin-bootstrap.service';

import { type BootstrapApplication, runBootstrapCommand } from './bootstrap-admin.command';
import { createCliContext, finishCli } from './cli-failure';

/**
 * `npm run admin:bootstrap -- --email <address> --confirm` — the first
 * administrator of a deployment (RM M38.4). What it does and refuses is
 * `admin-bootstrap.service.ts`; where it sits in a deployment is
 * `backend/docs/PRODUCTION_SETUP.md`.
 *
 * An operator command, not a route: it needs a shell on the server and the
 * deployment's environment, which is the authority ADR-035 leaves for the
 * one administrator no administrator can invite.
 *
 * Runs from the **build** (`node dist/cli/bootstrap-admin.js`), as the API
 * does. Nest's injector reads the decorator metadata `tsc` emits; `tsx`
 * (esbuild) emits none, so the source cannot be run with it.
 */
async function open(): Promise<BootstrapApplication> {
  // The command boots the application only to reach its services; it must
  // not start this instance's scheduled sweeps on the way.
  process.env['JOBS_ENABLED'] = 'false';
  // ADR-057: this process kind in pg_stat_activity (before the env is read).
  process.env['DATABASE_APPLICATION_NAME'] = 'medora-bootstrap-admin';
  loadDotenvFile();
  loadEnv();

  // #301: a DI failure is rethrown to `finishCli`, reported redacted.
  const app = await createCliContext(AppModule);

  return { service: app.get(AdminBootstrapService), close: () => app.close() };
}

// An invalid environment names each variable; anything else is reported by
// class, code and masked message (#55) — never a Prisma error's text.
void finishCli(
  runBootstrapCommand(process.argv.slice(2), open, {
    log: (line) => {
      console.log(line);
    },
    error: (line) => {
      console.error(line);
    },
  }),
);
