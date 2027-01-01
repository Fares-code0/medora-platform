import { PrismaPg } from '@prisma/adapter-pg';
import type { Pool, PoolConfig } from 'pg';
import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';

import { Prisma, PrismaClient } from '../../generated/prisma/client';
import { ConfigService, databaseConnectionTls } from '../../config';

import { commitTrackingFactory } from './commit-tracking';
import { ContextReadPool } from './context-read-pool';
import { keepRequestsApart } from './request-batching';
import { tenantAwareFactory } from './tenant-context.adapter';
import {
  type ContextSigner,
  createContextSigner,
  runWithTenantContext,
  TENANT_SETTINGS_SQL,
  type TenantContext,
  tenantSettings,
} from './tenant-context';
import {
  bypassReasons,
  ROLE_FACTS_SQL,
  type RoleFacts,
  SIGNING_ENFORCED_SQL,
  SIGNING_INSTALLED_SQL,
  SIGNING_PROBE_SQL,
  SIGNING_PROBE_USER,
  signingReasons,
} from './runtime-role.check';
import {
  CONNECTION_FACTS_SQL,
  connectionCeiling,
  type ConnectionFacts,
  connectionFindings,
  connectFailureReason,
  DATABASE_FACTS_SQL,
  type DatabaseFacts,
  databaseFindings,
  MIGRATION_COUNTS_SQL,
  MIGRATION_FACTS_SQL,
  type MigrationFacts,
  migrationFindings,
  refusalMessage,
} from './boot-checks';
import { type SoftDeletedClient, withSoftDelete } from './soft-delete';

/** Startup options of every application database session (see the constructor). */
export const SESSION_OPTIONS = '-c TimeZone=UTC';

/**
 * OPS-03 — the `pg` pool configuration. `statement_timeout` and
 * `idle_in_transaction_session_timeout` are node-postgres client options sent
 * as startup parameters, so they are session defaults for every pooled
 * connection; transaction-local `set_config(..., true)` overrides still win.
 */
export function pgPoolConfig(
  env: Pick<
    ConfigService['env'],
    | 'DATABASE_URL'
    | 'DATABASE_POOL_MAX'
    | 'DATABASE_CONNECTION_TIMEOUT_MS'
    | 'DATABASE_IDLE_TIMEOUT_MS'
    | 'DATABASE_STATEMENT_TIMEOUT_MS'
    | 'DATABASE_IDLE_IN_TRANSACTION_TIMEOUT_MS'
    | 'DATABASE_POOL_MAX_LIFETIME_SECONDS'
    | 'DATABASE_KEEPALIVE'
    | 'DATABASE_KEEPALIVE_INITIAL_DELAY_MS'
    | 'DATABASE_APPLICATION_NAME'
    | 'DATABASE_SSL_MODE'
    | 'DATABASE_SSL_CA_FILE'
  >,
): PoolConfig {
  // #342: `verify-full` strips the URL's TLS parameters (pg would let them
  // override this) and pins `ssl` to the CA with `rejectUnauthorized: true`;
  // a missing or bad CA file throws here, so the API does not start.
  const tls = databaseConnectionTls(env);
  return {
    connectionString: tls.connectionString,
    ...(tls.ssl === undefined ? {} : { ssl: tls.ssl }),
    max: env.DATABASE_POOL_MAX,
    connectionTimeoutMillis: env.DATABASE_CONNECTION_TIMEOUT_MS,
    idleTimeoutMillis: env.DATABASE_IDLE_TIMEOUT_MS,
    statement_timeout: env.DATABASE_STATEMENT_TIMEOUT_MS,
    idle_in_transaction_session_timeout: env.DATABASE_IDLE_IN_TRANSACTION_TIMEOUT_MS,
    // ADR-057: 0 = never recycle, false = no keepalive (today's behaviour).
    maxLifetimeSeconds: env.DATABASE_POOL_MAX_LIFETIME_SECONDS,
    keepAlive: env.DATABASE_KEEPALIVE,
    keepAliveInitialDelayMillis: env.DATABASE_KEEPALIVE_INITIAL_DELAY_MS,
    application_name: env.DATABASE_APPLICATION_NAME,
  };
}

/** A point-in-time reading of the `pg` pool (ADR-057), for `/metrics`. */
export interface PoolStats {
  readonly max: number;
  /** Connections that exist (checked out + idle). */
  readonly total: number;
  readonly idle: number;
  /** Requests queued for a connection. */
  readonly waiting: number;
}

/** The only context `withContextOr` accepts. */
interface OnePatient {
  readonly scope: 'patient';
  readonly patientId: string;
}

/**
 * The database client (RM M4).
 *
 * Extends `PrismaClient` so transactions, raw queries and lifecycle are
 * available directly, and exposes `db` — the same client wrapped in the
 * soft-delete extension. Repositories use `db`; the few places that
 * legitimately need to see deleted rows use the base client or
 * `INCLUDE_DELETED`.
 *
 * The connection string is passed explicitly from `ConfigService` rather
 * than read from `process.env` by Prisma itself. That keeps ADR-020 §1
 * true — one validated environment, read in one place — and means a
 * malformed `DATABASE_URL` is caught at boot by the Zod contract with a
 * readable message, not by a driver error on the first query.
 *
 * Prisma 7 connects through a **driver adapter** rather than the Rust
 * query engine, so the transport is `pg` — an ordinary Node Postgres
 * pool. That is Prisma 7's required path, not a preference (ADR-021).
 */
@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PrismaService.name);

  /**
   * The client repositories should use: soft-deleted rows are invisible
   * to it unless asked for explicitly.
   */
  readonly db: SoftDeletedClient;

  /** Signs the tenant context (D-01); undefined without DATABASE_CONTEXT_KEY. */
  private readonly signer: ContextSigner | undefined;

  /** The pool behind the adapter; owned here so its counters can be read. */
  private readonly pool: Pool;

  constructor(private readonly config: ConfigService) {
    // Every session in UTC: adapter-pg sends a timestamptz as an offset-less
    // UTC wall-clock string, which PostgreSQL reads in the session TimeZone.
    // On a non-UTC server every stored instant would be shifted, and every
    // in-database comparison with now() (grant expiry, content grants,
    // triggers, partition routing) would be wrong by the offset. The OPS-03
    // pool bounds come from pgPoolConfig; the startup options add TimeZone.
    // `pipeline`: statements handed to one connection together go out together
    // (a tenant-context read, #175); one awaited at a time is sent as before.
    const poolConfig: PoolConfig & { readonly pipeline: boolean } = {
      ...pgPoolConfig(config.env),
      options: SESSION_OPTIONS,
      pipeline: true,
    };
    const pool = new ContextReadPool(poolConfig);
    const adapter = new PrismaPg(pool, { disposeExternalPool: true });
    const key = config.env.DATABASE_CONTEXT_KEY;
    const signer = key === undefined ? undefined : createContextSigner(Buffer.from(key, 'base64'));
    // §2.15: with tenant context on, every transaction opens with the
    // request's transaction-local RLS settings (tenant-context.adapter.ts),
    // signed with DATABASE_CONTEXT_KEY (D-01).
    super({
      adapter: commitTrackingFactory(config.env.DATABASE_TENANT_CONTEXT ? tenantAwareFactory(adapter, signer) : adapter),
    });
    keepRequestsApart(this);
    this.signer = signer;
    this.pool = pool;
    this.db = withSoftDelete(this);
  }

  /**
   * `work` on a connection that carries a tenant context, for a read the
   * database refuses without one whatever the role (`patient_lab_order_status`,
   * #236).
   *
   * With DATABASE_TENANT_CONTEXT on, the request's own context is on every
   * statement: `context` is not called, so a caller can never choose a scope
   * here. With it off (development and the owner-run tests; production and
   * staging refuse to start) nothing else would set one, so `context` supplies
   * it, signed, for this transaction only. It can name a patient and nothing
   * else: no other scope, no hospital.
   */
  async withContextOr<T>(
    context: (db: Prisma.TransactionClient) => Promise<OnePatient | undefined>,
    work: (db: Pick<Prisma.TransactionClient, '$queryRaw'>) => Promise<T>,
  ): Promise<T> {
    if (this.config.env.DATABASE_TENANT_CONTEXT) return work(this);
    return this.$transaction(async (tx) => {
      const own = await context(tx);
      if (own !== undefined) {
        const patient: TenantContext = { scope: 'patient', patientId: own.patientId };
        await tx.$queryRawUnsafe(TENANT_SETTINGS_SQL, ...tenantSettings(patient, this.signer));
      }
      return work(tx);
    });
  }

  /** Pool occupancy: `totalCount`, `idleCount`, `waitingCount` of the `pg` pool. */
  poolStats(): PoolStats {
    return {
      max: this.config.env.DATABASE_POOL_MAX,
      total: this.pool.totalCount,
      idle: this.pool.idleCount,
      waiting: this.pool.waitingCount,
    };
  }

  /**
   * Connect eagerly at boot rather than lazily on first query. A
   * database that is unreachable should fail the readiness probe
   * immediately, not on whichever request happens to arrive first.
   */
  async onModuleInit(): Promise<void> {
    try {
      await this.$connect();
      // The driver adapter connects lazily: prove reachability now, inside the
      // sanitising guard, instead of on the first role-check query.
      if (this.config.isStaging) await this.$queryRaw`SELECT 1`;
    } catch (error) {
      // Staging refuses with a message that cannot carry the connection
      // string: a driver error may name the host, user or URL.
      if (this.config.isStaging) {
        const code = connectFailureReason(error) ?? (error as { code?: unknown }).code;
        throw new Error(
          `Staging boot checks failed: could not connect to the database${typeof code === 'string' ? ` (${code})` : ''}`,
        );
      }
      throw error;
    }
    this.logger.log('Database connected');
    await this.checkRuntimeRole();
    await this.checkContextSigning();
    await this.checkStagingReadiness();
  }

  /**
   * Staging only (ADR-056): server version, session TimeZone, connection limits
   * (#57) and migration readiness. Production's boot is unchanged and does not run this.
   */
  private async checkStagingReadiness(): Promise<void> {
    if (!this.config.isStaging) return;
    const [facts] = await this.$queryRawUnsafe<DatabaseFacts[]>(DATABASE_FACTS_SQL);
    if (facts === undefined) throw new Error('Staging boot checks failed: could not read the server settings');
    const findings = databaseFindings(facts);

    const [connections] = await this.$queryRawUnsafe<ConnectionFacts[]>(CONNECTION_FACTS_SQL);
    if (connections === undefined) throw new Error('Staging boot checks failed: could not read the connection limits');
    const poolMax = this.config.env.DATABASE_POOL_MAX;
    findings.push(...connectionFindings(connections, poolMax));
    this.logger.log(
      `Connection budget: DATABASE_POOL_MAX=${String(poolMax)} per process; the server allows this role at most ${String(connectionCeiling(connections))}, shared by every process`,
    );

    const [present] = await this.$queryRawUnsafe<{ tablePresent: boolean }[]>(MIGRATION_FACTS_SQL);
    if (present?.tablePresent === true) {
      const [counts] = await this.$queryRawUnsafe<Omit<MigrationFacts, 'tablePresent'>[]>(MIGRATION_COUNTS_SQL);
      findings.push(...migrationFindings({ tablePresent: true, unfinished: 0, rolledBack: 0, applied: 0, ...counts }));
    } else {
      findings.push(...migrationFindings({ tablePresent: false, unfinished: 0, rolledBack: 0, applied: 0 }));
    }

    for (const finding of findings.filter((f) => f.level === 'warn')) {
      this.logger.warn(`Staging: ${finding.message}`);
    }
    const refusal = refusalMessage(findings);
    if (refusal !== undefined) throw new Error(refusal);
    this.logger.log('Staging boot checks passed');
  }

  /**
   * Nest calls this on SIGTERM because `main.ts` enables shutdown hooks.
   * Without it, in-flight queries are cut off mid-transaction on every
   * deploy.
   */
  /**
   * Refuses to serve production or staging on a role that bypasses Row-Level Security
   * (see `runtime-role.check.ts`).
   */
  private async checkRuntimeRole(): Promise<void> {
    const [facts] = await this.$queryRawUnsafe<RoleFacts[]>(ROLE_FACTS_SQL);
    if (facts === undefined) throw new Error('Could not read the database role');
    const reasons = bypassReasons(facts);
    if (reasons.length === 0) return;
    const message = `Database role "${facts.role}" bypasses Row-Level Security: it ${reasons.join(', ')}`;
    if (this.config.enforcesBootSafety) {
      throw new Error(`${message}. Connect as the provisioned runtime role (prisma/roles/provision-runtime-role.sql).`);
    }
    this.logger.warn(`${message} (allowed outside production and staging)`);
  }

  /**
   * D-01: with tenant context on, production and staging refuse to start unless the
   * database enforces signed context and accepts this application's
   * signature (see `signingReasons`). Elsewhere it warns.
   */
  private async checkContextSigning(): Promise<void> {
    if (!this.config.env.DATABASE_TENANT_CONTEXT) return this.checkPatientContextAccepted();
    const [installed] = await this.$queryRawUnsafe<{ installed: boolean }[]>(SIGNING_INSTALLED_SQL);
    let enforced = false;
    let verified: boolean | null = null;
    if (installed?.installed === true) {
      const [row] = await this.$queryRawUnsafe<{ enforced: boolean }[]>(SIGNING_ENFORCED_SQL);
      enforced = row?.enforced === true;
      if (enforced && this.signer !== undefined) {
        const [probe] = await runWithTenantContext({ scope: 'self', userId: SIGNING_PROBE_USER }, () =>
          this.$queryRawUnsafe<{ ok: boolean }[]>(SIGNING_PROBE_SQL),
        );
        verified = probe?.ok === true;
      }
    }
    const reasons = signingReasons({
      installed: installed?.installed === true,
      enforced,
      appSigns: this.signer !== undefined,
      verified,
    });
    if (reasons.length === 0) {
      this.logger.log(`Signed tenant context enforced (key ${this.signer?.keyId ?? '?'})`);
      return;
    }
    const message = `Tenant context signing: the database ${reasons.join('; ')}`;
    if (this.config.enforcesBootSafety) throw new Error(`${message}. See docs/multi-hospital/DATABASE_ROLES.md §6.`);
    this.logger.warn(`${message} (allowed outside production and staging)`);
  }

  /**
   * Development only: with the tenant context off, `withContextOr` still sends
   * one. A database that refuses it answers those reads with no row and no
   * error, so say it once here.
   */
  private async checkPatientContextAccepted(): Promise<void> {
    try {
      const [installed] = await this.$queryRawUnsafe<{ installed: boolean }[]>(SIGNING_INSTALLED_SQL);
      if (installed?.installed !== true) return;
      const [probe] = await this.withContextOr(
        () => Promise.resolve({ scope: 'patient', patientId: SIGNING_PROBE_USER }),
        (db) => db.$queryRaw<{ ok: boolean }[]>(Prisma.raw(SIGNING_PROBE_SQL)),
      );
      if (probe?.ok === true) return;
    } catch {
      // A diagnostic never stops a start; the driver's text stays out of the log.
      this.logger.warn("Could not check whether the database accepts the context that patients' lab orders are read under");
      return;
    }
    this.logger.warn(
      "Patients' lab orders will read as empty: this database has a context key installed and refuses this application's context. Set DATABASE_CONTEXT_KEY to the installed key",
    );
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
  }

  /**
   * Cheap liveness probe for the health endpoint. `SELECT 1` and not a
   * table read: this must answer whether the connection works, not
   * whether any particular migration has run.
   */
  async ping(): Promise<void> {
    await this.$queryRaw`SELECT 1`;
  }
}
