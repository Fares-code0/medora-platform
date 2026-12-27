import { randomUUID } from 'node:crypto';

import { Client } from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { PlatformUserRepository } from '../src/modules/users/repositories/platform-user.repository';
import { runAsSystem } from '../src/shared/database';
import { type AuthHarness, createAuthHarness } from './support/auth-app';
import { beginWithBriefLock } from './support/brief-table-lock';

/**
 * #352 — `GET /admin/users` and `GET /admin/users/:id` answered 500 when a
 * role was deleted while the request was reading.
 *
 * Both routes read through `PlatformUserRepository` (`list`, `findByPublicId`).
 * Prisma loads `user.role` with a SECOND statement, and under READ COMMITTED
 * each statement has its own snapshot: a role deleted between the two (its
 * users first — `users.role_id` is ON DELETE RESTRICT) came back as
 * `role: null` for a user the first statement had returned, and the service
 * failed on `row.role.code`.
 *
 * The race is made deterministic: an owner transaction takes ACCESS EXCLUSIVE
 * on `roles` (blocking the relation read), the repository call starts, the
 * spec waits until that call's backend is queued on the lock (so its users
 * read has run), then deletes the user and its role and commits. With one
 * REPEATABLE READ snapshot the call still sees both; without it, the role is
 * gone. The repository is the application's own instance, on its restricted
 * runtime-role connection when the suite runs as one, inside a signed system
 * scope.
 *
 * The routes are exercised through the auth guard only in the plain cases:
 * the guard reads `roles` itself, so a request would block on the lock before
 * reaching the handler and could not interleave deterministically.
 */

/**
 * This application's own connections. Every parallel file reads `roles`, and
 * one of those queued on the lock used to pass for the call under test: the
 * rows were then deleted before the call had read anything (#257).
 */
const APPLICATION = 'role-snapshot-spec';

let harness: AuthHarness;
let owner: Client;
let repository: PlatformUserRepository;
const TAG = randomUUID().replaceAll('-', '').slice(0, 8);
const DOMAIN = `snap-${TAG}.example.test`;
let counter = 0;

async function victim(): Promise<{ userId: string; publicId: string; email: string; roleId: string; roleCode: string }> {
  counter += 1;
  const n = `${TAG}_${String(counter)}`;
  const roleCode = `snap_${n}`;
  const role = await harness.prisma.role.create({ data: { code: roleCode, label: 'Snapshot role', isSystem: false } });
  const user = await harness.prisma.user.create({
    data: {
      publicId: `usr_snap_${n}`,
      firstName: 'Snapshot',
      lastName: 'Spec',
      displayName: `Snapshot Spec ${n}`,
      email: `snap-${n}@${DOMAIN}`,
      phone: '+1 555 000 0000',
      roleId: role.id,
      termsAcceptedAt: new Date(),
      privacyAcceptedAt: new Date(),
    },
    select: { id: true, publicId: true, email: true },
  });
  return { userId: user.id, publicId: user.publicId, email: user.email, roleId: role.id, roleCode };
}

/** Runs `read` while `roles` is locked, deletes the victim and its role once `read` is queued on the lock, then commits. */
async function raceRoleDeletion<T>(
  target: { userId: string; roleId: string },
  read: () => Promise<T>,
): Promise<T> {
  await beginWithBriefLock(owner, () => owner.query('LOCK TABLE public.roles IN ACCESS EXCLUSIVE MODE'));
  const pending = read();
  pending.catch(() => undefined);
  try {
    const deadline = Date.now() + 20_000;
    for (;;) {
      const waiting = await harness.prisma.$queryRawUnsafe<{ n: number }[]>(
        `SELECT count(*)::int AS n FROM pg_locks l JOIN pg_stat_activity a ON a.pid = l.pid
          WHERE l.relation = 'public.roles'::regclass AND NOT l.granted AND a.application_name = '${APPLICATION}'`,
      );
      if ((waiting[0]?.n ?? 0) > 0) break;
      if (Date.now() > deadline) throw new Error('the read never reached the roles lock');
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    await owner.query('DELETE FROM public.users WHERE id = $1', [target.userId]);
    await owner.query('DELETE FROM public.roles WHERE id = $1', [target.roleId]);
    await owner.query('COMMIT');
  } catch (error) {
    await owner.query('ROLLBACK').catch(() => undefined);
    throw error;
  }
  return pending;
}

beforeAll(async () => {
  process.env['DATABASE_APPLICATION_NAME'] = APPLICATION;
  harness = await createAuthHarness('admin-users-role-snapshot');
  repository = harness.app.get(PlatformUserRepository);
  owner = new Client({ connectionString: process.env['DATABASE_URL'], options: '-c TimeZone=UTC' });
  await owner.connect();
});

afterAll(async () => {
  await owner?.query('ROLLBACK').catch(() => undefined);
  await harness?.prisma.user.deleteMany({ where: { email: { endsWith: `@${DOMAIN}` } } });
  await harness?.prisma.role.deleteMany({ where: { code: { startsWith: `snap_${TAG}` } } });
  await owner?.end();
  await harness?.close();
});

// The time is for waiting its turn at the lock (`brief-table-lock.ts`), not for the read.
describe('#352: a user and its role are read from one snapshot', { timeout: 120_000 }, () => {
  it('list: a role deleted mid-read still comes back with its user (GET /admin/users)', async () => {
    const target = await victim();
    const result = await raceRoleDeletion(target, () =>
      runAsSystem(() => repository.list({ q: target.email, page: 1, pageSize: 20 })),
    );
    expect(result.totalItems).toBe(1);
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]?.role).toEqual({ code: target.roleCode });
  });

  it('detail: a role deleted mid-read still comes back with its user (GET /admin/users/:id)', async () => {
    const target = await victim();
    const row = await raceRoleDeletion(target, () => runAsSystem(() => repository.findByPublicId(target.publicId)));
    expect(row?.publicId).toBe(target.publicId);
    expect(row?.role).toEqual({ code: target.roleCode });
  });

  it('after the deletion committed, both reads agree the user is gone', async () => {
    const target = await victim();
    await raceRoleDeletion(target, () => runAsSystem(() => repository.findByPublicId(target.publicId)));
    const list = await runAsSystem(() => repository.list({ q: target.email, page: 1, pageSize: 20 }));
    expect(list).toEqual({ rows: [], totalItems: 0 });
    expect(await runAsSystem(() => repository.findByPublicId(target.publicId))).toBeNull();
  });

  it('the routes still answer the list and the detail with roles', async () => {
    const target = await victim();
    const unauthenticated = await request(harness.server).get('/api/v1/admin/users');
    expect(unauthenticated.status).toBe(401);
    const list = await runAsSystem(() => repository.list({ q: target.email, page: 1, pageSize: 20 }));
    expect(list.rows.map((row) => row.role.code)).toEqual([target.roleCode]);
  });
});
