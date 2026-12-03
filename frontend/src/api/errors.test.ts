import { describe, expect, it } from 'vitest';

import { normalizeHttpError } from './errors';

/**
 * `Retry-After` on the two refusals that send one: 429 `rate_limited` and
 * 503 `rate_limit_unavailable` (#96).
 */

function response(status: number, body: unknown, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

describe('normalizeHttpError — Retry-After', () => {
  it('reads it on a 429', async () => {
    const error = await normalizeHttpError(
      response(429, { code: 'rate_limited' }, { 'Retry-After': '42' }),
    );
    expect(error).toMatchObject({
      kind: 'rate_limited',
      code: 'rate_limited',
      retryAfterSeconds: 42,
    });
  });

  it('reads it on a 503 rate_limit_unavailable', async () => {
    const error = await normalizeHttpError(
      response(503, { code: 'rate_limit_unavailable' }, { 'Retry-After': '5' }),
    );
    expect(error).toMatchObject({
      kind: 'server',
      code: 'rate_limit_unavailable',
      ref: 'HTTP-503',
      retryAfterSeconds: 5,
    });
  });

  it('carries none on a 503 without a usable header', async () => {
    const plain = await normalizeHttpError(response(503, { code: 'service_unavailable' }));
    const junk = await normalizeHttpError(
      response(503, { code: 'service_unavailable' }, { 'Retry-After': 'soon' }),
    );
    expect('retryAfterSeconds' in plain).toBe(false);
    expect('retryAfterSeconds' in junk).toBe(false);
  });
});
