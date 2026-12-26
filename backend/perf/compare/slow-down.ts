/**
 * Validation only: makes an unmodified API a known amount slower, to prove the
 * comparison notices. Preloaded with `node --import`; the application is not
 * changed, and no security check is touched. Used by the workflow's manual
 * `self-slowed` mode and never by the nightly schedule.
 *
 * Every response is held back for a share of the time it already took, so
 * SLOW_FACTOR=1.4 makes each one, and so each percentile, 40% slower whatever
 * the machine's speed.
 */

import { Server, type IncomingMessage, type ServerResponse } from 'node:http';

const extra = Number(process.env['SLOW_FACTOR']) - 1;
if (!(extra > 0)) throw new Error('SLOW_FACTOR must be greater than 1');

// eslint-disable-next-line @typescript-eslint/unbound-method -- called with its own `this` below
const emit = Server.prototype.emit;

Server.prototype.emit = function (this: Server, event: string | symbol, ...args: unknown[]) {
  if (event === 'request') {
    const [, response] = args as [IncomingMessage, ServerResponse];
    const started = performance.now();
    const end = response.end.bind(response) as (...rest: unknown[]) => ServerResponse;
    response.end = ((...rest: unknown[]) => {
      setTimeout(() => end(...rest), (performance.now() - started) * extra);
      return response;
    }) as ServerResponse['end'];
  }
  return Reflect.apply(emit, this, [event, ...args]) as boolean;
} as typeof emit;
