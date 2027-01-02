import 'reflect-metadata';
// #301: a crash is reported through the ADR-061 redaction, then exit 1.
import '../common/logging/install-process-crash';

import { AppModule } from '../app.module';
import { loadDotenvFile, loadEnv } from '../config/env';
import { InsuranceEncryptionService } from '../modules/patients/services/insurance-encryption.service';

import { createCliContext, finishCli } from './cli-failure';
import { type EncryptInsuranceApplication, runEncryptInsuranceCommand } from './encrypt-insurance.command';
import { installInterruptHandlers } from './reencrypt-signals';

/**
 * `npm run insurance:encrypt`: encrypts the insurance numbers stored in plain
 * text (#410). What it does is `insurance-encryption.service.ts`; when to run
 * it is `backend/docs/PRODUCTION_SETUP.md` §2.2. Runs from the build, like the
 * other commands, and starts no scheduled job.
 */
async function open(): Promise<EncryptInsuranceApplication> {
  process.env['JOBS_ENABLED'] = 'false';
  // ADR-057: this process kind in pg_stat_activity (before the env is read).
  process.env['DATABASE_APPLICATION_NAME'] = 'medora-encrypt-insurance';
  loadDotenvFile();
  loadEnv();
  const app = await createCliContext(AppModule);
  return { service: app.get(InsuranceEncryptionService, { strict: false }), close: () => app.close() };
}

const interrupt = new AbortController();
installInterruptHandlers(
  process,
  interrupt,
  (line) => {
    console.error(line);
  },
  (code) => {
    process.exit(code);
  },
);

void finishCli(
  runEncryptInsuranceCommand(
    process.argv.slice(2),
    open,
    {
      log: (line) => {
        console.log(line);
      },
      error: (line) => {
        console.error(line);
      },
    },
    interrupt.signal,
  ),
);
