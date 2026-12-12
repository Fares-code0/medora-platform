import { EventEmitter } from 'node:events';

import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  CRASH_EXIT_CODE,
  createBootLogger,
  crashMessage,
  describeCrashError,
  formatCrashLine,
  installProcessCrashHandlers,
  reportCrash,
  useCrashLogger,
} from './process-crash';

/** #301: the crash formatter, sink choice and boot logger. Synthetic data only. */
const HANDLE = 'PT-7K2M9Q45';

function prismaError(): Error {
  return Object.assign(new Error(`Failing row contains (Synthetic Testname, ${HANDLE})`), {
    name: 'PrismaClientKnownRequestError',
    code: 'P2002',
    meta: { driverAdapterError: { cause: { detail: `Key (public_id)=(${HANDLE})` } } },
  });
}

afterEach(() => {
  useCrashLogger(undefined);
});

describe('formatCrashLine', () => {
  it('is one pino-shaped fatal JSON line with the described error', () => {
    const line = formatCrashLine(new Error(`no chart ${HANDLE}`), 'uncaughtException', 1234);

    expect(line.endsWith('\n')).toBe(true);
    expect(line.trimEnd()).not.toContain('\n');
    const parsed = JSON.parse(line) as Record<string, unknown> & { err: Record<string, unknown> };
    expect(parsed).toMatchObject({
      level: 60,
      time: 1234,
      pid: process.pid,
      origin: 'uncaughtException',
      msg: 'Process crashed: uncaughtException',
      err: { type: 'Error', message: 'no chart PT-****45' },
    });
    expect(parsed.err['stack']).toContain('Error: no chart PT-****45\n    at ');
    expect(line).not.toContain(HANDLE);
  });

  it('withholds a Prisma error’s message, meta and the first line of its stack', () => {
    const line = formatCrashLine(prismaError(), 'unhandledRejection');

    expect(JSON.parse(line)).toMatchObject({
      err: { type: 'PrismaClientKnownRequestError', errorCode: 'P2002' },
    });
    expect(line).not.toContain(HANDLE);
    expect(line).not.toContain('Synthetic');
    expect(line).not.toContain('meta');
  });

  it('names the type of a non-Error throw and nothing else', () => {
    expect(JSON.parse(formatCrashLine(`thrown ${HANDLE}`, 'uncaughtException'))).toMatchObject({
      err: { thrown: 'string' },
    });
  });
});

describe('describeCrashError', () => {
  it('reduces Node’s non-Error rejection wrapper to its class and code', () => {
    const wrapper = Object.assign(
      new Error(`The promise rejected with the reason "{ meta: { detail: '${HANDLE}' } }".`),
      { name: 'UnhandledPromiseRejection', code: 'ERR_UNHANDLED_REJECTION' },
    );

    expect(describeCrashError(wrapper)).toEqual({
      type: 'UnhandledPromiseRejection',
      errorCode: 'ERR_UNHANDLED_REJECTION',
    });
  });
});

describe('crashMessage', () => {
  it('says what crashed without any error text', () => {
    expect(crashMessage('bootstrap')).toBe('Process crashed: the application failed to boot');
    expect(crashMessage('unhandledRejection')).toBe('Process crashed: unhandledRejection');
  });
});

describe('reportCrash', () => {
  it('writes the fallback line when no logger is registered', () => {
    const write = vi.fn<(line: string) => void>();

    reportCrash(prismaError(), 'uncaughtException', { write });

    expect(write).toHaveBeenCalledTimes(1);
    expect(String(write.mock.calls[0]?.[0])).toContain('"errorCode":"P2002"');
  });

  it('goes through the registered logger with an already-described error', () => {
    const fatal = vi.fn<(object: object, message: string) => void>();
    const write = vi.fn<(line: string) => void>();
    useCrashLogger({ fatal });

    reportCrash(prismaError(), 'unhandledRejection', { write });

    expect(write).not.toHaveBeenCalled();
    expect(fatal).toHaveBeenCalledWith(
      {
        err: expect.objectContaining({
          type: 'PrismaClientKnownRequestError',
          errorCode: 'P2002',
        }) as unknown,
        origin: 'unhandledRejection',
      },
      'Process crashed: unhandledRejection',
    );
    expect(JSON.stringify(fatal.mock.calls)).not.toContain(HANDLE);
  });

  it('falls back to stderr if the logger throws', () => {
    const write = vi.fn<(line: string) => void>();
    useCrashLogger({
      fatal: () => {
        throw new Error('stream closed');
      },
    });

    reportCrash(new Error('boom'), 'uncaughtException', { write });

    expect(write).toHaveBeenCalledTimes(1);
  });

  it('never throws, even when every write fails', () => {
    const write = vi.fn<(line: string) => void>(() => {
      throw new Error('EPIPE');
    });

    expect(() => reportCrash(new Error('boom'), 'uncaughtException', { write })).not.toThrow();
    expect(write).toHaveBeenCalledTimes(2);
  });
});

describe('installProcessCrashHandlers', () => {
  it('installs one uncaughtException listener, once, and no unhandledRejection listener', () => {
    const target = new EventEmitter() as unknown as NodeJS.Process;

    expect(
      installProcessCrashHandlers(target, { write: () => undefined, exit: () => undefined }),
    ).toBe(true);
    expect(installProcessCrashHandlers(target)).toBe(false);

    expect(target.listenerCount('uncaughtException')).toBe(1);
    // A listener here would switch off Node's `throw` mode and keep the
    // process alive after an unhandled rejection.
    expect(target.listenerCount('unhandledRejection')).toBe(0);
  });

  it('reports with Node’s origin and exits 1; a second crash exits without reporting again', async () => {
    vi.resetModules();
    const fresh = await import('./process-crash');
    const emitter = new EventEmitter();
    const write = vi.fn<(line: string) => void>();
    const exit = vi.fn<(code: number) => void>();
    fresh.installProcessCrashHandlers(emitter as unknown as NodeJS.Process, { write, exit });

    emitter.emit('uncaughtException', new Error(`x ${HANDLE}`), 'unhandledRejection');
    emitter.emit('uncaughtException', new Error('second'), 'uncaughtException');

    expect(exit.mock.calls).toEqual([[CRASH_EXIT_CODE], [CRASH_EXIT_CODE]]);
    expect(write).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(write.mock.calls[0]?.[0]))).toMatchObject({
      origin: 'unhandledRejection',
    });
  });

  it('exits 1 even when reporting fails', async () => {
    vi.resetModules();
    const fresh = await import('./process-crash');
    const exit = vi.fn<(code: number) => void>();

    fresh.crashAndExit(new Error('boom'), 'bootstrap', {
      write: () => {
        throw new Error('EPIPE');
      },
      exit,
    });

    expect(exit).toHaveBeenCalledWith(1);
  });
});

describe('createBootLogger (Nest’s logger until pino replaces it)', () => {
  function capture(): { lines: Array<Record<string, unknown>>; write: (line: string) => void } {
    const lines: Array<Record<string, unknown>> = [];
    return { lines, write: (line) => lines.push(JSON.parse(line) as Record<string, unknown>) };
  }

  it('reduces Nest’s ExceptionHandler line (message + stack) to a pointer', () => {
    const { lines, write } = capture();
    const error = prismaError();

    // How `ExceptionHandler.handle` calls it: `error(message, stack)` + context.
    createBootLogger(write).error(error.message, error.stack, 'ExceptionHandler');

    expect(lines).toEqual([
      expect.objectContaining({
        level: 50,
        context: 'ExceptionHandler',
        msg: 'Nest failed to create the application; the crash report follows',
      }),
    ]);
    expect(JSON.stringify(lines)).not.toContain(HANDLE);
    expect(JSON.stringify(lines)).not.toContain('Synthetic');
  });

  it('keeps other boot lines, masked, without their extra arguments', () => {
    const { lines, write } = capture();
    const logger = createBootLogger(write);

    logger.log('Starting Nest application...', 'NestFactory');
    logger.warn(`odd ${HANDLE}`, { detail: HANDLE }, 'InstanceLoader');
    logger.error({ meta: HANDLE }, 'SomeContext');

    expect(lines).toMatchObject([
      { level: 30, context: 'NestFactory', msg: 'Starting Nest application...' },
      { level: 40, context: 'InstanceLoader', msg: 'odd PT-****45' },
      { level: 50, context: 'SomeContext', msg: '[object log message withheld]' },
    ]);
    expect(JSON.stringify(lines)).not.toContain(HANDLE);
  });

  it('drops debug and verbose', () => {
    const { lines, write } = capture();
    const logger = createBootLogger(write);

    logger.debug('x', 'Ctx');
    logger.verbose('y', 'Ctx');

    expect(lines).toEqual([]);
  });
});
