/**
 * Two people editing one announcement, or one document template, at once.
 *
 * Of two edits that overlap, one applies and the other answers 409
 * `stale_write` and writes nothing; an edit that loses to a delete is 404.
 *
 * Each case holds the row's lock from the test, starts the requests, and lets
 * go only once PostgreSQL shows them queued on that row. By then each has read
 * what it is going to read, and they write in the order they queued.
 *
 * Synthetic data only.
 */

import { randomUUID } from 'node:crypto';

import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { Prisma } from '../src/generated/prisma/client';
import {
  type AuthHarness,
  createAuthHarness,
  dataOf,
  errorBody,
  fixtureHospital,
} from './support/auth-app';
import { waitUntil } from './support/barrier';
import { as, cleanupAdmins, seedAdminToken } from './support/hospital-admin-fixture';

const ADMIN = '/api/v1/administration';
const TAG = `RACE ${randomUUID().slice(0, 8)} `;
const MISSING = '00000000-0000-4000-8000-000000000000';

let harness: AuthHarness;
let hospitalAdmin = '';
let platform = '';

beforeAll(async () => {
  harness = await createAuthHarness('admin-concurrent-edits');
  const hospitalId = await fixtureHospital(harness.prisma, 'adminrace');
  hospitalAdmin = (await seedAdminToken(harness, 'race-admin', { hospitalId })).token;
  platform = (await seedAdminToken(harness, 'race-platform', { platform: true })).token;
}, 120_000);

afterAll(async () => {
  if (harness === undefined) return;
  await harness.prisma.announcement.deleteMany({ where: { title: { startsWith: TAG } } });
  await harness.prisma.documentTemplate.deleteMany({ where: { name: { startsWith: TAG } } });
  await cleanupAdmins(harness);
  await harness.reset();
  await harness.close();
});

interface Resource {
  path: string;
  table: 'announcements' | 'document_templates';
  /** The text both editors change. */
  field: 'title' | 'name';
  draft: object;
  /** One SQL assignment per editable column, each changing it from the draft. */
  overtakes: string[];
  token: () => string;
}

const RESOURCES: Resource[] = [
  {
    path: 'announcements',
    table: 'announcements',
    field: 'title',
    draft: { body: 'Synthetic announcement' },
    overtakes: [
      "title = title || ' overtaken'",
      "body = 'Overtaken'",
      "priority = 'high'",
      'pinned = true',
      'archived = true',
      "expires_at = now() + interval '1 day'",
    ],
    token: () => hospitalAdmin,
  },
  {
    path: 'document-templates',
    table: 'document_templates',
    field: 'name',
    draft: { kind: 'certificate' },
    overtakes: [
      "name = name || ' overtaken'",
      "kind = 'referral'",
      "description = 'Overtaken'",
      'archived = true',
    ],
    token: () => platform,
  },
];

describe.each(RESOURCES)('concurrent edits of one row — /$path', ({ path, table, field, draft, overtakes, token }) => {
  type View = { id: string; archived: boolean } & Record<string, unknown>;

  // `.then` sends the request now rather than when it is awaited.
  const edit = (id: string, body: object) =>
    request(harness.server).patch(`${ADMIN}/${path}/${id}`).set(as(token())).send(body).then((r) => r);
  const remove = (id: string) =>
    request(harness.server).delete(`${ADMIN}/${path}/${id}`).set(as(token())).then((r) => r);

  async function create(name: string): Promise<string> {
    const response = await request(harness.server)
      .post(`${ADMIN}/${path}`)
      .set(as(token()))
      .send({ ...draft, [field]: `${TAG}${name}` });
    expect(response.status, JSON.stringify(response.body)).toBe(201);
    return dataOf<View>(response).id;
  }

  async function stored(id: string) {
    const [row] = await harness.prisma.$queryRawUnsafe<
      { text: string; archived: boolean; updated_at: Date; deleted_at: Date | null }[]
    >(`SELECT ${field} AS text, archived, updated_at, deleted_at FROM ${table} WHERE id = $1::uuid`, id);
    if (row === undefined) throw new Error(`${table} ${id} is missing`);
    return row;
  }

  /** Sessions queued for the lock on the row version at `ctid`. */
  async function queued(ctid: string): Promise<number> {
    const [row] = await harness.prisma.$queryRawUnsafe<{ n: number }[]>(
      `SELECT count(DISTINCT l.pid)::int AS n
         FROM pg_locks l JOIN pg_stat_activity a ON a.pid = l.pid
        WHERE l.locktype = 'tuple' AND l.relation = '${table}'::regclass
          AND l.page = ($1::text::point)[0]::int AND l.tuple = ($1::text::point)[1]::int
          AND a.wait_event_type = 'Lock'`,
      ctid,
    );
    return row?.n ?? 0;
  }

  /**
   * Sends each request once the one before it is queued on the row, runs
   * `meanwhile` in the transaction holding the lock, commits it, and returns
   * the answers.
   */
  async function race(
    id: string,
    sends: (() => Promise<request.Response>)[],
    meanwhile?: (tx: Prisma.TransactionClient) => Promise<unknown>,
  ): Promise<request.Response[]> {
    const answers: Promise<request.Response>[] = [];
    await harness.prisma.$transaction(
      async (tx) => {
        const [row] = await tx.$queryRawUnsafe<{ ctid: string }[]>(
          `SELECT ctid::text AS ctid FROM ${table} WHERE id = $1::uuid FOR UPDATE`,
          id,
        );
        const ctid = row?.ctid ?? '';
        for (const [index, send] of sends.entries()) {
          answers.push(send());
          await waitUntil(
            async () => ((await queued(ctid)) > index ? true : undefined),
            `${String(index + 1)} queued writes`,
          );
        }
        await meanwhile?.(tx);
      },
      { timeout: 30_000 },
    );
    return Promise.all(answers);
  }

  it('applies one and answers the other 409 stale_write, writing nothing for it', async () => {
    const id = await create('two editors');
    const [first, second] = await race(id, [
      () => edit(id, { [field]: `${TAG}first editor` }),
      () => edit(id, { [field]: `${TAG}second editor`, archived: true }),
    ]);

    expect([first?.status, second?.status]).toEqual([200, 409]);
    expect(dataOf<View>(first!)).toMatchObject({ id, [field]: `${TAG}first editor`, archived: false });
    expect(errorBody(second!).code).toBe('stale_write');
    expect(await stored(id)).toMatchObject({ text: `${TAG}first editor`, archived: false });

    // The refused editor reloads and tries again.
    const again = await edit(id, { [field]: `${TAG}after reload` });
    expect(again.status).toBe(200);
    expect((await stored(id)).text).toBe(`${TAG}after reload`);
  });

  /**
   * One edit, overtaken by `assignment` written without the stamping trigger
   * (for that transaction only), so the test decides what `updated_at` says.
   */
  async function overtakenBy(assignment: string) {
    const id = await create('as read');
    const before = await stored(id);
    const [late] = await race(id, [() => edit(id, { [field]: `${TAG}too late` })], async (tx) => {
      await tx.$executeRawUnsafe('SET LOCAL session_replication_role = replica');
      await tx.$executeRawUnsafe(`UPDATE ${table} SET ${assignment} WHERE id = $1::uuid`, id);
    });

    expect(late?.status).toBe(409);
    expect(errorBody(late!).code).toBe('stale_write');
    const after = await stored(id);
    expect(after.text).not.toBe(`${TAG}too late`);
    return { before, after };
  }

  it.each(overtakes)('notices a write in the same millisecond: %s', async (assignment) => {
    const { before, after } = await overtakenBy(assignment);
    expect(after.updated_at).toEqual(before.updated_at);
  });

  it('notices writes that left every column as it was read, by `updated_at` alone', async () => {
    const { before, after } = await overtakenBy("updated_at = updated_at + interval '1 millisecond'");
    expect(after).toEqual({ ...before, updated_at: new Date(before.updated_at.getTime() + 1) });
  });

  it('answers an edit that loses to a delete 404, as an unknown id', async () => {
    const id = await create('deleted first');
    const unknown = await edit(MISSING, { archived: true });
    const [deleted, late] = await race(id, [() => remove(id), () => edit(id, { archived: true })]);

    expect([deleted?.status, late?.status, unknown.status]).toEqual([204, 404, 404]);
    expect(late?.body).toEqual(unknown.body);
    expect((await stored(id)).archived).toBe(false);
  });

  it('answers an edit with the row it wrote, though a delete follows at once', async () => {
    const id = await create('edited first');
    const [edited, deleted] = await race(id, [() => edit(id, { archived: true }), () => remove(id)]);

    expect([edited?.status, deleted?.status]).toEqual([200, 204]);
    expect(dataOf<View>(edited!)).toMatchObject({ id, archived: true });
    expect((await stored(id)).deleted_at).not.toBeNull();
  });
});
