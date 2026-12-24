/**
 * Transport TLS for Redis and object storage in production and staging (#341).
 *
 * One rule each, shared by the environment contract (`productionRules`) and the
 * seeds, which open their own Redis connection outside the Nest application:
 * `REDIS_URL` is `rediss://` and `S3_ENDPOINT` is `https://`. Development, test
 * and CI keep cleartext Redis and MinIO.
 *
 * Certificate and hostname verification are Node's defaults for both clients;
 * nothing here configures them, so nothing here can weaken them. A private CA
 * is trusted through `NODE_EXTRA_CA_CERTS`, which Node reads at process start.
 *
 * ## Why the check is on the raw string
 *
 * ioredis enables TLS only for a URL that starts with the exact, lower-case
 * text `rediss://`, and connects in cleartext for any other spelling a URL
 * parser would accept as the same scheme.
 *
 * ## Why query parameters are refused
 *
 * ioredis copies every query parameter over the client's own options, `tls`
 * and `host` settings included. `family` (IPv4/IPv6 choice) is the one a
 * managed Redis may need; user, password and database number have their own
 * place in the URL.
 *
 * Messages name the setting and the rule, never the value: both URLs can carry
 * credentials.
 */
const REDIS_URL_PARAMS: readonly string[] = ['family'];

export class ServiceTlsError extends Error {
  override readonly name = 'ServiceTlsError';
}

/** Why this `REDIS_URL` may not be used where TLS is required, or `undefined`. */
export function redisUrlTlsProblem(url: string): string | undefined {
  if (!url.startsWith('rediss://')) {
    return 'must start with rediss:// (lower case): every Redis connection must use TLS with certificate and hostname verification';
  }
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    // Without the cause: Node's ERR_INVALID_URL carries the whole input, password included.
    return 'is not a valid URL (percent-encode special characters in the password)';
  }
  if (parsed.hostname === '') return 'must name the Redis host: the certificate is verified against it';
  if ([...parsed.searchParams.keys()].some((name) => !REDIS_URL_PARAMS.includes(name))) {
    // Not even the name: an unencoded `?` in a password makes part of it look like one.
    return `must not carry query parameters other than ${REDIS_URL_PARAMS.join(', ')}: the Redis client would let them override its TLS and connection settings`;
  }
  return undefined;
}

/** Why this `S3_ENDPOINT` may not be used where TLS is required, or `undefined`. */
export function s3EndpointTlsProblem(url: string): string | undefined {
  return /^https:\/\//i.test(url)
    ? undefined
    : 'must start with https://: object storage must use TLS with certificate and hostname verification';
}

/** Why this `NODE_TLS_REJECT_UNAUTHORIZED` may not be used where TLS is required, or `undefined`. */
export function nodeTlsVerificationProblem(value: string | undefined): string | undefined {
  // Node switches verification off for exactly '0'.
  return value === '0'
    ? 'must not be 0: it switches off certificate verification for the whole process. Trust a private CA with NODE_EXTRA_CA_CERTS instead'
    : undefined;
}

export interface ScriptRedisEnv {
  readonly APP_ENV?: string | undefined;
  readonly NODE_ENV?: string | undefined;
  readonly REDIS_URL?: string | undefined;
  readonly NODE_TLS_REJECT_UNAUTHORIZED?: string | undefined;
}

/**
 * The same rules for a seed, before it writes anything. As in
 * `databaseScriptConnection`, NODE_ENV=production alone counts as production.
 * An unset `REDIS_URL` opens no connection (`prisma/seed/cache-bust.ts`).
 */
export function assertScriptRedisTls(env: ScriptRedisEnv): void {
  const where =
    env.APP_ENV === 'production' || env.APP_ENV === 'staging'
      ? env.APP_ENV
      : env.NODE_ENV === 'production'
        ? 'production (NODE_ENV)'
        : undefined;
  if (where === undefined || env.REDIS_URL === undefined || env.REDIS_URL === '') return;
  const redis = redisUrlTlsProblem(env.REDIS_URL);
  if (redis !== undefined) throw new ServiceTlsError(`In ${where}, REDIS_URL ${redis}.`);
  const node = nodeTlsVerificationProblem(env.NODE_TLS_REJECT_UNAUTHORIZED);
  if (node !== undefined) throw new ServiceTlsError(`In ${where}, NODE_TLS_REJECT_UNAUTHORIZED ${node}.`);
}
