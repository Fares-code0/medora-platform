// Installed exactly as the CLI commands do it: a side-effect import, first.
import 'reflect-metadata';
import '../../../src/common/logging/install-process-crash';

import { Module } from '@nestjs/common';

import { createCliContext, finishCli } from '../../../src/cli/cli-failure';
import { EnvValidationError } from '../../../src/config/env';

/**
 * Child-process fixture for `cli-failure.e2e-spec.ts` (#55, #301): the
 * ending every operator command shares (`createCliContext` + `finishCli`).
 * Synthetic data only — the handle, name and address are invented.
 */
export const HANDLE = 'PT-7K2M9Q45';
export const PRISMA_TEXT = 'Synthetic Testname';
export const EMAIL = 'synthetic.person@example.test';

class PrismaClientKnownRequestError extends Error {
  readonly code = 'P2002';
  readonly meta = {
    modelName: 'Patient',
    driverAdapterError: { cause: { detail: `Key (public_id)=(${HANDLE}) already exists.` } },
  };

  constructor() {
    super(`Unique constraint failed: Failing row contains (${PRISMA_TEXT}, ${HANDLE}, ${EMAIL})`);
    this.name = 'PrismaClientKnownRequestError';
  }
}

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
