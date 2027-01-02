/**
 * Programmatic access credentials — API §19.4, RM M24.3.
 *
 * > ✅ Verify: the plaintext key never appears in a second response or in
 * > the DB (grep the row); revoked key authenticates nothing.
 *
 * ## The key is shown once because it is never stored
 *
 * `api_keys` has `prefix` and `key_hash` and no column the plaintext
 * could go in (DB §L3). "Shown exactly once" is therefore a property of
 * the schema rather than a rule this service remembers to follow: there
 * is no second response that *could* carry the key, because after the
 * `create` returns, the only copy in this process is the local that goes
 * out of scope.
 *
 * ## SHA-256, not Argon2id, and the difference matters
 *
 * Passwords are hashed with Argon2id because a human chooses them and a
 * slow KDF is what buys back the missing entropy. An API key is 32 bytes
 * from `randomBytes` — 256 bits — so there is nothing to buy back, and a
 * memory-hard KDF on the verification path would turn every authenticated
 * API call into a deliberate CPU burn. SHA-256 over a value of that
 * entropy is not brute-forceable, and the comparison below is
 * constant-time so the hash cannot be recovered by timing either.
 *
 * ## What this does **not** do
 *
 * `verify()` answers whether a presented key is a live credential. It
 * does **not** grant anything: no guard consumes it, and no route accepts
 * an API key today. OD-003 (#411) decided that a key belongs to one hospital
 * and has an owner, scopes and an end date. The database keeps that, and
 * `verify()` refuses a key without them.
 *
 * **The scope names are not decided.** `create()` checks their shape and
 * stores them as given; none means anything here. Whoever writes the guard
 * must take the names from a decided list and refuse every other one, and must
 * decide what happens to keys issued before that list existed. The rate limits
 * and who may issue a key are open too. See **RA-M24.1**.
 *
 * ## Rotation
 *
 * `rotate()` issues a new key for the same hospital, owner and scopes and
 * moves the old key's end date earlier, so both work for a short, bounded
 * time. A key is replaced once. The two are then separate keys: revoking one
 * leaves the other as it is, and the answer and the audit row name it.
 */

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

import { Inject, Injectable } from '@nestjs/common';

import type { AuthenticatedUser } from '../../../common/auth/authenticated-user';
import { AppException } from '../../../common/errors/app.exception';
import {
  AUDIT_DISPATCHER,
  type AuditDispatcher,
  type AuditEvent,
  TransactionalAuditWriter,
} from '../../../shared/audit';
import { runAsSystem } from '../../../shared/database';
import {
  API_KEY_MAX_LIFETIME_DAYS,
  type ApiKeyBody,
  type ApiKeyRotationBody,
} from '../dto/platform-settings.schema';
import {
  type ApiKeyRow,
  type KeyToRotate,
  PlatformSettingsRepository,
  type RotationPeer,
} from '../repositories/platform-settings.repository';

/**
 * `mdra_live_` + 6 hex — the frontend's displayed shape
 * (`admin-settings.api.ts` mints `mdra_live_<4 hex>`), widened to the
 * **exact** 16 characters `api_keys.prefix` holds. Three bytes rather
 * than four because a seventeenth character is a `22001` from the driver
 * on every issuance, not a longer prefix.
 */
const PREFIX_NAMESPACE = 'mdra_live_';
const PREFIX_BYTES = 3;
const SECRET_BYTES = 32;
/** What `newSecret()` writes, and nothing else. Groups: the prefix, the secret (32 bytes are 43 characters). */
const KEY_FORMAT = /^(mdra_live_[0-9a-f]{6})\.([A-Za-z0-9_-]{43})$/;

const MAX_LIFETIME_MS = API_KEY_MAX_LIFETIME_DAYS * 24 * 60 * 60 * 1000;

/** Compared against when no key has the prefix, so that path compares too. No digest is this. */
const NO_KEY_HASH = '0'.repeat(64);

/** What an accepted key is bound to (OD-003). A guard must hold a request to all of it. */
export interface VerifiedApiKey {
  readonly id: string;
  readonly hospitalId: string;
  readonly ownerId: string;
  readonly scopes: readonly string[];
}

@Injectable()
export class ApiKeyService {
  constructor(
    private readonly settings: PlatformSettingsRepository,
    @Inject(AUDIT_DISPATCHER) private readonly audit: AuditDispatcher,
    private readonly mandatoryAudit: TransactionalAuditWriter,
  ) {}

  list() {
    return this.settings.apiKeys().then((rows) => rows.map(toKeyView));
  }

  /**
   * §19.4 — issue. The only response that will ever carry this `key`.
   *
   * The secret and the prefix are generated together and the full key is
   * `prefix.secret`: a presented credential can be split on the dot, so
   * the lookup is one indexed read on `prefix` rather than a scan
   * comparing hashes.
   *
   * With a label alone the key has no hospital and is never accepted.
   */
  async create(actor: AuthenticatedUser, body: ApiKeyBody) {
    const binding = await this.bindingOf(body);
    const { key, prefix, keyHash } = newSecret();

    const row = await this.settings.createApiKey(
      { label: body.label, prefix, keyHash, createdBy: actor.id, ...binding },
      (tx, created) =>
        this.mandatoryAudit.recordWithin(tx, {
          action: 'platform_settings.api_key_issued',
          ...eventOf(actor, created, bindingMetadata(created)),
        }),
    );

    return { key, ...toKeyView(row) };
  }

  /**
   * #411 — rotate. The answer is the new key, shown once, and `replaced`, the
   * old one with its new end date.
   *
   * The old key's end date only ever moves earlier: a key that ends before the
   * overlap does keeps its own date.
   */
  async rotate(actor: AuthenticatedUser, id: string, body: ApiKeyRotationBody) {
    const now = new Date();
    const requestedEnd = body.expiresAt === undefined ? undefined : endDate(body.expiresAt, now);
    const { key, prefix, keyHash } = newSecret();

    const rotated = await this.settings.rotateApiKey(
      id,
      (current) => {
        const { createdAt, expiresAt } = rotatable(current, now);
        // As long a life as the replaced key was given, never a longer one than allowed.
        const lifetime = Math.min(expiresAt.getTime() - createdAt.getTime(), MAX_LIFETIME_MS);
        const overlapEnd = new Date(now.getTime() + body.overlapMinutes * 60_000);
        return {
          prefix,
          keyHash,
          createdBy: actor.id,
          expiresAt: requestedEnd ?? new Date(now.getTime() + lifetime),
          previousEndsAt: overlapEnd < expiresAt ? overlapEnd : null,
        };
      },
      (tx, previous, next) =>
        this.mandatoryAudit.recordWithin(tx, {
          action: 'platform_settings.api_key_rotated',
          ...eventOf(actor, previous, {
            ...bindingMetadata(previous),
            ...pairMetadata(previous),
            replacementExpiresAt: next.expiresAt?.toISOString() ?? null,
          }),
        }),
    );
    if (rotated === null) throw AppException.notFound('API key not found');

    return { key, ...toKeyView(rotated.next), replaced: toKeyView(rotated.previous) };
  }

  /**
   * §19.4 — revoke.
   *
   * A second revocation of the same key is a **409**, not a silent 200:
   * the request is well-formed and the state of the world refuses it,
   * which is ADR-013's distinction, and a 200 would put a second
   * "revoked" row in the audit ledger for something that happened once.
   *
   * One key only: the other key of a rotation stays as it is. The answer and
   * the audit row name it and say whether it is revoked.
   *
   * Audited by the dispatcher, which does not throw, and not in the same
   * transaction: stopping a key must not wait for the ledger.
   */
  async revoke(actor: AuthenticatedUser, id: string) {
    if ((await this.settings.apiKey(id)) === null) throw AppException.notFound('API key not found');

    if (!(await this.settings.revokeApiKey(id, new Date()))) {
      throw AppException.conflict('This key was already revoked');
    }

    // Read after the write: a rotation that was in progress has committed by now.
    const row = await this.settings.apiKey(id);
    if (row === null) throw AppException.notFound('API key not found');

    await this.audit.record({
      action: 'platform_settings.api_key_revoked',
      ...eventOf(actor, row, pairMetadata(row)),
    });

    return toKeyView(row);
  }

  /**
   * Is this presented string a live credential? `null` when it is not.
   *
   * Every rejection path answers the same way — wrong format, unknown prefix, wrong
   * secret, revoked, expired, no hospital, closed hospital, an owner who is
   * not active or no longer works there — so a caller cannot learn which it
   * was. Read from the database each time: a revoked key stops at the next
   * request.
   */
  async verify(presented: string): Promise<VerifiedApiKey | null> {
    // Before the query: only text this service could have written reaches the database.
    const [, prefix, secret] = KEY_FORMAT.exec(presented) ?? [];
    if (prefix === undefined || secret === undefined) return null;

    // Pre-authentication (D-02): no caller is known yet, and `api_keys` is
    // platform/system only, so the lookup that decides whether the key is a
    // credential runs under `system`, as login's identity lookup does.
    // `await` inside: a Prisma query runs when it is awaited, and it must be
    // awaited inside the `system` scope for that scope to reach it.
    return await runAsSystem(async () => {
      const credential = await this.settings.credentialFor(prefix);
      // The secret first, and for an unknown prefix too: every other answer
      // is about a key whose holder has proved they hold it.
      const matches = constantTimeEquals(hashSecret(secret), credential?.keyHash ?? NO_KEY_HASH);
      if (credential === null || !matches) return null;

      const { id, hospitalId, ownerId, scopes, expiresAt, revokedAt } = credential;
      if (revokedAt !== null) return null;
      // OD-003: there are no platform-level keys. One without a hospital is refused, whatever its age.
      if (hospitalId === null || ownerId === null || expiresAt === null || scopes.length === 0) return null;
      if (expiresAt.getTime() <= Date.now()) return null;
      if (!(await this.settings.bindingStands(hospitalId, ownerId))) return null;

      return { id, hospitalId, ownerId, scopes };
    });
  }

  /** The binding to store: nothing for a label alone, else checked against the hospital and the account. */
  private async bindingOf({ hospitalId, ownerId, scopes, expiresAt }: ApiKeyBody) {
    if (
      hospitalId === undefined ||
      ownerId === undefined ||
      scopes === undefined ||
      expiresAt === undefined
    ) {
      return {};
    }
    const end = endDate(expiresAt, new Date());
    if (!(await this.settings.isActiveHospital(hospitalId))) {
      throw AppException.validation({ hospitalId: ['Choose an active hospital'] });
    }
    const owner = await this.settings.activeAccountAt(hospitalId, ownerId);
    if (owner === null) {
      throw AppException.validation({
        ownerId: ['Choose an active account that works at this hospital'],
      });
    }
    return { hospitalId, ownerId: owner, scopes, expiresAt: end };
  }
}

/** The end date asked for, in the future and within the longest lifetime, or a 422. */
function endDate(value: string, now: Date): Date {
  const end = new Date(value);
  const life = end.getTime() - now.getTime();
  if (life <= 0) throw AppException.validation({ expiresAt: ['The end date must be in the future'] });
  if (life > MAX_LIFETIME_MS) {
    throw AppException.validation({
      expiresAt: [`A key lives ${String(API_KEY_MAX_LIFETIME_DAYS)} days at most`],
    });
  }
  return end;
}

/** The dates of a key that may be replaced now, or the 409 that says why not. */
function rotatable({ row, hospitalActive, ownerActive }: KeyToRotate, now: Date) {
  const { createdAt, expiresAt } = row;
  if (row.revokedAt !== null) {
    throw AppException.conflict('This key is revoked. Issue a new one', 'api_key_revoked');
  }
  if (expiresAt === null) {
    throw AppException.conflict(
      'This key has no hospital, so it cannot be rotated. Issue a new one',
      'api_key_unbound',
    );
  }
  if (row.rotatedTo !== null) {
    throw AppException.conflict('This key was already rotated', 'api_key_already_rotated');
  }
  if (expiresAt <= now) {
    throw AppException.conflict('This key has expired. Issue a new one', 'api_key_expired');
  }
  if (!hospitalActive) {
    throw AppException.conflict('The hospital of this key is not active', 'api_key_hospital_inactive');
  }
  if (!ownerActive) {
    throw AppException.conflict(
      'The owner of this key is not an active account of its hospital',
      'api_key_owner_inactive',
    );
  }
  return { createdAt, expiresAt };
}

/** One key as it may be shown: never its secret or hash. */
function toKeyView(row: ApiKeyRow) {
  return {
    id: row.id,
    label: row.label,
    prefix: row.prefix,
    createdAt: row.createdAt.toISOString(),
    lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
    revoked: row.revokedAt !== null,
    // Null, and no scopes, on a key issued without a hospital.
    hospitalId: row.hospitalId,
    ownerId: row.owner?.publicId ?? null,
    scopes: row.scopes,
    expiresAt: row.expiresAt?.toISOString() ?? null,
    rotatedFrom: toPeerView(row.rotatedFrom),
    rotatedTo: toPeerView(row.rotatedTo),
  };
}

const toPeerView = (peer: RotationPeer | null) =>
  peer === null ? null : { id: peer.id, prefix: peer.prefix, revoked: peer.revokedAt !== null };

/** Everything of an audit event about a key but its action. */
function eventOf(
  actor: AuthenticatedUser,
  row: ApiKeyRow,
  metadata: AuditEvent['metadata'],
): Omit<AuditEvent, 'action'> {
  return {
    actor: { userId: actor.id, role: actor.role, sessionId: actor.sessionId },
    entityType: 'api_key',
    entityId: row.id,
    // The label and the prefix, never the key. The prefix is the displayable
    // fragment by design (DB §L3) and is what ties an incident to the
    // credential behind it.
    // Platform administration, so no `hospitalId` on the event: a hospital
    // reads its own part of the ledger, and keys are not shown to it.
    metadata: { label: row.label, prefix: row.prefix, ...metadata },
  };
}

function bindingMetadata(row: ApiKeyRow) {
  return {
    boundHospitalId: row.hospitalId,
    ownerId: row.owner?.publicId ?? null,
    scopes: row.hospitalId === null ? null : row.scopes.join(' '),
    expiresAt: row.expiresAt?.toISOString() ?? null,
  };
}

/** The other keys of the rotations this one was part of, and whether they are revoked. */
function pairMetadata({ rotatedFrom, rotatedTo }: ApiKeyRow) {
  return {
    ...(rotatedFrom === null
      ? {}
      : { rotatedFromId: rotatedFrom.id, rotatedFromRevoked: rotatedFrom.revokedAt !== null }),
    ...(rotatedTo === null
      ? {}
      : { rotatedToId: rotatedTo.id, rotatedToRevoked: rotatedTo.revokedAt !== null }),
  };
}

/** A new key: the whole of it for the one answer that shows it, and what is stored of it. */
function newSecret() {
  const prefix = `${PREFIX_NAMESPACE}${randomBytes(PREFIX_BYTES).toString('hex')}`;
  const secret = randomBytes(SECRET_BYTES).toString('base64url');
  return { key: `${prefix}.${secret}`, prefix, keyHash: hashSecret(secret) };
}

function hashSecret(secret: string): string {
  return createHash('sha256').update(secret, 'utf8').digest('hex');
}

/**
 * `timingSafeEqual` throws on a length mismatch, which would itself be a
 * timing signal — so the lengths are equalised first. Both operands are
 * hex SHA-256 digests, so in practice they always match; the guard is
 * for the row that a migration or a hand edit left in another shape.
 */
function constantTimeEquals(a: string, b: string): boolean {
  const left = Buffer.from(a, 'utf8');
  const right = Buffer.from(b, 'utf8');

  if (left.length !== right.length) return false;

  return timingSafeEqual(left, right);
}
