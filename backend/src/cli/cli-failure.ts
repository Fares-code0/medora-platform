import type { INestApplicationContext } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';

import { describeError } from '../common/logging/error-description';
import { type BootLogger, createBootLogger } from '../common/logging/process-crash';
import { EnvValidationError } from '../config/env';

/**
 * How an operator command reports a failure it did not handle (#55, #301,
 * ADR-061).
 *
 * The commands used to end in `console.error(error.message)`. For an error
 * this code wrote that is the useful line; for a Prisma error it is the
 * driver's text, which can quote the value Postgres refused — a row, an
 * address. The line is now built from `describeError`, as the crash report
 * is: the class, the driver code, and the message masked (emails, patient
 * handles) or, for Prisma, withheld. An invalid environment still prints
 * its list of variables, masked the same way. The exit code is unchanged.
 */
export function describeCliFailure(error: unknown): string {
  const described = describeError(error);
  if ('thrown' in described) {
    return `Failed: a non-Error value was thrown (${described.thrown}).`;
  }
  if (error instanceof EnvValidationError && described.message !== undefined) {
    return described.message;
  }
  const code = described.errorCode === undefined ? '' : ` [${described.errorCode}]`;
  return `${described.type}${code}: ${
    described.message ??
    'message withheld (a database error can quote row values; the code identifies it)'
  }`;
}

/** Where `finishCli` writes and how it ends the process. */
export interface CliExit {
  readonly error: (line: string) => void;
  readonly exit: (code: number) => void;
}

const processExit: CliExit = {
  error: (line) => {
    console.error(line);
  },
  exit: (code) => {
    process.exit(code);
  },
};

/**
 * Ends a command: its own exit code on success, 1 and one described line on
 * a failure it did not handle — the code the commands have always used.
 */
export function finishCli(run: Promise<number>, io: CliExit = processExit): Promise<void> {
  return run.then(
    (code) => {
      io.exit(code);
    },
    (error: unknown) => {
      io.error(describeCliFailure(error));
      io.exit(1);
    },
  );
}

/**
 * The logger a command's Nest container writes to: the boot logger
 * `main.ts` uses (masked lines, Nest's `ExceptionHandler` line reduced to a
 * pointer), at the levels the commands asked Nest for before — error, warn
 * and fatal; Nest's per-module `log` lines are dropped.
 *
 * A warning written fields-first (`warn({ … }, 'text')`, as the audit
 * retention service writes "deletion is PAUSED") keeps its text; the fields
 * are withheld, as the boot logger withholds any object.
 */
export function cliBootLogger(write?: (line: string) => void): BootLogger {
  const boot = createBootLogger(write);
  return {
    ...boot,
    log: () => undefined,
    warn: (message, ...rest) => {
      // `rest` is the text, then the context Nest's `Logger` appends.
      const text = typeof message === 'object' && rest.length > 1 ? rest[0] : undefined;
      boot.warn(typeof text === 'string' ? text : message, ...rest);
    },
  };
}

/**
 * `NestFactory.createApplicationContext` as the commands use it. With
 * `abortOnError: false` a DI failure is rethrown to the caller — and so
 * reaches `finishCli` — instead of Nest printing `exception.message` and
 * `exception.stack` raw and calling `process.exit(1)` itself.
 */
export function createCliContext(module: object): Promise<INestApplicationContext> {
  return NestFactory.createApplicationContext(module, {
    logger: cliBootLogger(),
    abortOnError: false,
  });
}
