// The handler is installed exactly as `main.ts` and the CLI commands do it:
// a side-effect import, first.
import '../../../src/common/logging/install-process-crash';

import pino from 'pino';

import { buildLoggerOptions } from '../../../src/common/logging/logger.config';
import {
  crashAndExit,
  installProcessCrashHandlers,
  useCrashLogger,
} from '../../../src/common/logging/process-crash';

/**
 * Child-process fixture for `process-crash.e2e-spec.ts` (#301). Synthetic
 * data only: the handle `PT-7K2M9Q45` and the name `Synthetic Testname` are
 * invented. Each mode ends the process the way a real crash would; the spec
 * reads stdout, stderr and the exit code.
 */
export const HANDLE = 'PT-7K2M9Q45';
export const PRISMA_TEXT = 'Synthetic Testname';

class PrismaClientKnownRequestError extends Error {
  readonly code = 'P2002';
  readonly meta = {
    modelName: 'Patient',
    driverAdapterError: { cause: { detail: `Key (public_id)=(${HANDLE}) already exists.` } },
  };

  constructor() {
    super(`Unique constraint failed: Failing row contains (${PRISMA_TEXT}, ${HANDLE})`);
    this.name = 'PrismaClientKnownRequestError';
  }
}

function plainError(): Error {
  return Object.assign(new Error(`chart lookup failed for ${HANDLE}`), {
    code: 'E_SYNTHETIC',
    patient: { publicId: HANDLE },
  });
}

const mode = process.argv[2];

// A second install must be a no-op: one listener, one report.
installProcessCrashHandlers();

switch (mode) {
  case 'rejection-plain':
    void Promise.reject(plainError());
    break;
  case 'rejection-prisma':
    void Promise.reject(new PrismaClientKnownRequestError());
    break;
  case 'rejection-non-error':
    // Node wraps a non-Error reason; its message is `util.inspect(reason)`.
    // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
    void Promise.reject({ meta: { detail: HANDLE }, name: PRISMA_TEXT });
    break;
  case 'exception-plain':
    setTimeout(() => {
      throw plainError();
    }, 0);
    break;
  case 'exception-prisma':
    setTimeout(() => {
      throw new PrismaClientKnownRequestError();
    }, 0);
    break;
  case 'boot-prisma': {
    // The wiring at the bottom of `main.ts`.
    const bootstrap = async (): Promise<void> => {
      await Promise.resolve();
      throw new PrismaClientKnownRequestError();
    };
    bootstrap().catch((error: unknown) => {
      crashAndExit(error, 'bootstrap');
    });
    break;
  }
  case 'pino-prisma': {
    // After `listen`, `main.ts` hands the crash reporter the app's pino root.
    const options = buildLoggerOptions({ appEnv: 'test', logLevel: 'info' })
      .pinoHttp as pino.LoggerOptions;
    useCrashLogger(pino(options));
    void Promise.reject(new PrismaClientKnownRequestError());
    break;
  }
  case 'listeners':
    process.stdout.write(`${String(process.listenerCount('uncaughtException'))}\n`);
    break;
  default:
    throw new Error(`unknown mode ${String(mode)}`);
}
