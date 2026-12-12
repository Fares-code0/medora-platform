import { writeSync } from 'node:fs';

import { describeError } from './error-description';
import { maskLoggedText } from './redaction';

/**
 * Process-level crash reporting through the ADR-061 redaction (#301, #55 Q14).
 *
 * ## The gap
 *
 * With no `uncaughtException` listener, Node prints a crash itself:
 * `util.inspect(error)` on stderr, outside pino. That is the raw message,
 * the stack whose first line repeats it, and every enumerable property —
 * for a Prisma error, `meta`, which quotes the value Postgres refused. An
 * unhandled rejection takes the same path (Node's default `throw` mode turns
 * it into an uncaught exception), and so did a boot failure, because
 * `main.ts` ended in `void bootstrap()`. None of the masking in
 * `redaction.ts` or the allow-list in `error-description.ts` applied.
 *
 * ## What this changes, and what it does not
 *
 * The report becomes one line built by `describeError` — class, driver
 * code, masked message (withheld for Prisma), masked stack (frames only for
 * Prisma) — written through the app's pino logger once it exists, and
 * otherwise straight to stderr, synchronously. Then the process exits with
 * the code Node would have used: **1**. Nothing is swallowed and nothing is
 * kept alive.
 *
 * Only `uncaughtException` is listened to. Registering an
 * `unhandledRejection` listener would switch off Node's `throw` mode — the
 * rejection would be "handled" and the process would stay up — so it is
 * left to Node, which raises the rejection as an uncaught exception with
 * `origin === 'unhandledRejection'`, and it arrives here. Under a
 * non-default `--unhandled-rejections` mode (`warn`, `none`) Node does not
 * raise it, and does what it does today.
 *
 * The termination policy itself is a Security decision (review Q14); this
 * keeps today's semantics and changes only what is printed.
 */

/** Where a crash came from: Node's own `origin`, or the boot path. */
export type CrashOrigin = 'uncaughtException' | 'unhandledRejection' | 'bootstrap';

/** The part of a pino logger the report uses. */
export interface CrashLogger {
  fatal(object: object, message: string): void;
}

/** What the fallback line carries about the error. */
export type CrashErrorDescription = ReturnType<typeof describeError>;

/** Exit code Node uses for an uncaught exception, and therefore here. */
export const CRASH_EXIT_CODE = 1;

/** pino's numeric level for `fatal`, so the fallback line sorts with pino's. */
const FATAL_LEVEL = 60;

/**
 * Node's wrapper for a rejection whose reason is not an `Error`. Its message
 * is `util.inspect(reason)` — a rejected plain object, `meta` and all — and
 * its stack is Node's internal frames, so neither is worth the risk.
 */
const UNHANDLED_REJECTION_WRAPPER = 'ERR_UNHANDLED_REJECTION';

export function crashMessage(origin: CrashOrigin): string {
  return origin === 'bootstrap'
    ? 'Process crashed: the application failed to boot'
    : `Process crashed: ${origin}`;
}

/**
 * The error as the crash line carries it: `describeError`, except that
 * Node's non-Error rejection wrapper keeps only its class and code.
 */
export function describeCrashError(error: unknown): CrashErrorDescription {
  if (
    error instanceof Error &&
    (error as { code?: unknown }).code === UNHANDLED_REJECTION_WRAPPER
  ) {
    return { type: error.name, errorCode: UNHANDLED_REJECTION_WRAPPER };
  }
  return describeError(error);
}

/**
 * The fallback crash line: pino-shaped JSON (`level` 60, `time`, `pid`,
 * `msg`, `err`), so a log shipper that parses the app's lines parses this
 * one, and a human reading stderr still sees what crashed and where.
 */
export function formatCrashLine(
  error: unknown,
  origin: CrashOrigin,
  now: number = Date.now(),
): string {
  return `${JSON.stringify({
    level: FATAL_LEVEL,
    time: now,
    pid: process.pid,
    origin,
    err: describeCrashError(error),
    msg: crashMessage(origin),
  })}\n`;
}

export interface CrashReporterOptions {
  /** Writes the fallback line. Default: synchronous write to stderr. */
  readonly write?: (line: string) => void;
  /** Ends the process. Default: `process.exit`. */
  readonly exit?: (code: number) => void;
}

const writeToStderr = (line: string): void => {
  writeSync(2, line);
};

let crashLogger: CrashLogger | undefined;
let crashing = false;

/**
 * Routes later crash reports through the app's pino logger, whose
 * `logMethod` hook and serialisers mask them a second time. `undefined`
 * returns to the stderr writer.
 */
export function useCrashLogger(logger: CrashLogger | undefined): void {
  crashLogger = logger;
}

/**
 * Writes one redacted crash report. Never throws: if the pino logger fails,
 * the stderr line is written instead, and if that fails too there is
 * nothing left to write with.
 */
export function reportCrash(
  error: unknown,
  origin: CrashOrigin,
  options: CrashReporterOptions = {},
): void {
  const write = options.write ?? writeToStderr;
  try {
    if (crashLogger !== undefined) {
      crashLogger.fatal({ err: describeCrashError(error), origin }, crashMessage(origin));
      return;
    }
  } catch {
    // Fall through to the stderr writer.
  }
  try {
    write(formatCrashLine(error, origin));
  } catch {
    try {
      // The description itself failed: say that a crash happened, at least.
      write(
        `${JSON.stringify({ level: FATAL_LEVEL, origin, msg: maskLoggedText(crashMessage(origin)) })}\n`,
      );
    } catch {
      // Nothing left to write with; the exit code still reports the crash.
    }
  }
}

/**
 * Reports, then exits with `CRASH_EXIT_CODE`. A second crash while the
 * first is being reported exits at once rather than reporting again.
 */
export function crashAndExit(
  error: unknown,
  origin: CrashOrigin,
  options: CrashReporterOptions = {},
): void {
  const exit = options.exit ?? ((code: number) => process.exit(code));
  if (crashing) {
    exit(CRASH_EXIT_CODE);
    return;
  }
  crashing = true;
  try {
    reportCrash(error, origin, options);
  } finally {
    exit(CRASH_EXIT_CODE);
  }
}

/** Marks the process, not this module, so a second copy cannot install twice. */
const INSTALLED = Symbol.for('medora.processCrashHandlers');

/**
 * Installs the `uncaughtException` listener, once per process. Returns
 * whether this call installed it.
 */
export function installProcessCrashHandlers(
  target: NodeJS.Process = process,
  options: CrashReporterOptions = {},
): boolean {
  const marked = target as NodeJS.Process & { [INSTALLED]?: true };
  if (marked[INSTALLED] === true) return false;
  marked[INSTALLED] = true;

  target.on('uncaughtException', (error: unknown, origin: NodeJS.UncaughtExceptionOrigin) => {
    crashAndExit(
      error,
      origin === 'unhandledRejection' ? 'unhandledRejection' : 'uncaughtException',
      options,
    );
  });
  return true;
}

/** The subset of Nest's `LoggerService` that `NestFactory` calls. */
export interface BootLogger {
  log(message: unknown, ...rest: unknown[]): void;
  error(message: unknown, ...rest: unknown[]): void;
  warn(message: unknown, ...rest: unknown[]): void;
  debug(message: unknown, ...rest: unknown[]): void;
  verbose(message: unknown, ...rest: unknown[]): void;
  fatal(message: unknown, ...rest: unknown[]): void;
}

const NEST_EXCEPTION_HANDLER = 'ExceptionHandler';

/**
 * The logger Nest writes to until pino replaces it (`main.ts`).
 *
 * With `bufferLogs`, Nest holds its boot lines and hands them to pino at
 * `useLogger`. If the container fails before that, they are flushed to this
 * logger instead — Nest's own `ConsoleLogger` printed them raw, and its
 * `ExceptionHandler` line is `exception.message` plus `exception.stack`: a
 * Prisma error's full text. That line is reduced to a pointer, because
 * `main.ts` sets `abortOnError: false`, so the error itself is rethrown and
 * reported once, redacted, by `crashAndExit`. Nest's other boot lines
 * (`Starting Nest application…`, a module's dependencies initialised) say
 * which module was loading; they are kept, masked, and their extra
 * arguments other than the context are dropped. Debug and verbose are
 * dropped: no level is configured yet.
 */
export function createBootLogger(write: (line: string) => void = writeToStderr): BootLogger {
  const line = (level: number, message: unknown, rest: readonly unknown[]): void => {
    const last = rest.at(-1);
    const context = typeof last === 'string' ? maskLoggedText(last) : undefined;
    const msg =
      level >= 50 && context === NEST_EXCEPTION_HANDLER
        ? 'Nest failed to create the application; the crash report follows'
        : typeof message === 'string'
          ? maskLoggedText(message)
          : `[${typeof message} log message withheld]`;
    try {
      write(`${JSON.stringify({ level, time: Date.now(), pid: process.pid, context, msg })}\n`);
    } catch {
      // A boot log line is not worth failing the boot report over.
    }
  };
  return {
    log: (message, ...rest) => line(30, message, rest),
    warn: (message, ...rest) => line(40, message, rest),
    error: (message, ...rest) => line(50, message, rest),
    fatal: (message, ...rest) => line(60, message, rest),
    debug: () => undefined,
    verbose: () => undefined,
  };
}
