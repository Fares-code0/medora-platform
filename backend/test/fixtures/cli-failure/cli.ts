// Installed exactly as the CLI commands do it: a side-effect import, first.
import 'reflect-metadata';
import '../../../src/common/logging/install-process-crash';

import { Module } from '@nestjs/common';

import { createCliContext, finishCli } from '../../../src/cli/cli-failure';
import { EnvValidationError } from '../../../src/config/env';

import { EMAIL, HANDLE, PrismaClientKnownRequestError } from './synthetic-error';

/**
 * Child-process fixture for `cli-failure.e2e-spec.ts` (#55, #301): the
 * ending every operator command shares (`createCliContext` + `finishCli`).
 * Synthetic data only — the handle, name and address are invented.
 */

/** A module whose only provider fails while the container is built. */
@Module({
  providers: [
    {
      provide: 'SYNTHETIC_FAILING_PROVIDER',
      useFactory: () => {
        throw new PrismaClientKnownRequestError();
      },
    },
  ],
})
class FailingModule {}

const mode = process.argv[2];

const command = async (): Promise<number> => {
  switch (mode) {
    case 'di-failure': {
      const app = await createCliContext(FailingModule);
      await app.close();
      return 0;
    }
    case 'command-prisma':
      throw new PrismaClientKnownRequestError();
    case 'command-plain':
      throw new Error(`lookup failed for ${HANDLE} (${EMAIL})`);
    case 'env-invalid':
      throw new EnvValidationError([{ variable: 'SYNTHETIC_VAR', message: 'is required' }]);
    case 'exit-code':
      return 4;
    default:
      throw new Error(`unknown mode`);
  }
};

void finishCli(command());
