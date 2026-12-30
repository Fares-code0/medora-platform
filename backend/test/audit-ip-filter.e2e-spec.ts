import { randomUUID } from 'node:crypto';

import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { type AuthHarness, createAuthHarness, dataOf, errorBody, fixtureHospital } from './support/auth-app';
import { as, cleanupAdmins, seedAdminToken } from './support/hospital-admin-fixture';

/**
 * `ip` on `GET /audit-events` and its export (#539): a complete address
 * matches itself, whole leading IPv4 octets match the addresses under them,
 * and anything else is a 422. PostgreSQL's `inet` cast used to answer 500 for
 * everything but a complete address.
 */

const EVENTS = '/api/v1/audit-events';
const TAG = `IP-${randomUUID().slice(0, 8)}`;

/** Every address is seeded once in each hospital. */
const STORED = [
  '9.255.255.255',
  '10.0.0.0',
  '10.1.2.3',
  '10.1.20.3',
  '10.10.0.1',
  '10.255.255.255',
  '11.0.0.0',
  '100.1.2.3',
  '203.0.112.255',
  '203.0.113.0',
  '203.0.113.77',
  '203.0.113.255',
  '203.0.114.0',
  // Not something the writer stores (it takes bare addresses), but `inet` can.
  '10.4.0.9/16',
  '2001:db8::1',
  '::ffff:10.1.2.3',
];
const IN_10 = ['10.0.0.0', '10.1.2.3', '10.1.20.3', '10.10.0.1', '10.255.255.255', '10.4.0.9/16'];
const IN_203_0_113 = ['203.0.113.0', '203.0.113.77', '203.0.113.255'];

const MATCHES: [string, string[]][] = [
  // Complete addresses.
  ['203.0.113.77', ['203.0.113.77']],
  [' 203.0.113.77 ', ['203.0.113.77']],
  ['10.4.0.9', []],
  ['198.51.100.1', []],
  ['2001:db8::1', ['2001:db8::1']],
  ['2001:DB8:0:0::1', ['2001:db8::1']],
  ['::ffff:10.1.2.3', ['::ffff:10.1.2.3']],
  // An address with its netmask compares as it always has: with the stored value.
  ['203.0.113.77/32', ['203.0.113.77']],
  ['2001:db8::1/128', ['2001:db8::1']],
  ['10.4.0.9/16', ['10.4.0.9/16']],
  ['203.0.113.0/24', []],
  // Whole octets, with or without the closing dot.
  ['10.', IN_10],
  ['10', IN_10],
  ['10.1', ['10.1.2.3', '10.1.20.3']],
  ['10.1.', ['10.1.2.3', '10.1.20.3']],
  ['10.1.2', ['10.1.2.3']],
  ['10.4', ['10.4.0.9/16']],
  ['203.0.113', IN_203_0_113],
  ['203.0.113.', IN_203_0_113],
  ['198.51.100.', []],
];

const REFUSED = [
  '',
  ' ',
  '.',
  '10..',
  '.10',
  '10..1',
  '256.',
  '10.256',
  '10.1.2.256',
  '10.1.2.3.',
  '10.1.2.3.4',
  '010.1',
  '-1.',
  '1e1.',
  '0x0a.',
  '10.*',
  '10.1.2.x',
  '10 .1',
  '10/8',
  '10.1/16',
  '10.1.2.3/',
  '10.1.2.3/33',
  '10.1.2.3/8/8',
  '10.1.2.3/+8',
  '2001:db8',
  '2001:db8:',
  '2001:db8::1/129',
  '2001:db8::1/064',
  'fe80::1%eth0',
  '[2001:db8::1]',
  '10.1.2.3,10.1.2.4',
  "10.'--",
  'localhost',
  '1'.repeat(46),
];

interface Page {
  items: { id: string; ipAddress: string | null; hospitalId: string | null }[];
  hasMore: boolean;
  nextCursor?: string;
  pivot?: { byCategory: Record<string, number>; bySeverity: Record<string, number> };
}

let harness: AuthHarness;
let hospitalA = '';
let hospitalB = '';
let adminA = '';
let platform = '';

const list = (token: string, params: Record<string, string>) =>
  request(harness.server).get(EVENTS).query({ incidentRef: TAG, ...params }).set(as(token));
const exportJson = (token: string, params: Record<string, string>) =>
  request(harness.server)
    .post(`${EVENTS}/export`)
    .query({ incidentRef: TAG, format: 'json', ...params })
    .set(as(token));

const addresses = (items: Page['items']) => items.map((event) => event.ipAddress).sort();
const pivotOf = (count: number) =>
  count === 0
    ? { byCategory: {}, bySeverity: {} }
    : { byCategory: { security: count }, bySeverity: { warning: count } };

beforeAll(async () => {
  harness = await createAuthHarness('audit-ip-filter');
  hospitalA = await fixtureHospital(harness.prisma, 'auditipa');
  hospitalB = await fixtureHospital(harness.prisma, 'auditipb');
  adminA = (await seedAdminToken(harness, 'audit-ip-a', { hospitalId: hospitalA })).token;
  platform = (await seedAdminToken(harness, 'audit-ip-platform', { platform: true })).token;

  // The last row has no address, so no `ip` filter may return it.
  for (const hospitalId of [hospitalA, hospitalB]) {
    for (const ipAddress of [...STORED, null]) {
      await harness.prisma.auditEvent.create({
        data: {
          category: 'SECURITY',
          severity: 'WARNING',
          eventType: 'test.seed',
          summary: 'Synthetic event with an address',
          incidentRef: TAG,
          ipAddress,
          hospitalId,
        },
      });
    }
  }
}, 120_000);

afterAll(async () => {
  if (harness === undefined) return;
  await harness.prisma.auditEvent.deleteMany({ where: { incidentRef: TAG } });
  await cleanupAdmins(harness);
  await harness.reset();
  await harness.close();
});

describe('the audit ledger’s ip filter', () => {
  it.each(MATCHES)('%j finds %j in the list, its pivot and the export', async (ip, expected) => {
    const both = [...expected, ...expected].sort();

    const response = await list(platform, { ip });
    expect(response.status, JSON.stringify(response.body)).toBe(200);
    const page = dataOf<Page>(response);
    expect(addresses(page.items)).toEqual(both);
    expect(page.pivot).toEqual(pivotOf(both.length));

    const file = await exportJson(platform, { ip });
    expect(file.status, file.text).toBe(200);
    expect(addresses((JSON.parse(file.text) as Page).items)).toEqual(both);
  });

  it.each(REFUSED)('refuses %j with 422 on the list and the export', async (ip) => {
    for (const response of [await list(platform, { ip }), await exportJson(platform, { ip })]) {
      expect(response.status).toBe(422);
      expect(errorBody(response).fieldErrors?.['ip']).toHaveLength(1);
    }
  });

  it('pages through a prefix without dropping or repeating an event, over one pivot', async () => {
    const items: Page['items'] = [];
    let cursor: string | undefined;
    do {
      const page = dataOf<Page>(
        await list(platform, {
          ip: '10.',
          pageSize: '5',
          pivot: 'true',
          ...(cursor === undefined ? {} : { cursor }),
        }).expect(200),
      );
      expect(page.pivot).toEqual(pivotOf(IN_10.length * 2));
      items.push(...page.items);
      cursor = page.nextCursor;
    } while (cursor !== undefined && items.length < 50);

    expect(addresses(items)).toEqual([...IN_10, ...IN_10].sort());
    expect(new Set(items.map((event) => event.id)).size).toBe(items.length);
  });

  it.each(MATCHES)('%j shows a Hospital Admin only its own hospital’s events', async (ip, expected) => {
    const page = dataOf<Page>(await list(adminA, { ip }).expect(200));
    expect(addresses(page.items)).toEqual([...expected].sort());
    expect(page.items.every((event) => event.hospitalId === hospitalA)).toBe(true);
    expect(page.pivot).toEqual(pivotOf(expected.length));
  });

  it('still refuses a Hospital Admin the export', async () => {
    expect((await exportJson(adminA, { ip: '10.' })).status).toBe(403);
  });
});
