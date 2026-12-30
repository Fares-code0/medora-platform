/**
 * `If-Match` on an administration edit (ADR-055, #534): announcements, policies
 * and document templates.
 *
 * There is no single-item GET, so the first tag is built from the list item:
 * `W/"<epoch ms of updatedAt>"`. An edit that names a version which is no longer
 * current is 412 with the current tag and writes nothing. What an edit without
 * the header does is covered by `administration-concurrent-edits` and
 * `administration-policies-hospital`.
 *
 * Synthetic data only.
 */

import { randomUUID } from 'node:crypto';

import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import type { Prisma } from '../src/generated/prisma/client';
import { PrismaService } from '../src/shared/database';
import {
  type AuthHarness,
  createAuthHarness,
  dataOf,
  errorBody,
  fixtureHospital,
} from './support/auth-app';
import { as, cleanupAdmins, seedAdminToken } from './support/hospital-admin-fixture';
import { raceOnRow } from './support/row-race';

const ADMIN = '/api/v1/administration';
const TAG = `IFM ${randomUUID().slice(0, 8)} `;
const MISSING = '00000000-0000-4000-8000-000000000000';

let harness: AuthHarness;
let adminA = '';
let adminB = '';
let platform = '';

beforeAll(async () => {
  harness = await createAuthHarness('admin-if-match');
  const hospitalA = await fixtureHospital(harness.prisma, 'adminifma');
  const hospitalB = await fixtureHospital(harness.prisma, 'adminifmb');
  adminA = (await seedAdminToken(harness, 'ifm-admin-a', { hospitalId: hospitalA })).token;
  adminB = (await seedAdminToken(harness, 'ifm-admin-b', { hospitalId: hospitalB })).token;
  platform = (await seedAdminToken(harness, 'ifm-platform', { platform: true })).token;
}, 120_000);

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(async () => {
  if (harness === undefined) return;
  await harness.prisma.announcement.deleteMany({ where: { title: { startsWith: TAG } } });
  await harness.prisma.policy.deleteMany({ where: { title: { startsWith: TAG } } });
  await harness.prisma.documentTemplate.deleteMany({ where: { name: { startsWith: TAG } } });
  await cleanupAdmins(harness);
  await harness.reset();
  await harness.close();
});

interface Resource {
  path: string;
  table: 'announcements' | 'policies' | 'document_templates';
  delegate: 'announcement' | 'policy' | 'documentTemplate';
  field: 'title' | 'name';
  draft: object;
  token: () => string;
  /** Owned by one hospital; a template belongs to the platform. */
  owned: boolean;
}

const RESOURCES: Resource[] = [
  {
    path: 'announcements',
    table: 'announcements',
    delegate: 'announcement',
    field: 'title',
    draft: { body: 'Synthetic announcement' },
    token: () => adminA,
    owned: true,
  },
  {
    path: 'policies',
    table: 'policies',
    delegate: 'policy',
    field: 'title',
    draft: { category: 'Clinical', summary: 'Synthetic policy' },
    token: () => adminA,
    owned: true,
  },
  {
    path: 'document-templates',
    table: 'document_templates',
    delegate: 'documentTemplate',
    field: 'name',
    draft: { kind: 'certificate' },
    token: () => platform,
    owned: false,
  },
];

describe.each(RESOURCES)('If-Match — /$path', ({ path, table, delegate, field, draft, token, owned }) => {
  type View = { id: string; updatedAt: string } & Record<string, unknown>;

  const tagOf = (view: { updatedAt: string | Date }) => `W/"${String(new Date(view.updatedAt).getTime())}"`;

  // `.then` sends the request now rather than when it is awaited.
  const edit = (id: string, text: string, ifMatch?: string, as_ = token()) => {
    const call = request(harness.server).patch(`${ADMIN}/${path}/${id}`).set(as(as_));
    if (ifMatch !== undefined) void call.set('If-Match', ifMatch);
    return call.send({ [field]: `${TAG}${text}` }).then((response) => response);
  };

  async function create(text: string): Promise<View> {
    const response = await request(harness.server)
      .post(`${ADMIN}/${path}`)
      .set(as(token()))
      .send({ ...draft, [field]: `${TAG}${text}` });
    expect(response.status, JSON.stringify(response.body)).toBe(201);
    return dataOf<View>(response);
  }

  /** The item as a client sees it before its first edit. */
  async function listed(id: string): Promise<View> {
    const response = await request(harness.server).get(`${ADMIN}/${path}`).set(as(token()));
    const item = dataOf<View[]>(response).find((row) => row.id === id);
    if (item === undefined) throw new Error(`${path} ${id} is not listed`);
    return item;
  }

  async function stored(id: string) {
    const [row] = await harness.prisma.$queryRawUnsafe<{ text: string; updatedAt: Date }[]>(
      `SELECT ${field} AS text, updated_at AS "updatedAt" FROM ${table} WHERE id = $1::uuid`,
      id,
    );
    if (row === undefined) throw new Error(`${table} ${id} is missing`);
    return row;
  }

  function expectStale(response: request.Response, current: string) {
    expect(response.status, JSON.stringify(response.body)).toBe(412);
    expect(errorBody(response).code).toBe('precondition_failed');
    expect(response.headers['etag']).toBe(current);
  }

  it('accepts the tag of the list item, and the tag of each edit for the next', async () => {
    const { id } = await create('current');
    let tag = tagOf(await listed(id));
    const seen = new Set([tag]);

    for (const text of ['one', 'two', 'three']) {
      const edited = await edit(id, text, tag);
      expect(edited.status, JSON.stringify(edited.body)).toBe(200);
      expect(edited.headers['etag']).toBe(tagOf(dataOf<View>(edited)));
      tag = edited.headers['etag'] ?? '';
      seen.add(tag);
    }
    expect(seen.size).toBe(4);
    expect(tag).toBe(tagOf(await listed(id)));
    expect((await stored(id)).text).toBe(`${TAG}three`);
  });

  it('accepts `*`, and answers an edit without the header with a tag too', async () => {
    const { id } = await create('any');
    expect((await edit(id, 'star', '*')).status).toBe(200);
    const plain = await edit(id, 'plain');
    expect(plain.status).toBe(200);
    expect(plain.headers['etag']).toBe(tagOf(await stored(id)));
  });

  it('answers an edit that names no editable field 200, as before', async () => {
    const created = await create('nothing named');
    const response = await request(harness.server)
      .patch(`${ADMIN}/${path}/${created.id}`)
      .set(as(token()))
      .set('If-Match', tagOf(created))
      .send({});
    expect(response.status, JSON.stringify(response.body)).toBe(200);
    const row = await stored(created.id);
    expect(response.headers['etag']).toBe(tagOf(row));
    // A policy's version moves on every revision; the others write nothing.
    if (table === 'policies') expect(tagOf(row)).not.toBe(tagOf(created));
    else expect(tagOf(row)).toBe(tagOf(created));
  });

  it('refuses a stale tag 412 with the current one, and writes nothing', async () => {
    const created = await create('opened');
    const theirs = await edit(created.id, 'theirs', tagOf(created));
    expect(theirs.status).toBe(200);
    const before = await stored(created.id);

    expectStale(await edit(created.id, 'mine', tagOf(created)), theirs.headers['etag'] ?? '');
    expect(await stored(created.id)).toEqual(before);
    expect(before.text).toBe(`${TAG}theirs`);

    // The refused editor goes on from the tag of the 412.
    expect((await edit(created.id, 'after reload', tagOf(before))).status).toBe(200);
  });

  it.each(['the tag', '*'])('applies one of two overlapping edits carrying %s; the other is 412', async (kind) => {
    // Titles differ per case: a policy's is unique at each version.
    const label = kind === '*' ? 'any' : 'tag';
    const created = await create(`race ${label}`);
    const precondition = kind === '*' ? '*' : tagOf(created);
    const [first, second] = await raceOnRow(harness.prisma, table, created.id, [
      () => edit(created.id, `${label} first editor`, precondition),
      () => edit(created.id, `${label} second editor`, precondition),
    ]);

    expect(first?.status).toBe(200);
    expectStale(second!, first?.headers['etag'] ?? '');
    const row = await stored(created.id);
    expect(row.text).toBe(`${TAG}${label} first editor`);
    expect(tagOf(row)).toBe(first?.headers['etag']);
  });

  it('answers 412 when the row changed under it without a new version number', async () => {
    const created = await create('touched');
    const [late] = await raceOnRow(
      harness.prisma,
      table,
      created.id,
      [() => edit(created.id, 'too late', tagOf(created))],
      (tx) => tx.$executeRawUnsafe(`UPDATE ${table} SET updated_at = now() WHERE id = $1::uuid`, created.id),
    );

    const row = await stored(created.id);
    expect(row.text).toBe(`${TAG}touched`);
    expectStale(late!, tagOf(row));
  });

  it('answers 404 when the row is deleted under it', async () => {
    const created = await create('deleted');
    const [removed, late] = await raceOnRow(harness.prisma, table, created.id, [
      () => request(harness.server).delete(`${ADMIN}/${path}/${created.id}`).set(as(token())).then((r) => r),
      () => edit(created.id, 'too late', tagOf(created)),
    ]);
    expect([removed?.status, late?.status]).toEqual([204, 404]);
  });

  /*
   * The first attempt is told its write was stamped with the millisecond the
   * row already had. It must leave nothing behind: were that write kept, two
   * versions would share a tag and the older tag would still be accepted.
   */
  it('never leaves two versions with one tag', async () => {
    const created = await create('same millisecond');
    const prisma = harness.app.get(PrismaService);
    const transaction = prisma.$transaction.bind(prisma) as unknown as (
      work: (tx: Prisma.TransactionClient) => Promise<unknown>,
      options?: object,
    ) => Promise<unknown>;
    let writes = 0;
    vi.spyOn(prisma, '$transaction').mockImplementation(((work: unknown, options?: object) => {
      if (typeof work !== 'function') return transaction(work as never, options);
      return transaction((tx) => {
        const update = async (args: never) => {
          const rows = await (tx[delegate].updateManyAndReturn as (a: never) => Promise<object[]>)(args);
          writes += rows.length;
          return writes === 1 ? rows.map((row) => ({ ...row, updatedAt: new Date(created.updatedAt) })) : rows;
        };
        const watched = new Proxy(tx, {
          get: (target, key) =>
            key === delegate ? { updateManyAndReturn: update } : (Reflect.get(target, key) as unknown),
        });
        return (work as (t: Prisma.TransactionClient) => Promise<unknown>)(watched);
      }, options);
    }));

    const edited = await edit(created.id, 'theirs', tagOf(created));
    vi.restoreAllMocks();

    expect(edited.status, JSON.stringify(edited.body)).toBe(200);
    expect(writes).toBe(2);
    expect(edited.headers['etag']).not.toBe(tagOf(created));
    expect(edited.headers['etag']).toBe(tagOf(await stored(created.id)));
    // Counted once, although it was made twice.
    if (table === 'policies') expect(dataOf<View>(edited)['version']).toBe('2');
    expectStale(await edit(created.id, 'mine', tagOf(created)), edited.headers['etag'] ?? '');
  });

  it('answers a malformed tag 400 and writes nothing', async () => {
    const created = await create('malformed');
    const before = await stored(created.id);
    for (const tag of ['not-a-tag', String(before.updatedAt.getTime()), 'W/"1', `${tagOf(created)}, *`]) {
      const refused = await edit(created.id, 'x', tag);
      expect(refused.status, tag).toBe(400);
      expect(errorBody(refused).code).toBe('invalid_if_match');
    }
    expect(await stored(created.id)).toEqual(before);
  });

  it('answers a row the caller cannot reach 404 whatever the tag, disclosing no version', async () => {
    const unknown = await edit(MISSING, 'x');
    const unreachable: { id: string; tag: string; caller: string }[] = [
      { id: MISSING, tag: 'W/"1"', caller: token() },
    ];

    const deleted = await create('gone');
    await request(harness.server).delete(`${ADMIN}/${path}/${deleted.id}`).set(as(token())).expect(204);
    unreachable.push({ id: deleted.id, tag: tagOf(await stored(deleted.id)), caller: token() });

    if (owned) {
      const foreign = await create('foreign');
      unreachable.push({ id: foreign.id, tag: tagOf(foreign), caller: adminB });
      const [row] = await harness.prisma.$queryRawUnsafe<{ id: string }[]>(
        table === 'announcements'
          ? `INSERT INTO announcements (title, body, updated_at) VALUES ($1, 'Legacy', now()) RETURNING id`
          : `INSERT INTO policies (title, category, summary, version, updated_at)
             VALUES ($1, 'Clinical', 'Legacy', '1', now()) RETURNING id`,
        `${TAG}legacy, no hospital`,
      );
      const id = row?.id ?? '';
      unreachable.push({ id, tag: tagOf(await stored(id)), caller: token() });
    }

    for (const { id, tag, caller } of unreachable) {
      const before = id === MISSING ? undefined : await stored(id);
      for (const ifMatch of [tag, 'W/"1"', '*']) {
        const refused = await edit(id, 'x', ifMatch, caller);
        expect(refused.status, `${id} ${ifMatch}`).toBe(404);
        expect(refused.body).toEqual(unknown.body);
        // A version tag is all digits. Express adds a hash of the body to any
        // JSON answer, the same one for every unreachable row.
        expect(refused.headers['etag'] ?? '').not.toMatch(/^W\/"\d+"$/);
        expect(refused.headers['etag']).toBe(unknown.headers['etag']);
      }
      if (before !== undefined) expect(await stored(id)).toEqual(before);
    }
  });
});
