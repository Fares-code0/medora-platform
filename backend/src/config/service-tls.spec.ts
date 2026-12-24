import { describe, expect, it } from 'vitest';

import {
  assertScriptRedisTls,
  nodeTlsVerificationProblem,
  redisUrlTlsProblem,
  s3EndpointTlsProblem,
  ServiceTlsError,
} from './service-tls';

/**
 * #341 — the TLS rules for Redis and object storage. What the accepted
 * configurations do on the wire, for every client, is proven in
 * `test/service-tls.e2e-spec.ts`; the boot refusal in `env.staging.spec.ts`.
 */
const SECRET = 'pw-SECRET';

describe('REDIS_URL', () => {
  it.each([
    'rediss://redis.example',
    `rediss://default:${SECRET}@redis.example:6380/2`,
    `rediss://:${SECRET}@10.0.0.5:6380`,
    'rediss://[fd00::5]:6380',
    'rediss://redis.example:6380?family=6',
  ])('accepts %s', (url) => {
    expect(redisUrlTlsProblem(url)).toBeUndefined();
  });

  it.each([
    ['cleartext', `redis://default:${SECRET}@redis.example:6379`, /must start with rediss/],
    // ioredis would connect to this one in cleartext.
    ['an upper-case scheme', `REDISS://default:${SECRET}@redis.example`, /lower case/],
    ['another scheme', `https://default:${SECRET}@redis.example`, /must start with rediss/],
    ['no host', 'rediss:///0', /must name the Redis host/],
    ['a URL that does not parse', `rediss://default:${SECRET}/x@redis.example`, /not a valid URL/],
    ['an empty tls parameter', `rediss://default:${SECRET}@redis.example?tls=`, /must not carry query parameters/],
    ['a tls profile', `rediss://default:${SECRET}@redis.example?tls=RedisCloudFixed`, /must not carry query parameters/],
    ['a socket path', `rediss://default:${SECRET}@redis.example?path=/tmp/x`, /must not carry query parameters/],
    ['an override beside an allowed parameter', `rediss://redis.example?family=4&rejectUnauthorized=${SECRET}`, /must not carry query parameters/],
    ['a parameter name holding a secret', `rediss://redis.example?${SECRET}=1`, /must not carry query parameters/],
  ])('refuses %s, secret-free', (_case, url, reason) => {
    const problem = redisUrlTlsProblem(url);
    expect(problem).toMatch(reason);
    expect(problem).not.toContain(SECRET);
    expect(problem).not.toContain('redis.example');
  });
});

describe('S3_ENDPOINT', () => {
  it.each(['https://s3.example', 'HTTPS://s3.example:9443/base'])('accepts %s', (url) => {
    expect(s3EndpointTlsProblem(url)).toBeUndefined();
  });

  it.each([`http://key:${SECRET}@s3.example`, 'HTTP://s3.example', 'ftp://s3.example', 'https:s3.example'])('refuses %s', (url) => {
    expect(s3EndpointTlsProblem(url)).toMatch(/must start with https/);
    expect(s3EndpointTlsProblem(url)).not.toContain(SECRET);
  });
});

it('refuses only the value with which Node switches verification off', () => {
  expect(nodeTlsVerificationProblem('0')).toMatch(/NODE_EXTRA_CA_CERTS/);
  for (const value of [undefined, '', '1']) expect(nodeTlsVerificationProblem(value)).toBeUndefined();
});

describe('the seeds (assertScriptRedisTls)', () => {
  const cleartext = `redis://default:${SECRET}@redis.example`;

  it.each([
    ['production', { APP_ENV: 'production' }],
    ['staging', { APP_ENV: 'staging' }],
    ['production (NODE_ENV)', { NODE_ENV: 'production' }],
  ])('%s: refuses cleartext and disabled verification, and accepts TLS', (where, env) => {
    const refusal = (vars: Parameters<typeof assertScriptRedisTls>[0]): Error => {
      try {
        assertScriptRedisTls({ ...env, ...vars });
      } catch (error) {
        return error as Error;
      }
      throw new Error('expected a refusal');
    };
    for (const error of [
      refusal({ REDIS_URL: cleartext }),
      refusal({ REDIS_URL: 'rediss://redis.example', NODE_TLS_REJECT_UNAUTHORIZED: '0' }),
    ]) {
      expect(error).toBeInstanceOf(ServiceTlsError);
      expect(error.message).toContain(`In ${where},`);
      expect(error.message).not.toContain(SECRET);
    }
    expect(() => assertScriptRedisTls({ ...env, REDIS_URL: 'rediss://redis.example' })).not.toThrow();
    // No Redis connection is opened at all.
    expect(() => assertScriptRedisTls(env)).not.toThrow();
  });

  it.each([{}, { APP_ENV: 'development' }, { APP_ENV: 'test' }])('%o: cleartext Redis keeps working', (env) => {
    expect(() => assertScriptRedisTls({ ...env, REDIS_URL: cleartext })).not.toThrow();
  });
});
