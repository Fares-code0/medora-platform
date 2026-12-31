/**
 * The form checks of `app_rls.context_ok()` (migration
 * 20261231090100_context_ok_length_checks). The function used to check the
 * length of the key id, the expiry and the MAC inside one pattern each; now
 * the pattern checks the characters and a test beside it checks the length.
 * The rules did not change, and this file holds them there:
 *
 *  - the three length rules (key id = 16, expiry <= 12, MAC = 64) are in the
 *    installed function, and taking any one of them out is noticed;
 *  - the previous function and this one give the same answer on several
 *    hundred contexts, valid ones included, and both agree with a model of the
 *    rule written here;
 *  - the migration and its rollback change the text of that one function and
 *    nothing else about it, and the rollback restores the previous text.
 *
 * What the tests of the length rules can and cannot show: only the expiry rule
 * can be seen from outside, because a correctly signed longer expiry is
 * accepted without it. A key id or a MAC of another length is refused by the
 * steps after the form check as well, and no input is known that tells the two
 * cases apart. For those two the text of the function is what is checked; the
 * behaviour cases show the refusal, not which line refused.
 *
 * It runs in a database of its own: it replaces the function, retires keys
 * and executes the rollback file.
 */

import { createHash, createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { contextKeyId } from '../src/shared/database/tenant-context';

import { CLUSTER_ROLE_LOCK_TIMEOUT_MS } from './support/cluster-role-window';
import { closeThenDrop, createIsolatedDatabase, type IsolatedDatabase } from './support/isolated-database';
import { applyRoleStatement, dropTestRole, withRoleProvisioningLock } from './support/role-provisioning-lock';

const SHARED_URL = process.env['DATABASE_URL'] ?? '';
const PRISMA = join(__dirname, '../prisma');
const ROLE = 'medora_ctx_lengths_e2e';
const MIGRATION = '20261231090100_context_ok_length_checks';

const migrationFile = (name: string) => readFileSync(join(PRISMA, 'migrations', name, 'migration.sql'), 'utf8');
const MIGRATION_SQL = migrationFile(MIGRATION);
const ROLLBACK_SQL = readFileSync(join(PRISMA, 'rollbacks', `${MIGRATION}.down.sql`), 'utf8');

/** The one statement in `sql` that creates the function, without the transaction around it. */
function createStatement(sql: string): string {
  const found = sql.match(/^CREATE OR REPLACE FUNCTION app_rls\.context_ok\(\)[\s\S]*?^\$fn\$;$/gm) ?? [];
  if (found.length !== 1) throw new Error(`expected one definition of app_rls.context_ok(), found ${String(found.length)}`);
  return found[0];
}
const bodyOf = (statement: string) => statement.slice(statement.indexOf('$fn$') + 4, statement.lastIndexOf('$fn$'));
const md5 = (text: string) => createHash('md5').update(text, 'utf8').digest('hex');

const PREVIOUS = createStatement(migrationFile('20261205190000_signed_tenant_context'));
const CURRENT = createStatement(MIGRATION_SQL);

/** The three length rules, as they stand in the function. */
const LENGTH_RULES = {
  'key id = 16': ' OR octet_length(v_parts[2]) <> 16',
  'expiry <= 12': ' OR octet_length(v_parts[3]) > 12',
  'MAC = 64': ' OR octet_length(v_parts[4]) <> 64',
} as const;
type LengthRule = keyof typeof LENGTH_RULES;
const RULES = Object.keys(LENGTH_RULES) as LengthRule[];

/** The whole form check, so that no part of it can be loosened beside the lengths. */
const FORM_CHECK = `
  IF COALESCE(array_length(v_parts, 1), 0) <> 4 OR v_parts[1] <> 'v1'
     OR v_parts[2] !~ '^[0-9a-f]+$' OR octet_length(v_parts[2]) <> 16 OR v_parts[3] !~ '^[0-9]+$' OR octet_length(v_parts[3]) > 12
     OR v_parts[4] !~ '^[0-9a-f]+$' OR octet_length(v_parts[4]) <> 64 THEN
    RETURN false;
  END IF;
`;

function without(rule: LengthRule): string {
  const mutant = CURRENT.replace(LENGTH_RULES[rule], '');
  if (mutant.length !== CURRENT.length - LENGTH_RULES[rule].length) throw new Error(`rule not found: ${rule}`);
  return mutant;
}

// ── Keys, contexts and signatures ─────────────────────────────────────────

const keyFor = (label: string) => createHash('sha256').update(`medora context length test: ${label}`).digest();
const KEY = keyFor('active');
const SECOND = keyFor('second active');
const RETIRED = keyFor('retired');
const UNKNOWN = keyFor('never installed');
const KID = contextKeyId(KEY);

/** scope, hospital, user, patient, registering patient. */
type Settings = readonly [string, string, string, string, string];
const U = (n: number) => `${String(n).repeat(8)}-1111-4111-8111-111111111111`;
const NOTHING: Settings = ['', '', '', '', ''];
const HOSPITAL: Settings = ['hospital', U(1), U(2), '', ''];
const CONTEXTS: Readonly<Record<string, Settings>> = {
  hospital: HOSPITAL,
  patient: ['patient', '', U(3), U(4), ''],
  system: ['system', '', '', '', ''],
  self: ['self', '', U(2), '', ''],
  registering: ['self', '', U(2), '', 'PT-LENGTH-1'],
  'text that is not ASCII': ['hospital', U(1), U(2), '', 'é٣🙂 \n.\'"'],
  'very long': ['hospital', U(1), U(2), '', 'x'.repeat(50_000)],
};

interface Parts {
  readonly version?: string;
  readonly keyId?: string;
  readonly expiry?: string;
  readonly mac?: (mac: string) => string;
}
/** A signature that is right for exactly the parts it carries, however malformed; `mac` then alters the MAC. */
function sign(settings: Settings, now: number, parts: Parts = {}, key: Buffer = KEY): string {
  const head = [parts.version ?? 'v1', parts.keyId ?? contextKeyId(key), parts.expiry ?? String(now + 300)];
  const mac = createHmac('sha256', key).update(['v1', ...head.slice(1), ...settings].join('\x1f'), 'utf8').digest('hex');
  return [...head, (parts.mac ?? ((m) => m))(mac)].join('.');
}

interface Case {
  readonly name: string;
  readonly settings: Settings;
  readonly sig: string;
}

const LENGTHS = [0, 1, 15, 16, 17, 63, 64, 65, 1_000, 100_000];

/** Several hundred contexts, the same ones at every run apart from the time they are signed for. */
function cases(now: number): Case[] {
  const list: Case[] = [];
  const add = (name: string, sig: string, settings: Settings = HOSPITAL) => list.push({ name, settings, sig });
  const soon = String(now + 300);

  for (const [name, settings] of Object.entries(CONTEXTS)) {
    const good = sign(settings, now);
    add(`${name}: valid`, good, settings);
    add(`${name}: valid, second key`, sign(settings, now, {}, SECOND), settings);
    add(`${name}: retired key`, sign(settings, now, {}, RETIRED), settings);
    add(`${name}: unknown key`, sign(settings, now, {}, UNKNOWN), settings);
    add(`${name}: MAC of another key`, sign(settings, now, { keyId: KID }, SECOND), settings);
    add(`${name}: MAC of an unknown key`, sign(settings, now, { keyId: KID }, UNKNOWN), settings);
    add(`${name}: no signature`, '', settings);
    for (const field of settings.keys()) {
      for (const [how, value] of [['emptied', ''], ['another value', U(9)], ['system', 'system']] as const) {
        const changed = settings.map((old, i) => (i === field ? value : old)) as unknown as Settings;
        if (changed[field] !== settings[field]) add(`${name}: setting ${String(field)} ${how} after signing`, good, changed);
      }
    }
  }
  add('no context, no signature', '', NOTHING);
  add('no context, a signature of nothing', sign(NOTHING, now), NOTHING);
  add('no context, a malformed signature', 'v1.x.y.z', NOTHING);

  /** Characters around and inside a part that is otherwise right. */
  const dressed = (part: string): [string, string][] => [
    ['newline after', `${part}\n`],
    ['newline before', `\n${part}`],
    ['newline inside', `${part.slice(0, 4)}\n${part.slice(5)}`],
    ['carriage return after', `${part}\r`],
    ['space after', `${part} `],
    ['space before', ` ${part}`],
    ['space for the last character', `${part.slice(0, -1)} `],
    ['newline for the last character', `${part.slice(0, -1)}\n`],
    ['Arabic digit for the last character', `${part.slice(0, -1)}٣`],
    ['full-width digit for the last character', `${part.slice(0, -1)}１`],
    ['same number of bytes, not of characters', `${part.slice(0, -2)}é`],
    ['letter outside the alphabet', `${part.slice(0, -1)}g`],
    ['upper case', part.toUpperCase()],
    ['one upper-case letter', `${part.slice(0, -1)}A`],
    ['minus before', `-${part}`],
    ['plus before', `+${part}`],
  ];
  const id = KID.repeat(7_000);
  for (const n of LENGTHS) add(`key id of ${String(n)}`, sign(HOSPITAL, now, { keyId: id.slice(0, n) }));
  for (const [how, value] of dressed(KID)) add(`key id: ${how}`, sign(HOSPITAL, now, { keyId: value }));

  for (const n of [10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 40, 63, 64, 65, 1_000, 100_000]) {
    add(`expiry of ${String(n)} digits, right time`, sign(HOSPITAL, now, { expiry: soon.padStart(n, '0') }));
    add(`expiry of ${String(n)} nines`, sign(HOSPITAL, now, { expiry: '9'.repeat(n) }));
  }
  for (const value of ['', '0', '1', '000000000000', soon.slice(0, 9), `${soon}0`, `${soon},0`, `${soon}e0`, '1e9', '0x7fffffff', 'infinity', 'now']) {
    add(`expiry '${value}'`, sign(HOSPITAL, now, { expiry: value }));
  }
  for (const [how, value] of dressed(soon)) add(`expiry: ${how}`, sign(HOSPITAL, now, { expiry: value }));

  for (const n of LENGTHS) add(`MAC of ${String(n)}`, sign(HOSPITAL, now, { mac: (m) => m.repeat(Math.ceil(n / 64)).slice(0, n) }));
  for (const at of [0, 31, 63]) {
    add(`MAC with character ${String(at)} changed`, sign(HOSPITAL, now, { mac: (m) => m.slice(0, at) + (m[at] === '0' ? '1' : '0') + m.slice(at + 1) }));
  }
  dressed(KID.repeat(4)).forEach(([how], i) => add(`MAC: ${how}`, sign(HOSPITAL, now, { mac: (m) => dressed(m)[i]![1] })));

  const good = sign(HOSPITAL, now);
  for (let n = 1; n <= 3; n += 1) add(`${String(n)} part(s)`, good.split('.').slice(0, n).join('.'));
  for (const [how, value] of [
    ['five parts', `${good}.x`], ['an empty fifth part', `${good}.`], ['an empty first part', `.${good}`],
    ['only points', '...'], ['one point', '.'], ['two signatures', `${good}.${good}`], ['commas', good.replaceAll('.', ',')],
    ['newline after', `${good}\n`], ['newline before', `\n${good}`], ['a space', ' '],
  ] as const) add(`signature: ${how}`, value);
  for (const version of ['', 'v', 'v0', 'v2', 'V1', 'v01', 'v1 ', ' v1', 'v1\n', 'v１', '1', 'v1v1']) {
    add(`version '${version}'`, sign(HOSPITAL, now, { version }));
  }

  // Every combination of a few forms, each signed for exactly what it carries.
  for (const keyId of [KID, KID.slice(1), `${KID}0`, KID.toUpperCase(), '0123456789abcdef', '']) {
    for (const expiry of [soon, soon.padStart(12, '0'), soon.padStart(13, '0'), String(now - 60), `${soon}\n`, '']) {
      for (const [how, mac] of [
        ['right', (m: string) => m], ['63', (m: string) => m.slice(1)], ['65', (m: string) => `${m}0`],
        ['upper case', (m: string) => m.toUpperCase()], ['none', () => ''],
      ] as const) add(`key id '${keyId}', expiry '${expiry}', MAC ${how}`, sign(HOSPITAL, now, { keyId, expiry, mac }));
    }
  }

  // Around both ends of the accepted time, second by second: the statement runs a moment after `now` was read.
  for (let s = -5; s <= 40; s += 1) {
    add(`expires at now${s < 0 ? '' : '+'}${String(s)}`, sign(HOSPITAL, now, { expiry: String(now + s) }));
    add(`expires at now+900+${String(s)}`, sign(HOSPITAL, now, { expiry: String(now + 900 + s) }));
  }
  for (const s of [-1_000_000, -86_400, 1_200, 86_400, 1_000_000]) {
    add(`expires ${String(s)} s from now`, sign(HOSPITAL, now, { expiry: String(now + s) }));
  }
  return list;
}

/** The rule, written a second time: what the answer must be at database time `at` with `active` keys installed. */
function model({ settings, sig }: Case, at: number, active: readonly Buffer[]): boolean {
  if (settings.every((value) => value === '')) return true;
  const parts = sig.split('.');
  if (parts.length !== 4) return false;
  const [version, keyId, expiry, mac] = parts as [string, string, string, string];
  if (version !== 'v1' || !/^[0-9a-f]{16}$/.test(keyId) || !/^[0-9]{1,12}$/.test(expiry) || !/^[0-9a-f]{64}$/.test(mac)) return false;
  if (Number(expiry) < at || Number(expiry) > at + 900) return false;
  const key = active.find((candidate) => contextKeyId(candidate) === keyId);
  return key !== undefined && sign(settings, 0, { keyId, expiry }, key) === sig;
}

// ── The database ──────────────────────────────────────────────────────────

let isolated: IsolatedDatabase | undefined;
let owner: Client;

beforeAll(async () => {
  isolated = await createIsolatedDatabase(SHARED_URL, 'ctxlen');
  owner = new Client({ connectionString: isolated.url });
  await owner.connect();
  const ownerRole = (await owner.query<{ r: string }>('SELECT current_user AS r')).rows[0]!.r;
  const template = readFileSync(join(PRISMA, 'roles/provision-runtime-role.sql'), 'utf8')
    .replaceAll('__RUNTIME_ROLE__', ROLE)
    .replaceAll('__OWNER_ROLE__', ownerRole);
  await withRoleProvisioningLock(owner, () => applyRoleStatement(owner, template));
  for (const key of [KEY, SECOND, RETIRED]) await owner.query('SELECT app_rls_private.install_context_key($1)', [key]);
  await owner.query('SELECT app_rls_private.retire_context_key($1)', [contextKeyId(RETIRED)]);
}, 300_000);

afterAll(async () => {
  try {
    if (isolated !== undefined) await withRoleProvisioningLock(owner, () => dropTestRole(owner, ROLE));
  } finally {
    await closeThenDrop(owner, isolated);
  }
}, CLUSTER_ROLE_LOCK_TIMEOUT_MS + 60_000);

/** Runs `work` in a transaction that is always rolled back. */
async function undone<T>(client: Client, work: () => Promise<T>): Promise<T> {
  await client.query('BEGIN');
  try {
    return await work();
  } finally {
    await client.query('ROLLBACK');
  }
}

const dbNow = async () => Number((await owner.query<{ t: string }>('SELECT extract(epoch FROM statement_timestamp())::bigint AS t')).rows[0]!.t);

/** Asks the function, as the restricted role, about every case in `test.cases`: 'true', 'false' or an SQLSTATE each. */
const ask = (slot: number) => `
  SET LOCAL ROLE ${ROLE};
  DO $ask$
  DECLARE c jsonb; answer text; answers text[] := '{}';
  BEGIN
    FOR c IN SELECT value FROM jsonb_array_elements(current_setting('test.cases')::jsonb) LOOP
      PERFORM set_config('app.scope', c->>0, true), set_config('app.hospital_id', c->>1, true), set_config('app.user_id', c->>2, true),
              set_config('app.patient_id', c->>3, true), set_config('app.registering_patient', c->>4, true), set_config('app.ctx_sig', c->>5, true);
      BEGIN
        answer := app_rls.context_ok()::text;
      EXCEPTION WHEN OTHERS THEN
        answer := SQLSTATE;
      END;
      answers := answers || answer;
    END LOOP;
    PERFORM set_config('test.answers_${String(slot)}', array_to_string(answers, ' '), true),
            set_config('test.time_${String(slot)}', extract(epoch FROM statement_timestamp())::bigint::text, true);
  END $ask$;
  RESET ROLE;`;

/**
 * What each version of the function answers to `list`. The versions replace one
 * another inside one transaction that is rolled back, and all of it is one
 * message to the server, so every version sees the same `statement_timestamp()`.
 */
async function answersOf(versions: readonly string[], list: readonly Case[], keys = ''): Promise<{ at: number; answers: string[][] }> {
  return undone(owner, async () => {
    if (keys !== '') await owner.query(keys);
    await owner.query("SELECT set_config('test.cases', $1, true)", [JSON.stringify(list.map((c) => [...c.settings, c.sig]))]);
    await owner.query(versions.map((version, slot) => `${version}\n${ask(slot)}`).join('\n'));
    const read = async (name: string) => (await owner.query<{ v: string }>('SELECT current_setting($1) AS v', [name])).rows[0]!.v;
    const answers: string[][] = [];
    const times = new Set<string>();
    for (const slot of versions.keys()) {
      answers.push((await read(`test.answers_${String(slot)}`)).split(' '));
      times.add(await read(`test.time_${String(slot)}`));
    }
    expect(times.size).toBe(1);
    for (const list_ of answers) expect(list_).toHaveLength(list.length);
    return { at: Number([...times][0]), answers };
  });
}

interface FunctionRow {
  readonly def: string;
  readonly src: string;
  readonly rest: Record<string, unknown>;
}
async function installed(): Promise<FunctionRow> {
  const { rows } = await owner.query<FunctionRow>(
    `SELECT pg_get_functiondef(p.oid) AS def, p.prosrc AS src, to_jsonb(p) - 'prosrc' AS rest
       FROM pg_proc p WHERE p.oid = 'app_rls.context_ok()'::regprocedure`,
  );
  return rows[0]!;
}

// ── Tests ─────────────────────────────────────────────────────────────────

describe('the installed function', () => {
  it('is the text of the migration, with the whole form check in it', async () => {
    const { src } = await installed();
    expect(src).toBe(bodyOf(CURRENT));
    expect(md5(src)).toBe('73c2cc0bc9e8faabc4c1f1d3aa1a801d');
    expect(src).toContain(FORM_CHECK);
  });

  it('differs from the previous text in the form check only', () => {
    const previousCheck = `
  IF COALESCE(array_length(v_parts, 1), 0) <> 4 OR v_parts[1] <> 'v1'
     OR v_parts[2] !~ '^[0-9a-f]{16}$' OR v_parts[3] !~ '^[0-9]{1,12}$' OR v_parts[4] !~ '^[0-9a-f]{64}$' THEN
    RETURN false;
  END IF;
`;
    expect(PREVIOUS.split(previousCheck)).toHaveLength(2);
    expect(CURRENT).toBe(PREVIOUS.split(previousCheck).join(FORM_CHECK));
  });

  it('keeps its owner rights, volatility, search path and grants', async () => {
    const facts = await owner.query(
      `SELECT p.prosecdef, p.provolatile::text, p.proconfig, p.proowner = c.relowner AS same_owner_as_the_key,
              has_function_privilege($1, p.oid, 'EXECUTE') AS runtime,
              EXISTS (SELECT 1 FROM aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a WHERE a.grantee = 0) AS public
         FROM pg_proc p, pg_class c
        WHERE p.oid = 'app_rls.context_ok()'::regprocedure AND c.oid = 'app_rls_private.context_key'::regclass`,
      [ROLE],
    );
    expect(facts.rows).toEqual([
      { prosecdef: true, provolatile: 's', proconfig: ['search_path=pg_catalog, pg_temp'], same_owner_as_the_key: true, runtime: true, public: false },
    ]);
  });
});

describe('each length rule', () => {
  it.each(RULES)('%s: is in the function, and is missed when it is taken out', async (rule) => {
    const others = RULES.filter((other) => other !== rule);
    const intact = (await installed()).src;
    expect(intact).toContain(LENGTH_RULES[rule]);

    const changed = await undone(owner, async () => {
      await owner.query(without(rule));
      return (await installed()).src;
    });
    expect(changed).not.toContain(LENGTH_RULES[rule]);
    expect(changed).not.toContain(FORM_CHECK);
    for (const other of others) expect(changed).toContain(LENGTH_RULES[other]);
    expect((await installed()).src).toBe(intact);
  });

  const only = (sigs: readonly string[]): Case[] => sigs.map((sig) => ({ name: sig, settings: HOSPITAL, sig }));

  it('key id = 16: a signed context with a shorter or longer key id is refused', async () => {
    const now = await dbNow();
    const list = only([KID, KID.slice(0, 15), KID.slice(0, 1), `${KID}0`, KID + KID].map((keyId) => sign(HOSPITAL, now, { keyId })));
    expect((await answersOf([CURRENT], list)).answers).toEqual([['true', 'false', 'false', 'false', 'false']]);
  });

  it('expiry <= 12: a signed context with 13 digits or more is refused, and without the rule it is not', async () => {
    const now = await dbNow();
    const list = only([12, 13, 40].map((n) => sign(HOSPITAL, now, { expiry: String(now + 300).padStart(n, '0') })));
    list.push(...only([sign(HOSPITAL, now, { expiry: '9'.repeat(19) })]));
    expect((await answersOf([CURRENT, without('expiry <= 12')], list)).answers).toEqual([
      ['true', 'false', 'false', 'false'],
      ['true', 'true', 'true', '22003'],
    ]);
  });

  it('MAC = 64: a signed context with a shorter or longer MAC is refused', async () => {
    const now = await dbNow();
    const macs = [(m: string) => m, (m: string) => m.slice(0, 63), (m: string) => m.slice(1), (m: string) => `${m}0`, (m: string) => m + m];
    const list = only(macs.map((mac) => sign(HOSPITAL, now, { mac })));
    expect((await answersOf([CURRENT], list)).answers).toEqual([['true', 'false', 'false', 'false', 'false']]);
  });
});

describe('the previous function and this one', () => {
  const KEY_STATES = [
    { state: 'two active keys and a retired one', sql: '', active: [KEY, SECOND], enforced: true },
    { state: 'the first key retired', sql: `SELECT app_rls_private.retire_context_key('${KID}')`, active: [SECOND], enforced: true },
    { state: 'every key retired', sql: 'UPDATE app_rls_private.context_key SET retired_at = now()', active: [], enforced: true },
    { state: 'no key installed', sql: 'DELETE FROM app_rls_private.context_key', active: [], enforced: false },
  ] as const;

  it.each(KEY_STATES)('answer alike with $state', async ({ sql, active, enforced }) => {
    const now = await dbNow();
    const list = cases(now);
    expect(list.length).toBeGreaterThan(400);
    expect(new Set(list.map((c) => c.name)).size).toBe(list.length);

    const { at, answers } = await answersOf([PREVIOUS, CURRENT], list, sql);
    const [previous, current] = answers as [string[], string[]];
    const named = (keep: (index: number) => boolean) => list.filter((_, i) => keep(i)).map((c) => c.name);

    // The rule that matters most, on its own: nothing is accepted that was refused.
    expect(named((i) => current[i] === 'true' && previous[i] !== 'true')).toEqual([]);
    expect(named((i) => current[i] !== previous[i])).toEqual([]);

    // Both are right, not only alike.
    const expected = list.map((c) => String(!enforced || model(c, at, active)));
    expect(named((i) => current[i] !== expected[i])).toEqual([]);

    // A comparison that only ever sees refusals proves nothing.
    const accepted = named((i) => current[i] === 'true');
    const refused = named((i) => current[i] === 'false');
    expect(refused.length).toBeGreaterThan(enforced ? 300 : -1);
    if (!enforced) expect(accepted).toHaveLength(list.length);
    if (active.length === 2) {
      for (const name of Object.keys(CONTEXTS)) expect(accepted).toEqual(expect.arrayContaining([`${name}: valid`, `${name}: valid, second key`]));
      for (const n of [10, 11, 12]) expect(accepted).toContain(`expiry of ${String(n)} digits, right time`);
      // Both ends of the accepted time were really crossed.
      expect(at - now).toBeLessThan(40);
      const s = at - now;
      const name = (offset: number) => `now${offset < 0 ? '' : '+'}${String(offset)}`;
      expect(accepted).toEqual(expect.arrayContaining([`expires at ${name(s)}`, `expires at now+900+${String(s)}`]));
      expect(refused).toEqual(expect.arrayContaining([`expires at ${name(s - 1)}`, `expires at now+900+${String(s + 1)}`]));
    }
  }, 60_000);

  it('answer true when no setting was ever made on the connection', async () => {
    const fresh = new Client({ connectionString: isolated!.url });
    await fresh.connect();
    try {
      for (const version of [PREVIOUS, CURRENT]) {
        await undone(fresh, async () => {
          await fresh.query(`${version} SET LOCAL ROLE ${ROLE};`);
          expect((await fresh.query("SELECT current_setting('app.scope', true) AS s, app_rls.context_ok() AS ok")).rows).toEqual([{ s: null, ok: true }]);
        });
      }
    } finally {
      await fresh.end();
    }
  });
});

/** The server refuses such bytes in a statement and in a parameter, so a query cannot give them to the function. */
describe('a context with bytes that are not valid UTF-8', () => {
  const CUT = Buffer.from([0xc3]);

  it('is refused by the server in a parameter', async () => {
    const sig = Buffer.concat([Buffer.from(sign(HOSPITAL, await dbNow())), CUT]);
    await expect(owner.query("SELECT set_config('app.ctx_sig', $1, true)", [sig])).rejects.toMatchObject({ code: '22021' });
  });
});

describe('installing and rolling back', () => {
  it('the rollback file restores the previous text exactly, and the migration applies again', async () => {
    const before = await installed();
    await owner.query(ROLLBACK_SQL);
    try {
      const restored = await installed();
      expect(restored.src).toBe(bodyOf(PREVIOUS));
      expect(md5(restored.def)).toBe('cd84021635aec312e6142fa062cdb20e');
      // Owner, grants, volatility, SECURITY DEFINER, search path, cost: the whole catalogue row but the text.
      expect(restored.rest).toEqual(before.rest);
    } finally {
      await owner.query(MIGRATION_SQL);
    }
    expect(await installed()).toEqual(before);
    expect(md5(before.def)).toBe('0efeb08c57e28c53d142054874340e3e');
  });
});
