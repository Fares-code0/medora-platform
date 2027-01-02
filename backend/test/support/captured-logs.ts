import { PinoLogger } from 'nestjs-pino';
import { vi } from 'vitest';

interface Destination {
  write(...args: unknown[]): unknown;
}

/**
 * Every line the application's logger and the process write from now on, after
 * serialisation and redaction. `PinoLogger.root` belongs to the application
 * created last. `vi.restoreAllMocks()` ends it.
 */
export function captureLogs(): string[] {
  const root = PinoLogger.root as unknown as Record<symbol, Destination>;
  const targets = [process.stdout, process.stderr] as Destination[];
  let owner: object | null = root;
  while (owner !== null) {
    const key = Object.getOwnPropertySymbols(owner).find((symbol) => symbol.description === 'pino.stream');
    if (key !== undefined) {
      targets.push(root[key]!);
      break;
    }
    owner = Object.getPrototypeOf(owner) as object | null;
  }
  if (targets.length === 2) throw new Error('pino destination not found');

  const lines: string[] = [];
  for (const target of new Set(targets)) {
    const write = target.write.bind(target);
    vi.spyOn(target, 'write').mockImplementation((chunk: unknown, ...rest: unknown[]) => {
      lines.push(chunk instanceof Uint8Array ? Buffer.from(chunk).toString('utf8') : String(chunk));
      return write(chunk, ...rest);
    });
  }
  return lines;
}
