import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { pgPoolConfig } from './prisma.service';

describe('pgPoolConfig (OPS-03)', () => {
  it('maps the validated environment onto node-postgres pool options', () => {
    expect(
      pgPoolConfig({
        DATABASE_URL: 'postgresql://u:p@localhost:5432/db',
        DATABASE_POOL_MAX: 7,
        DATABASE_CONNECTION_TIMEOUT_MS: 1_500,
        DATABASE_IDLE_TIMEOUT_MS: 20_000,
        DATABASE_STATEMENT_TIMEOUT_MS: 4_000,
        DATABASE_IDLE_IN_TRANSACTION_TIMEOUT_MS: 9_000,
        DATABASE_POOL_MAX_LIFETIME_SECONDS: 1_800,
        DATABASE_KEEPALIVE: true,
        DATABASE_KEEPALIVE_INITIAL_DELAY_MS: 10_000,
        DATABASE_APPLICATION_NAME: 'medora-api',
        // #342: `disable` keeps the URL as-is and sets no `ssl` (local and CI).
        DATABASE_SSL_MODE: 'disable',
      }),
    ).toEqual({
      connectionString: 'postgresql://u:p@localhost:5432/db',
      max: 7,
      connectionTimeoutMillis: 1_500,
      idleTimeoutMillis: 20_000,
      statement_timeout: 4_000,
      idle_in_transaction_session_timeout: 9_000,
      maxLifetimeSeconds: 1_800,
      keepAlive: true,
      keepAliveInitialDelayMillis: 10_000,
      application_name: 'medora-api',
    });
  });
});

describe('pgPoolConfig with verified TLS (#342)', () => {
  it('pins the CA with rejectUnauthorized true, and the URL can no longer override it', () => {
    const dir = mkdtempSync(join(tmpdir(), 'medora-pool-ca-'));
    const ca = join(dir, 'ca.pem');
    // Shape only: pgPoolConfig reads and checks the bundle; it opens no connection.
    writeFileSync(ca, ['-----BEGIN CERTIFICATE-----', 'AAAA', '-----END CERTIFICATE-----', ''].join('\n'));
    try {
      const config = pgPoolConfig({
        DATABASE_URL: 'postgresql://u:p@db.example:5432/db?schema=public&sslmode=disable',
        DATABASE_POOL_MAX: 5,
        DATABASE_CONNECTION_TIMEOUT_MS: 1_000,
        DATABASE_IDLE_TIMEOUT_MS: 1_000,
        DATABASE_STATEMENT_TIMEOUT_MS: 0,
        DATABASE_IDLE_IN_TRANSACTION_TIMEOUT_MS: 0,
        DATABASE_POOL_MAX_LIFETIME_SECONDS: 0,
        DATABASE_KEEPALIVE: false,
        DATABASE_KEEPALIVE_INITIAL_DELAY_MS: 0,
        DATABASE_APPLICATION_NAME: 'medora-api',
        DATABASE_SSL_MODE: 'verify-full',
        DATABASE_SSL_CA_FILE: ca,
      });
      expect(config.ssl).toMatchObject({ rejectUnauthorized: true });
      expect(config.connectionString).toBe('postgresql://u:p@db.example:5432/db?schema=public');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
