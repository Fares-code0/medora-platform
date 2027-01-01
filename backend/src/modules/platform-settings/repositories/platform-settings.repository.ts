/**
 * Platform Settings persistence — DB §L1–L4, RM M24.
 *
 * ## Why the users collection is read here and not borrowed
 *
 * `AdminSettingsDocument` carries a `users` array, and the users module
 * already projects that exact shape. M2.2's zone 1 forbids importing it,
 * and the rule's own wording says what to do instead: "a module that
 * needs another module's *data* queries it through its own repository".
 * So this repository reads the same three columns, and the *management*
 * endpoints stay where §19.3 puts them — module 2.10, `/admin/users`.
 */

import { Injectable } from '@nestjs/common';

import { Prisma } from '../../../generated/prisma/client';
import { PrismaService } from '../../../shared/database';

export interface SettingRow {
  readonly key: string;
  readonly value: Prisma.JsonValue;
  readonly updatedAt: Date;
}

export interface IntegrationRow {
  readonly id: string;
  readonly name: string;
  readonly description: string | null;
  readonly connected: boolean;
  readonly lastSyncAt: Date | null;
  readonly updatedAt: Date;
}

export interface ApiKeyRow {
  readonly id: string;
  readonly label: string;
  readonly prefix: string;
  readonly createdAt: Date;
  readonly lastUsedAt: Date | null;
  readonly revokedAt: Date | null;
  /** NULL, with no owner, scopes or end date, on a key issued without a hospital. */
  readonly hospitalId: string | null;
  readonly owner: { readonly publicId: string } | null;
  readonly scopes: string[];
  readonly expiresAt: Date | null;
  readonly rotatedFrom: RotationPeer | null;
  readonly rotatedTo: RotationPeer | null;
}

/** The other key of a rotation. */
export interface RotationPeer {
  readonly id: string;
  readonly prefix: string;
  readonly revokedAt: Date | null;
}

/** A key as it stands while it is locked for rotation, with what it is bound to. */
export interface KeyToRotate {
  readonly row: ApiKeyRow;
  readonly hospitalActive: boolean;
  readonly ownerActive: boolean;
}

export interface KeyReplacement {
  readonly prefix: string;
  readonly keyHash: string;
  readonly createdBy: string;
  readonly expiresAt: Date;
  /** The old key's end date, or `null` when it already ends sooner. */
  readonly previousEndsAt: Date | null;
}

type Tx = Prisma.TransactionClient;

export interface BackupRow {
  readonly id: string;
  readonly label: string;
  readonly sizeMb: Prisma.Decimal;
  readonly kind: 'AUTOMATIC' | 'MANUAL';
  readonly createdAt: Date;
}

export interface PlatformUserRow {
  readonly publicId: string;
  readonly displayName: string;
  readonly email: string;
  readonly roleCode: string;
  readonly status: string;
  readonly lastActiveAt: Date | null;
}

/**
 * How many accounts the settings document carries.
 *
 * The panel is a summary, not the account browser — `/admin/users`
 * (§2.10) is paginated and filterable and is where an administrator
 * manages accounts. An unbounded array here would make one panel's read
 * grow without limit as the platform does.
 */
export const USERS_IN_DOCUMENT = 100;

/**
 * The shape of every id this repository is addressed by. An id that is
 * not one names no row: "not found" here, never a uuid cast PostgreSQL
 * answers with a 500 (API contract audit, 2026-11-14).
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * What may leave this repository about a key: everything but `keyHash`, which
 * is not displayable. `credentialFor` is the one place that reads it.
 */
const PEER = { select: { id: true, prefix: true, revokedAt: true } } as const;
const API_KEY_FIELDS = {
  id: true,
  label: true,
  prefix: true,
  createdAt: true,
  lastUsedAt: true,
  revokedAt: true,
  hospitalId: true,
  owner: { select: { publicId: true } },
  scopes: true,
  expiresAt: true,
  rotatedFrom: PEER,
  rotatedTo: PEER,
} as const satisfies Prisma.ApiKeySelect;

/**
 * An active account that works at the hospital now: a doctor's employment, a
 * staff affiliation or a Hospital Admin assignment, not ended. The relation
 * filters name `deletedAt` themselves: the soft-delete extension does not.
 */
function activeAccountAt(hospitalId: string) {
  return {
    status: 'ACTIVE',
    deletedAt: null,
    OR: [
      { doctor: { is: { deletedAt: null, employments: { some: { hospitalId, endedAt: null } } } } },
      {
        staffMember: {
          some: { deletedAt: null, hospitalAffiliations: { some: { hospitalId, endedAt: null } } },
        },
      },
      { hospitalRoleAssignments: { some: { hospitalId, revokedAt: null } } },
    ],
  } satisfies Prisma.UserWhereInput;
}

const activeHospital = (id: string) =>
  ({ id, status: 'ACTIVE', deletedAt: null }) satisfies Prisma.HospitalWhereInput;

@Injectable()
export class PlatformSettingsRepository {
  constructor(private readonly prisma: PrismaService) {}

  /* ── Slices (DB §L1) ───────────────────────────────────────── */

  settings(): Promise<SettingRow[]> {
    return this.prisma.db.platformSetting.findMany({
      select: { key: true, value: true, updatedAt: true },
    });
  }

  setting(key: string): Promise<SettingRow | null> {
    return this.prisma.db.platformSetting.findUnique({
      where: { key },
      select: { key: true, value: true, updatedAt: true },
    });
  }

  /**
   * Writes a slice **only if** it is still at the revision the caller
   * read, and reports whether it won.
   *
   * A read-then-write would lose the later of two concurrent saves
   * silently: both would see the same `updatedAt`, both would pass the
   * check in the service, and the second would overwrite the first. The
   * revision is therefore part of the `WHERE` clause — a compare-and-set,
   * the same shape M23.4's queue transitions use — so the loser updates
   * zero rows and the service answers 409.
   *
   * `upsert` is not usable here: the eleven rows are seeded in every
   * environment, and a create branch would paper over a missing row
   * rather than surfacing it.
   */
  async writeSliceIfUnchanged(
    key: string,
    expectedUpdatedAt: Date,
    value: Prisma.InputJsonValue,
    actorId: string,
  ): Promise<boolean> {
    const written = await this.prisma.db.platformSetting.updateMany({
      where: { key, updatedAt: expectedUpdatedAt },
      data: { value, updatedBy: actorId },
    });

    return written.count === 1;
  }

  /* ── Integrations (DB §L2) ─────────────────────────────────── */

  /**
   * `configEnc` is absent from this projection, and that absence is the
   * guarantee §19.5 asks for. There is no read path that selects the
   * column, so there is no response shape to forget to strip — the same
   * structural argument M22 records for `oauth_tokens_enc`.
   */
  integrations(): Promise<IntegrationRow[]> {
    return this.prisma.db.platformIntegration.findMany({
      select: {
        id: true,
        name: true,
        description: true,
        connected: true,
        lastSyncAt: true,
        updatedAt: true,
      },
      orderBy: { name: 'asc' },
    });
  }

  integration(id: string): Promise<IntegrationRow | null> {
    if (!UUID.test(id)) return Promise.resolve(null);
    return this.prisma.db.platformIntegration.findUnique({
      where: { id },
      select: {
        id: true,
        name: true,
        description: true,
        connected: true,
        lastSyncAt: true,
        updatedAt: true,
      },
    });
  }

  /**
   * The one method that reads the ciphertext, and it is called by the
   * connection probe alone. Nothing it returns reaches a response.
   */
  async integrationConfig(id: string): Promise<Uint8Array | null> {
    if (!UUID.test(id)) return null;
    const row = await this.prisma.db.platformIntegration.findUnique({
      where: { id },
      select: { configEnc: true },
    });

    return row?.configEnc ?? null;
  }

  async updateIntegration(
    id: string,
    data: {
      readonly description?: string;
      readonly connected?: boolean;
      readonly configEnc?: Uint8Array<ArrayBuffer>;
      readonly lastSyncAt?: Date;
    },
    actorId: string,
  ): Promise<IntegrationRow | null> {
    if (!UUID.test(id)) return null;
    const written = await this.prisma.db.platformIntegration.updateMany({
      where: { id },
      data: { ...data, updatedBy: actorId },
    });

    if (written.count === 0) return null;

    return this.integration(id);
  }

  /* ── API keys (DB §L3) ─────────────────────────────────────── */

  apiKeys(): Promise<ApiKeyRow[]> {
    return this.prisma.db.apiKey.findMany({ select: API_KEY_FIELDS, orderBy: { createdAt: 'desc' } });
  }

  apiKey(id: string): Promise<ApiKeyRow | null> {
    if (!UUID.test(id)) return Promise.resolve(null);
    return this.prisma.db.apiKey.findUnique({ where: { id }, select: API_KEY_FIELDS });
  }

  /** Inserts the key and runs `record` in one transaction: no key exists unrecorded. */
  createApiKey(
    input: {
      readonly label: string;
      readonly prefix: string;
      readonly keyHash: string;
      readonly createdBy: string;
      readonly hospitalId?: string;
      readonly ownerId?: string;
      readonly scopes?: string[];
      readonly expiresAt?: Date;
    },
    record: (tx: Tx, row: ApiKeyRow) => Promise<void>,
  ): Promise<ApiKeyRow> {
    return this.prisma.$transaction(async (tx) => {
      const row = await tx.apiKey.create({ data: input, select: API_KEY_FIELDS });
      await record(tx, row);
      return row;
    });
  }

  async isActiveHospital(id: string): Promise<boolean> {
    return (await this.prisma.db.hospital.count({ where: activeHospital(id) })) > 0;
  }

  /** The id of an active account that works at the hospital, named by its public id. */
  async activeAccountAt(hospitalId: string, publicId: string): Promise<string | null> {
    const row = await this.prisma.db.user.findFirst({
      where: { publicId, ...activeAccountAt(hospitalId) },
      select: { id: true },
    });
    return row?.id ?? null;
  }

  /**
   * Replaces a key in one transaction, or answers `null` for an unknown one.
   *
   * The old key's row is locked before it is read, so of two rotations, or a
   * rotation and a revocation, the second sees what the first committed.
   * `plan` decides from that row and throws to refuse; `record` writes the
   * audit row. Either one throwing leaves both keys as they were.
   */
  async rotateApiKey(
    id: string,
    plan: (current: KeyToRotate) => KeyReplacement,
    record: (tx: Tx, previous: ApiKeyRow, next: ApiKeyRow) => Promise<void>,
  ): Promise<{ previous: ApiKeyRow; next: ApiKeyRow } | null> {
    if (!UUID.test(id)) return null;
    return this.prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<unknown[]>`SELECT 1 FROM api_keys WHERE id = ${id}::uuid FOR UPDATE`;
      if (locked.length === 0) return null;

      const { ownerId, ...row } = await tx.apiKey.findUniqueOrThrow({
        where: { id },
        select: { ...API_KEY_FIELDS, ownerId: true },
      });
      const { hospitalId } = row;
      const bound = hospitalId !== null && ownerId !== null;
      const replacement = plan({
        row,
        hospitalActive: bound && (await tx.hospital.count({ where: activeHospital(hospitalId) })) > 0,
        ownerActive:
          bound && (await tx.user.count({ where: { id: ownerId, ...activeAccountAt(hospitalId) } })) > 0,
      });

      const { previousEndsAt, ...secret } = replacement;
      if (previousEndsAt !== null) {
        await tx.apiKey.update({ where: { id }, data: { expiresAt: previousEndsAt }, select: { id: true } });
      }
      const next = await tx.apiKey.create({
        data: { ...secret, label: row.label, hospitalId, ownerId, scopes: row.scopes, rotatedFromId: id },
        select: API_KEY_FIELDS,
      });
      const previous = await tx.apiKey.findUniqueOrThrow({ where: { id }, select: API_KEY_FIELDS });
      await record(tx, previous, next);
      return { previous, next };
    });
  }

  /**
   * Revocation is a compare-and-set on `revoked_at IS NULL`.
   *
   * Two administrators revoking the same key at once must not produce
   * two audit events claiming two revocations, and the second must not
   * move the timestamp — when a key stopped working is a fact an
   * incident review depends on.
   */
  async revokeApiKey(id: string, at: Date): Promise<boolean> {
    if (!UUID.test(id)) return false;
    const written = await this.prisma.db.apiKey.updateMany({
      where: { id, revokedAt: null },
      data: { revokedAt: at },
    });

    return written.count === 1;
  }

  /** By prefix, which is unique — the lookup the verifier needs. */
  credentialFor(prefix: string) {
    return this.prisma.db.apiKey.findUnique({
      where: { prefix },
      select: {
        id: true,
        keyHash: true,
        revokedAt: true,
        expiresAt: true,
        scopes: true,
        hospitalId: true,
        ownerId: true,
      },
    });
  }

  /** Whether the hospital is open and the owner is an active account working there, both now. */
  async bindingStands(hospitalId: string, ownerId: string): Promise<boolean> {
    if (!(await this.isActiveHospital(hospitalId))) return false;
    const where = { id: ownerId, ...activeAccountAt(hospitalId) };
    return (await this.prisma.db.user.count({ where })) > 0;
  }

  /* ── Backups (DB §L4) ──────────────────────────────────────── */

  backups(limit: number): Promise<BackupRow[]> {
    return this.prisma.db.backup.findMany({
      select: { id: true, label: true, sizeMb: true, kind: true, createdAt: true },
      orderBy: { createdAt: 'desc' },
      take: limit,
    });
  }

  /* ── Accounts (the document's `users` collection) ───────────── */

  /**
   * The accounts that work with the platform. A patient's account is not
   * platform configuration, and no custom role can derive from `patient`
   * (`roles.service.ts`), so this one code leaves all of them out.
   */
  async platformUsers(limit: number): Promise<PlatformUserRow[]> {
    const rows = await this.prisma.db.user.findMany({
      where: { role: { code: { not: 'patient' } } },
      select: {
        publicId: true,
        displayName: true,
        email: true,
        status: true,
        lastActiveAt: true,
        role: { select: { code: true } },
      },
      orderBy: { createdAt: 'desc' },
      take: limit,
    });

    return rows.map((row) => ({
      publicId: row.publicId,
      displayName: row.displayName,
      email: row.email,
      roleCode: row.role.code,
      status: row.status,
      lastActiveAt: row.lastActiveAt,
    }));
  }
}
