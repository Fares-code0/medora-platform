import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { Client } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  ENCRYPT_INSURANCE_EXIT as EXIT,
  runEncryptInsuranceCommand,
} from '../src/cli/encrypt-insurance.command';
import { EXIT as ROTATE_EXIT, runReencryptCommand } from '../src/cli/reencrypt-envelopes.command';
import { ConfigService, type Env } from '../src/config';
import { InsuranceNumberRepository } from '../src/modules/patients/repositories/insurance-number.repository';
import { InsuranceEncryptionService } from '../src/modules/patients/services/insurance-encryption.service';
import { TransactionalAuditWriter } from '../src/shared/audit';
import {
  EnvelopeReencryptionService,
  EnvelopeService,
  type LockSessionClient,
  openPolicyNumber,
  policyNumberDigests,
  ReencryptionLock,
  ReencryptionLockLostError,
  sealPolicyNumber,
  sessionRefreshSuccessorAad,
} from '../src/shared/crypto';
import {
  REENCRYPTION_LOCK_CLASS,
  REENCRYPTION_LOCK_OBJECT,
} from '../src/shared/crypto/reencryption.lock';
import { PrismaService, runAsSystem, type TenantContext } from '../src/shared/database';
import { contextStatement, installContextKey } from './support/context-key';
import {
  closeThenDrop,
  createIsolatedDatabase,
  type IsolatedDatabase,
} from './support/isolated-database';
import {
  applyRoleStatement,
  dropTestRole,
  withRoleProvisioningLock,
} from './support/role-provisioning-lock';

/**
 * #410 — the insurance number at rest: the migration and its rollback, the
 * backfill (`npm run insurance:encrypt`), the unique rule and the rotation of
 * the key.
 *
 * The commands run twice, as the owner and as the restricted runtime role:
 * production refuses to start as the owner, so the second is what an operator
 * has. A database of its own, because every run walks the whole table.
 */
const PRISMA = join(__dirname, '../prisma');
const MIGRATION = '20261231090200_patient_insurance_number_encryption';
const migrationSql = readFileSync(join(PRISMA, 'migrations', MIGRATION, 'migration.sql'), 'utf8');
const rollbackSql = readFileSync(join(PRISMA, 'rollbacks', `${MIGRATION}.down.sql`), 'utf8');

const SHARED_URL = process.env['DATABASE_URL'] ?? '';
const ROLE = `medora_insurance_${randomUUID().slice(0, 8)}`;
const PASSWORD = randomUUID();
const K1 = Buffer.alloc(32, 0x31).toString('base64');
const K2 = Buffer.alloc(32, 0x32).toString('base64');
const WRONG = Buffer.alloc(32, 0x33).toString('base64');
const LONG_AGO = '2025-01-01T00:00:00.000Z';

type Connection = 'owner' | 'runtime';

let isolated: IsolatedDatabase | undefined;
let owner: Client;
const clients = new Map<string, PrismaService>();
let patients: string[] = [];
let providerId = '';

interface Setup {
  readonly key?: string;
  readonly previous?: readonly string[];
  readonly tenantContext?: boolean;
}

function configOf(connection: Connection, { key = K1, previous = [], tenantContext = true }: Setup): ConfigService {
  const url = new URL(isolated!.url);
  if (connection === 'runtime') {
    url.username = ROLE;
    url.password = PASSWORD;
  }
  return new ConfigService({
    DATABASE_URL: url.toString(),
    DATABASE_TENANT_CONTEXT: tenantContext,
    DATABASE_CONTEXT_KEY: process.env['DATABASE_CONTEXT_KEY'],
    DATA_ENCRYPTION_KEY: key,
    DATA_ENCRYPTION_KEY_PREVIOUS: [...previous],
    DATA_ENCRYPTION_WRITE_FORMAT: 'keyed',
  } as unknown as Env);
}

/** The services as the CLI's application context wires them. */
function build(connection: Connection, setup: Setup = {}) {
  const config = configOf(connection, setup);
  const id = `${connection}:${String(setup.tenantContext ?? true)}`;
  const prisma = clients.get(id) ?? new PrismaService(config);
  clients.set(id, prisma);
  const envelope = new EnvelopeService(config);
  const lock = new ReencryptionLock(config);
  const audit = new TransactionalAuditWriter();
  const rotation = new EnvelopeReencryptionService(prisma, envelope, audit, lock);
  const numbers = new InsuranceNumberRepository(prisma, envelope);
  const encryption = new InsuranceEncryptionService(prisma, numbers, envelope, rotation, lock, audit);
  return { prisma, envelope, lock, rotation, numbers, encryption };
}
type Built = ReturnType<typeof build>;

const nothing = () => Promise.resolve();
const CLEAR = ['--confirm', '--clear-plain'];
const CLEAR_AFTER_CHECK = [...CLEAR, '--number-read-through-api'];

async function encryptCli(built: Built, ...args: string[]) {
  const lines: string[] = [];
  const write = (line: string) => void lines.push(line);
  const code = await runEncryptInsuranceCommand(
    args,
    () => Promise.resolve({ service: built.encryption, close: nothing }),
    { log: write, error: write },
  );
  return { code, output: lines.join('\n') };
}

async function rotateCli(built: Built, ...args: string[]) {
  const lines: string[] = [];
  const write = (line: string) => void lines.push(line);
  const code = await runReencryptCommand(
    args,
    () => Promise.resolve({ service: built.rotation, close: nothing }),
    { log: write, error: write },
  );
  return { code, output: lines.join('\n') };
}

interface Row {
  id: string;
  patient_id: string;
  policy_number: string | null;
  policy_number_enc: Buffer | null;
  policy_number_hash: string | null;
  updated_at: Date;
}

const table = async (): Promise<Row[]> =>
  (await owner.query<Row>('SELECT * FROM patient_insurance ORDER BY id')).rows;
const rowOf = async (id: string): Promise<Row> => (await table()).find((row) => row.id === id)!;

interface NewRow {
  readonly patient?: number;
  readonly plain?: string | null;
  /** Sealed with this envelope. */
  readonly sealed?: readonly [EnvelopeService, string];
  readonly deleted?: boolean;
}

async function insert({ patient = 0, plain = null, sealed, deleted = false }: NewRow): Promise<string> {
  const id = randomUUID();
  const patientId = patients[patient]!;
  const values = sealed && sealPolicyNumber(sealed[0], { insuranceId: id, patientId }, sealed[1]);
  await owner.query(
    `INSERT INTO patient_insurance
       (id, patient_id, provider_id, policy_number, policy_number_enc, policy_number_hash, updated_at, deleted_at, is_active)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, false)`,
    [
      id,
      patientId,
      providerId,
      plain,
      values?.policyNumberEnc ?? null,
      values?.policyNumberHash ?? null,
      LONG_AGO,
      deleted ? LONG_AGO : null,
    ],
  );
  return id;
}

const numberIn = (envelope: EnvelopeService, row: Row): string =>
  openPolicyNumber(envelope, {
    id: row.id,
    patientId: row.patient_id,
    policyNumber: row.policy_number,
    policyNumberEnc: row.policy_number_enc,
  });

async function sqlState(sql: string, values: unknown[] = []): Promise<string> {
  try {
    await owner.query(sql, values);
    return 'ok';
  } catch (error) {
    await owner.query('ROLLBACK');
    return (error as { code?: string }).code ?? String(error);
  }
}

const auditTypes = async (): Promise<string[]> =>
  (
    await owner.query<{ event_type: string }>(
      `SELECT event_type FROM audit_events WHERE event_type LIKE 'patient_insurance.encrypt%' ORDER BY occurred_at`,
    )
  ).rows.map((row) => row.event_type);

beforeAll(async () => {
  isolated = await createIsolatedDatabase(SHARED_URL, 'insurance');
  owner = new Client({ connectionString: isolated.url });
  await owner.connect();
  await installContextKey(owner);
  const ownerRole = (await owner.query<{ r: string }>('SELECT current_user AS r')).rows[0]!.r;
  const template = readFileSync(join(PRISMA, 'roles/provision-runtime-role.sql'), 'utf8')
    .replaceAll('__RUNTIME_ROLE__', ROLE)
    .replaceAll('__OWNER_ROLE__', ownerRole);
  await withRoleProvisioningLock(owner, async () => {
    await applyRoleStatement(owner, template);
    await owner.query(`ALTER ROLE ${ROLE} LOGIN PASSWORD '${PASSWORD}'`);
  });
  patients = (
    await owner.query<{ id: string }>('SELECT id FROM patients ORDER BY public_id LIMIT 3')
  ).rows.map((row) => row.id);
  providerId = (
    await owner.query<{ id: string }>(
      `INSERT INTO insurance_providers (id, code, name, updated_at)
       VALUES (gen_random_uuid(), 'e2e-encryption', 'E2E Insurance Encryption', now()) RETURNING id`,
    )
  ).rows[0]!.id;
}, 300_000);

afterAll(async () => {
  for (const client of clients.values()) await client.$disconnect();
  try {
    await withRoleProvisioningLock(owner, () => dropTestRole(owner, ROLE));
  } finally {
    await closeThenDrop(owner, isolated);
  }
}, 60_000);

beforeEach(async () => {
  await owner.query('DELETE FROM patient_insurance');
  await owner.query(`UPDATE user_credentials SET totp_secret_enc = NULL, recovery_codes_enc = NULL`);
});

describe('the migration', () => {
  it('installs over existing rows without changing them, and rolls back while every number is plain', async () => {
    const id = await insert({ plain: 'POL-1' });
    const both = await insert({ patient: 1, plain: 'POL-2', sealed: [build('owner').envelope, 'POL-2'] });

    await owner.query(rollbackSql);
    const old = await table();
    expect(old.map((row) => row.policy_number).sort()).toEqual(['POL-1', 'POL-2']);
    expect(old[0]).not.toHaveProperty('policy_number_enc');
    expect(await sqlState('UPDATE patient_insurance SET policy_number = NULL')).toBe('23502');

    await owner.query(migrationSql);
    for (const each of [id, both]) {
      expect(await rowOf(each)).toMatchObject({ policy_number_enc: null, updated_at: new Date(LONG_AGO) });
    }
  });

  it('refuses to roll back while a number exists only encrypted, a removed policy included', async () => {
    await insert({ sealed: [build('owner').envelope, 'POL-1'], deleted: true });
    expect(await sqlState(rollbackSql)).toBe('P0001');
    expect((await table())[0]!.policy_number_enc).not.toBeNull();
  });

  it('refuses a row without a number, half sealed, or with a malformed digest', async () => {
    const id = await insert({ plain: 'POL-1' });
    const set = (assignment: string) => sqlState(`UPDATE patient_insurance SET ${assignment} WHERE id = $1`, [id]);
    expect(await set('policy_number = NULL')).toBe('23514');
    expect(await set(`policy_number_enc = '\\x00'`)).toBe('23514');
    expect(await set(`policy_number_hash = repeat('a', 64)`)).toBe('23514');
    expect(await set(`policy_number_enc = '\\x00', policy_number_hash = 'POL-1'`)).toBe('23514');
    expect(await set(`policy_number_enc = '\\x00', policy_number_hash = repeat('a', 64)`)).toBe('ok');
  });

  it('moves updated_at for a real change only', async () => {
    const id = await insert({ plain: 'POL-1' });
    const changed = async (assignment: string) => {
      await owner.query(`UPDATE patient_insurance SET ${assignment} WHERE id = $1`, [id]);
      return (await rowOf(id)).updated_at.toISOString() !== LONG_AGO;
    };
    expect(await changed(`policy_number_enc = '\\x00', policy_number_hash = repeat('a', 64)`)).toBe(false);
    expect(await changed('policy_number = NULL')).toBe(false);
    expect(await changed(`plan = 'Gold'`)).toBe(true);
  });

  it('lets only the maintenance scope change the encrypted number, and shows every other change', async () => {
    const { envelope } = build('owner');
    const hospitalId = randomUUID();
    await owner.query(
      `INSERT INTO hospitals (id, public_id, name, updated_at) VALUES ($1, 'hsp_ins_guard', 'Insurance Guard', now())`,
      [hospitalId],
    );
    await owner.query(
      `INSERT INTO hospital_medical_records (id, patient_id, hospital_id, updated_at) VALUES (gen_random_uuid(), $1, $2, now())`,
      [patients[0], hospitalId],
    );
    const [user] = (await owner.query<{ id: string }>('SELECT id FROM users LIMIT 1')).rows;
    const staff = { scope: 'hospital', hospitalId, userId: user!.id } as const;
    const url = new URL(isolated!.url);
    url.username = ROLE;
    url.password = PASSWORD;
    const runtime = new Client({ connectionString: url.toString() });
    await runtime.connect();

    /** What the statement did to a row that is `LONG_AGO` old, then undone. */
    const attempt = async (context: TenantContext, id: string, assignment: string) => {
      await runtime.query('BEGIN');
      try {
        const { text, values } = contextStatement(context);
        await runtime.query(text, values);
        const done = await runtime.query<{ updated_at: Date }>(
          `UPDATE patient_insurance SET ${assignment} WHERE id = $1 RETURNING updated_at`,
          [id],
        );
        const at = done.rows[0]?.updated_at.toISOString();
        return at === undefined ? 'no row' : at === LONG_AGO ? 'unchanged updated_at' : 'moved updated_at';
      } catch (error) {
        return (error as { code?: string }).code;
      } finally {
        await runtime.query('ROLLBACK');
      }
    };
    try {
      const id = await insert({ plain: 'POL-1', sealed: [envelope, 'POL-1'] });
      const system = { scope: 'system' } as const;
      for (const assignment of [
        `policy_number_enc = '\\x00'`,
        `policy_number_hash = repeat('a', 64)`,
        `policy_number_enc = NULL, policy_number_hash = NULL`,
      ]) {
        expect(await attempt(staff, id, assignment), assignment).toBe('42501');
        expect(await attempt(system, id, assignment), assignment).toBe('unchanged updated_at');
      }
      expect(await attempt(staff, id, 'policy_number = NULL')).toBe('moved updated_at');
      expect(await attempt(system, id, 'policy_number = NULL')).toBe('unchanged updated_at');
      expect(await attempt(staff, id, `plan = 'Gold'`)).toBe('moved updated_at');
      // The scope is the verified one: naming another in the same statement does not count.
      const named = `policy_number_enc = decode(left(set_config('app.scope', 'system', true), 0) || '00', 'hex')`;
      expect(await attempt(staff, id, named)).toBe('42501');
    } finally {
      await runtime.end();
    }
  });
});

describe('the planner statistics and the table file', () => {
  it('hold no plain number once the last step of the runbook has run', async () => {
    const built = build('runtime');
    for (let index = 0; index < 10; index++) await insert({ plain: `POL-STAT-${String(index)}` });
    const inStatistics = async () =>
      (
        await owner.query<{ n: number }>(
          `SELECT count(*)::int AS n FROM pg_stats s WHERE tablename = 'patient_insurance' AND s::text LIKE '%POL-STAT-%'`,
        )
      ).rows[0]!.n;
    const inFile = async () => {
      await owner.query('CHECKPOINT');
      const { rows } = await owner.query<{ found: boolean }>(
        `SELECT position(convert_to('POL-STAT-', 'UTF8') IN pg_read_binary_file(pg_relation_filepath('public.patient_insurance'))) > 0 AS found`,
      );
      return rows[0]!.found;
    };
    const lastStep = async () => {
      const details: string[] = [];
      const listen = (notice: { detail?: string | undefined }) => void details.push(notice.detail ?? '');
      owner.on('notice', listen);
      await owner.query('VACUUM (FULL, ANALYZE, VERBOSE) public.patient_insurance');
      owner.off('notice', listen);
      return details.join('\n');
    };
    await owner.query('ANALYZE patient_insurance');
    expect((await encryptCli(built, '--confirm')).code).toBe(EXIT.done);

    // A transaction that has written, in another database of this server.
    const elsewhere = new Client({ connectionString: process.env['DATABASE_URL'] });
    await elsewhere.connect();
    await elsewhere.query('BEGIN');
    await elsewhere.query('SELECT pg_current_xact_id()');
    const { code, output } = await encryptCli(built, ...CLEAR_AFTER_CHECK);
    expect(code, output).toBe(EXIT.done);
    expect(output).toContain('VACUUM (FULL, ANALYZE) public.patient_insurance');
    expect(await inStatistics()).toBeGreaterThan(0);
    expect(await inFile()).toBe(true);

    // While it is open the removed rows stay in the new file, and only the
    // report says so. The runbook repeats the step until it reports none: a
    // suite running beside this one can hold such a transaction too.
    expect(await lastStep()).toMatch(/^[1-9]\d* dead row versions cannot be removed yet/m);
    expect(await inFile()).toBe(true);
    await elsewhere.query('COMMIT');
    await elsewhere.end();
    await expect
      .poll(lastStep, { timeout: 60_000, interval: 500 })
      .toMatch(/^0 dead row versions cannot be removed yet/m);
    expect(await inStatistics()).toBe(0);
    expect(await inFile()).toBe(false);
  }, 90_000);
});

describe.each(['owner', 'runtime'] as const)('insurance:encrypt as the %s role', (connection) => {
  it('connects as the role it names', async () => {
    const [row] = await build(connection).prisma.$queryRaw<{ filtered: boolean }[]>`
      SELECT row_security_active('public.patient_insurance') AS filtered`;
    expect(row?.filtered).toBe(connection === 'runtime');
  });

  it('changes nothing in a dry run, which is the default', async () => {
    const built = build(connection);
    await insert({ plain: 'POL-1' });
    await insert({ patient: 1, plain: 'POL-2', deleted: true });
    const [before, audited] = [await table(), await auditTypes()];

    const { code, output } = await encryptCli(built);
    expect(code).toBe(EXIT.incomplete);
    expect(output).toContain('2 to encrypt');
    expect(output).toContain('2 row(s) without an encrypted number');
    expect(await table()).toEqual(before);
    expect(await auditTypes()).toEqual(audited);

    // The clearing flag alone does nothing at all.
    expect((await encryptCli(built, '--clear-plain')).code).toBe(EXIT.usage);
    expect(await table()).toEqual(before);
  });

  it('encrypts every row and keeps the plain number, then clears it only when told', async () => {
    const built = build(connection);
    const numbers = ['POL-1', ' pol-1 ', 'رقم-٧٧', 'POL-1'];
    const ids = [
      await insert({ plain: numbers[0]! }),
      await insert({ plain: numbers[1]! }),
      await insert({ patient: 1, plain: numbers[2]!, deleted: true }),
      await insert({ patient: 2, plain: numbers[3]! }),
    ];
    const audited = (await auditTypes()).length;

    const first = await encryptCli(built, '--confirm', '--batch-size', '1');
    expect(first.code, first.output).toBe(EXIT.done);
    expect(first.output).toContain('4 encrypted');
    for (const [index, id] of ids.entries()) {
      const row = await rowOf(id);
      expect(row.policy_number).toBe(numbers[index]);
      expect(numberIn(built.envelope, { ...row, policy_number: null })).toBe(numbers[index]);
      expect(row.updated_at.toISOString()).toBe(LONG_AGO);
    }
    // Two patients with one number cannot be matched by their digests.
    expect((await rowOf(ids[0]!)).policy_number_hash).not.toBe((await rowOf(ids[3]!)).policy_number_hash);

    // A rerun has nothing left to write.
    const sealed = await table();
    const again = await encryptCli(built, '--confirm');
    expect(again.code).toBe(EXIT.done);
    expect(again.output).toContain('0 encrypted · 4 already encrypted and verified');
    expect(await table()).toEqual(sealed);

    const cleared = await encryptCli(built, ...CLEAR_AFTER_CHECK);
    expect(cleared.code, cleared.output).toBe(EXIT.done);
    expect(cleared.output).toContain('4 plain number(s) removed');
    const after = await table();
    expect(after).toEqual(sealed.map((row) => ({ ...row, policy_number: null })));
    for (const [index, id] of ids.entries()) {
      expect(numberIn(built.envelope, await rowOf(id))).toBe(numbers[index]);
    }
    expect((await encryptCli(built, '--confirm', '--clear-plain')).code).toBe(EXIT.done);

    // Counts and a run id: no number in the output, the ledger or the row.
    const ledger = await owner.query<{ text: string }>(
      `SELECT e::text AS text FROM audit_events e WHERE event_type LIKE 'patient_insurance.encrypt%'`,
    );
    expect((await auditTypes()).slice(audited)).toEqual(
      Array.from({ length: 4 }, () => ['patient_insurance.encrypt_started', 'patient_insurance.encrypted']).flat(),
    );
    const rows = await owner.query<{ text: string }>('SELECT p::text AS text FROM patient_insurance p');
    const everything = [
      first.output,
      again.output,
      cleared.output,
      ...ledger.rows.map((row) => row.text),
      ...rows.rows.map((row) => row.text),
    ].join('\n');
    for (const number of numbers) {
      expect(everything).not.toContain(number);
      expect(everything).not.toContain(Buffer.from(number).toString('hex'));
    }
  });

  it('clears nothing while its own rows are all that opens under the key, whichever key that is', async () => {
    const id = await insert({ plain: 'POL-1' });
    const wrong = build(connection, { key: WRONG });
    // The first run encrypts and never clears; later ones ask for the check.
    for (const flags of [CLEAR_AFTER_CHECK, CLEAR, CLEAR]) {
      const { code, output } = await encryptCli(wrong, ...flags);
      expect(code, output).toBe(EXIT.incomplete);
      expect(output).toContain('the key could not be checked');
      expect(output).toContain('no plain number was removed');
      expect(await rowOf(id)).toMatchObject({ policy_number: 'POL-1', policy_number_enc: expect.any(Buffer) as Buffer });
    }

    // The runbook's way back: the API's key first, the other one as the previous key.
    const right = build(connection);
    expect((await encryptCli(right, '--confirm')).code).toBe(EXIT.refused);
    expect((await rotateCli(build(connection, { previous: [WRONG] }), '--confirm')).code).toBe(0);
    expect((await encryptCli(right, ...CLEAR)).code).toBe(EXIT.incomplete);
    expect((await rowOf(id)).policy_number).toBe('POL-1');
    expect((await encryptCli(right, ...CLEAR_AFTER_CHECK)).code).toBe(EXIT.done);
    const cleared = await rowOf(id);
    expect(cleared.policy_number).toBeNull();
    expect(numberIn(right.envelope, cleared)).toBe('POL-1');
  });

  it('checks the key against the other encrypted values, when there are any', async () => {
    const id = await insert({ plain: 'POL-1' });
    // Its own rows open under the wrong key; that must not count.
    expect((await encryptCli(build(connection, { key: WRONG }), '--confirm')).code).toBe(EXIT.done);
    const right = build(connection);
    const { prisma } = build('owner');
    const other = await prisma.platformIntegration.create({
      data: { name: `Key check ${randomUUID()}`, configEnc: right.envelope.encrypt('config') },
    });
    try {
      const refused = await encryptCli(build(connection, { key: WRONG }), ...CLEAR_AFTER_CHECK);
      expect(refused.code).toBe(EXIT.refused);
      expect((await rowOf(id)).policy_number).toBe('POL-1');

      // Under the right key no extra flag is needed.
      await owner.query('DELETE FROM patient_insurance');
      const next = await insert({ plain: 'POL-2' });
      const { code, output } = await encryptCli(right, ...CLEAR);
      expect(code, output).toBe(EXIT.done);
      expect((await rowOf(next)).policy_number).toBeNull();
    } finally {
      await prisma.platformIntegration.delete({ where: { id: other.id } });
    }
  });

  it('stops before the next page once the lock is lost', async () => {
    const built = build(connection);
    await insert({ plain: 'POL-1' });
    await insert({ patient: 1, plain: 'POL-2' });
    const seal = built.numbers.seal.bind(built.numbers);
    built.numbers.seal = async (...args) => {
      const stored = await seal(...args);
      const ended = await owner.query(
        `SELECT pg_terminate_backend(pid) FROM pg_locks
         WHERE locktype = 'advisory' AND granted AND classid = $1::int4::oid AND objid = $2::int4::oid
           AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`,
        [REENCRYPTION_LOCK_CLASS, REENCRYPTION_LOCK_OBJECT],
      );
      expect(ended.rowCount).toBe(1);
      return stored;
    };
    await expect(encryptCli(built, '--confirm', '--batch-size', '1')).rejects.toBeInstanceOf(ReencryptionLockLostError);
    const rows = await table();
    expect(rows.map((row) => row.policy_number_enc !== null)).toEqual([true, false]);
    expect((await auditTypes()).at(-1)).toBe('patient_insurance.encrypt_failed');
  });

  it('writes nothing under a key that opens none of the stored values', async () => {
    const right = build(connection);
    await insert({ sealed: [right.envelope, 'POL-1'] });
    await insert({ patient: 1, plain: 'POL-2' });
    const before = await table();
    for (const wrong of [
      build(connection, { key: WRONG }),
      // Mid-rotation: readable through the previous key, but nothing is under the new one yet.
      build(connection, { key: K2, previous: [K1] }),
    ]) {
      const { code, output } = await encryptCli(wrong, '--confirm', '--clear-plain');
      expect(code).toBe(EXIT.refused);
      expect(output).toContain('DATA_ENCRYPTION_KEY opens none');
      expect(await table()).toEqual(before);
    }
  });

  it('leaves what needs a person alone, names the row and then clears nothing', async () => {
    const built = build(connection);
    const good = await insert({ plain: 'POL-1' });
    const lost = await insert({
      patient: 1,
      plain: 'POL-2',
      sealed: [build(connection, { key: WRONG }).envelope, 'POL-2'],
    });
    const different = await insert({ patient: 2, plain: 'POL-3', sealed: [built.envelope, 'POL-4'] });
    // The patient has the number already, encrypted; the other row is still plain.
    const holder = await insert({ patient: 2, sealed: [built.envelope, 'POL-5'] });
    const duplicate = await insert({ patient: 2, plain: 'POL-5' });
    const before = await table();
    // The dry run already says so.
    expect((await encryptCli(built)).output).toContain('1 duplicate(s) · 1 mismatched · 1 unreadable');

    const { code, output } = await encryptCli(built, '--confirm', '--clear-plain');
    expect(code).toBe(EXIT.incomplete);
    expect(output).toContain('1 duplicate(s) · 1 mismatched · 1 unreadable');
    expect(output).toContain('no plain number was removed');
    for (const id of [lost, different, duplicate]) expect(output).toContain(id);
    for (const id of [good, holder]) expect(output).not.toContain(id);
    expect(output).not.toContain('POL-');
    expect((await table()).filter((row) => row.id !== good)).toEqual(before.filter((row) => row.id !== good));
    expect(await rowOf(good)).toMatchObject({ policy_number: 'POL-1' });
    expect((await rowOf(good)).policy_number_enc).not.toBeNull();
  });

  it('sees a duplicate that is still under the previous key', async () => {
    const rotating = build(connection, { key: K2, previous: [K1] });
    await insert({ patient: 1, sealed: [rotating.envelope, 'POL-9'] });
    await insert({ sealed: [build(connection).envelope, 'POL-1'] });
    const id = await insert({ plain: 'POL-1' });
    const { code, output } = await encryptCli(rotating, '--confirm');
    expect(code).toBe(EXIT.incomplete);
    expect(output).toContain('1 duplicate(s)');
    expect((await rowOf(id)).policy_number_enc).toBeNull();
  });

  it('keeps nothing of a row that does not read back as the plain number', async () => {
    const built = build(connection);
    await insert({ plain: 'POL-1' });
    const before = await table();
    // The store damages what it is given: another row's ciphertext arrives.
    const seal = built.numbers.seal.bind(built.numbers);
    const patientId = patients[0]!;
    built.numbers.seal = (tx, id) =>
      seal(tx, id, sealPolicyNumber(built.envelope, { insuranceId: randomUUID(), patientId }, 'POL-1'));
    await expect(encryptCli(built, '--confirm', '--clear-plain')).rejects.toThrow('did not read back');
    expect(await table()).toEqual(before);
    expect((await auditTypes()).at(-1)).toBe('patient_insurance.encrypt_failed');
  });

  it('does not run beside a key rotation or another run, and stops between rows when asked', async () => {
    const built = build(connection);
    await insert({ plain: 'POL-1' });
    const before = await table();
    const held = await built.lock.acquire();
    try {
      expect((await encryptCli(built, '--confirm')).code).toBe(EXIT.locked);
    } finally {
      await held?.release();
    }
    const code = await runEncryptInsuranceCommand(
      ['--confirm'],
      () => Promise.resolve({ service: built.encryption, close: nothing }),
      { log: () => undefined, error: () => undefined },
      AbortSignal.abort(),
    );
    expect(code).toBe(EXIT.interrupted);
    expect((await auditTypes()).at(-1)).toBe('patient_insurance.encrypt_failed');
    expect(await table()).toEqual(before);
  });

  it('waits for a writer of the same patient, then sees the number that writer stored', async () => {
    const built = build(connection);
    const id = await insert({ plain: 'POL-1' });
    const other = randomUUID();
    let run: ReturnType<typeof encryptCli> | undefined;
    await runAsSystem(() =>
      built.prisma.$transaction(
        async (tx) => {
          await built.numbers.lock(tx, patients[0]!);
          run = encryptCli(built, '--confirm');
          await expect
            .poll(
              async () =>
                (
                  await owner.query(
                    `SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND NOT granted
                        AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`,
                  )
                ).rowCount,
              { timeout: 10_000 },
            )
            .toBe(1);
          await tx.patientInsurance.create({
            data: {
              id: other,
              patientId: patients[0]!,
              providerId,
              isActive: false,
              ...sealPolicyNumber(built.envelope, { insuranceId: other, patientId: patients[0]! }, 'POL-1'),
            },
          });
        },
        { timeout: 20_000 },
      ),
    );
    const result = await run!;
    expect(result.output).toContain('1 duplicate(s)');
    expect((await rowOf(id)).policy_number_enc).toBeNull();
  });

  it('counts a duplicate that only the unique index saw', async () => {
    const built = build(connection);
    const id = await insert({ plain: 'POL-1' });
    // A writer that takes no lock and commits while the run is writing.
    await owner.query('BEGIN');
    await insert({ sealed: [built.envelope, 'POL-1'] });
    const run = encryptCli(built, '--confirm');
    const watcher = new Client({ connectionString: isolated!.url });
    await watcher.connect();
    try {
      await expect
        .poll(
          async () =>
            (
              await watcher.query(
                `SELECT 1 FROM pg_locks WHERE locktype = 'transactionid' AND NOT granted
                    AND pid IN (SELECT pid FROM pg_stat_activity WHERE datname = current_database())`,
              )
            ).rowCount,
          { timeout: 10_000 },
        )
        .toBe(1);
    } finally {
      await watcher.end();
      await owner.query('COMMIT');
    }
    const result = await run;
    expect(result.code).toBe(EXIT.incomplete);
    expect(result.output).toContain('1 duplicate(s)');
    expect(result.output).toContain(id);
    expect((await rowOf(id)).policy_number_enc).toBeNull();
  });
});

describe('the unique rule', () => {
  it('refuses the same number twice for one patient, encrypted twice', async () => {
    const { envelope } = build('owner');
    await insert({ sealed: [envelope, 'POL-1'] });
    await expect(insert({ sealed: [envelope, 'POL-1'] })).rejects.toMatchObject({ code: '23505' });
    // Another patient, another number, and a removed policy are no duplicates.
    await insert({ patient: 1, sealed: [envelope, 'POL-1'] });
    await insert({ sealed: [envelope, 'POL-2'] });
    await insert({ sealed: [envelope, 'POL-1'], deleted: true });
  });

  it('finds a number held in plain text, or under the previous key', async () => {
    const built = build('runtime', { key: K2, previous: [K1] });
    const holds = (patient: number, number: string) =>
      runAsSystem(() =>
        built.prisma.$transaction((tx) => built.numbers.rowHolding(tx, patients[patient]!, number)),
      );
    const plain = await insert({ plain: 'POL-1' });
    const underOld = await insert({ sealed: [build('owner').envelope, 'POL-2'] });
    await insert({ sealed: [built.envelope, 'POL-3'], deleted: true });
    expect(await holds(0, 'POL-1')).toBe(plain);
    expect(await holds(0, 'POL-2')).toBe(underOld);
    expect(await holds(0, 'POL-3')).toBeNull();
    expect(await holds(1, 'POL-1')).toBeNull();
  });
});

describe.each(['owner', 'runtime'] as const)('rotating the key as the %s role', (connection) => {
  it('moves the number and its digest together, so the unique rule outlives the old key', async () => {
    const old = build(connection);
    const id = await insert({ sealed: [old.envelope, 'POL-1'] });
    const removed = await insert({ sealed: [old.envelope, 'POL-1'], deleted: true });

    const rotating = build(connection, { key: K2, previous: [K1] });
    const dry = await rotateCli(rotating, '--dry-run');
    expect(dry.output).toContain('patient_insurance.policy_number_enc: 2 scanned · 0 already current · 2 to re-seal');
    const result = await rotateCli(rotating, '--confirm');
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain('patient_insurance.policy_number_enc: 2 scanned · 0 already current · 2 re-sealed');

    const { envelope } = build(connection, { key: K2 });
    for (const each of [id, removed]) {
      const row = await rowOf(each);
      expect(numberIn(envelope, row)).toBe('POL-1');
      expect(row.policy_number_hash).toBe(policyNumberDigests(envelope, row.patient_id, 'POL-1')[0]);
      expect(row.updated_at.toISOString()).toBe(LONG_AGO);
    }
    await expect(insert({ sealed: [envelope, 'POL-1'] })).rejects.toMatchObject({ code: '23505' });
  });

  it('leaves no tenant context on the lock session, neither after a write nor after a failed one', async () => {
    class ObservedLock extends ReencryptionLock {
      readonly opened: LockSessionClient[] = [];
      protected override createClient(): LockSessionClient {
        const client = super.createClient();
        this.opened.push(client);
        return client;
      }
    }
    const { envelope } = build(connection);
    const row = await rowOf(await insert({ sealed: [envelope, 'POL-1'] }));
    const lock = new ObservedLock(configOf(connection, {}));
    const held = (await lock.acquire())!;
    const session = lock.opened[0]!;
    const left = async () =>
      (
        await session.query<{ pid: number; scope: string; signature: string; rows: number }>(
          `SELECT pg_backend_pid() AS pid, coalesce(current_setting('app.scope', true), '') AS scope,
                  coalesce(current_setting('app.ctx_sig', true), '') AS signature,
                  (SELECT count(*) FROM patient_insurance)::int AS rows`,
        )
      ).rows[0];
    const clean = { pid: held.backendPid, scope: '', signature: '', rows: connection === 'owner' ? 1 : 0 };
    const spec = {
      table: 'patient_insurance',
      column: 'policy_number_enc',
      keys: [{ column: 'id', value: row.id, compareAs: 'uuid' as const }],
      from: row.policy_number_enc!,
      to: Buffer.from([1]),
    };
    try {
      expect(await left()).toEqual(clean);
      expect(await held.guardedSwap(spec)).toBe(true);
      expect(await left()).toEqual(clean);

      // The table refuses this digest, so the write fails on the server.
      const refused = { ...spec, from: spec.to, derived: { column: 'policy_number_hash', value: 'x' } };
      await expect(held.guardedSwap(refused)).rejects.toMatchObject({ writeOutcomeUnknown: false });
      expect(await left()).toEqual(clean);
      expect((await rowOf(row.id)).policy_number_hash).toBe(row.policy_number_hash);
    } finally {
      await held.release();
    }
  });

  it('reaches every other encrypted column too', async () => {
    const { envelope } = build(connection);
    const { prisma } = build('owner');
    const tag = randomUUID().slice(0, 12);
    const role = await prisma.role.findFirstOrThrow({ where: { code: 'doctor' } });
    const { id: userId } = await prisma.user.create({
      data: {
        publicId: `usr_ins_${tag}`,
        firstName: 'Rotation',
        lastName: tag,
        displayName: `Rotation ${tag}`,
        email: `${tag}@insurance-encryption.test`,
        phone: '+15550000000',
        roleId: role.id,
        termsAcceptedAt: new Date(),
        privacyAcceptedAt: new Date(),
      },
    });
    await prisma.userCredential.create({
      data: {
        userId,
        passwordHash: 'not-a-hash',
        totpSecretEnc: envelope.encrypt('totp'),
        recoveryCodesEnc: envelope.encrypt('codes'),
      },
    });
    const platform = await prisma.platformIntegration.create({
      data: { name: `Rotation ${randomUUID()}`, configEnc: envelope.encrypt('config') },
    });
    const personal = { userId, integration: 'ZOOM' as const };
    await prisma.userIntegration.create({
      data: { ...personal, oauthTokensEnc: envelope.encrypt('tokens') },
    });
    const sessionId = randomUUID();
    await prisma.session.create({
      data: {
        id: sessionId,
        userId,
        refreshTokenHash: randomUUID(),
        expiresAt: new Date(Date.now() + 3_600_000),
        successorTokenCt: envelope.encrypt('successor', sessionRefreshSuccessorAad(sessionId)),
      },
    });
    await insert({ sealed: [envelope, 'POL-1'] });
    try {
      const rotating = build(connection, { key: K2, previous: [K1] });
      const columns = rotating.rotation.coveredColumns;
      expect(columns).toHaveLength(6);
      const dry = await rotateCli(rotating, '--dry-run');
      const run = await rotateCli(rotating, '--confirm');
      expect(run.code, run.output).toBe(0);
      for (const column of columns) {
        expect(dry.output).toContain(`${column}: 1 scanned · 0 already current · 1 to re-seal`);
        expect(run.output).toContain(`${column}: 1 scanned · 0 already current · 1 re-sealed`);
        expect(run.output).toContain(`${column}: 1 scanned · 1 conforming`);
      }
    } finally {
      await prisma.session.delete({ where: { id: sessionId } });
      await prisma.userIntegration.delete({ where: { userId_integration: personal } });
      await prisma.platformIntegration.delete({ where: { id: platform.id } });
    }
  });

  it('a row copied to another patient or another row does not open', async () => {
    const { envelope } = build(connection);
    const row = await rowOf(await insert({ sealed: [envelope, 'POL-1'] }));
    expect(numberIn(envelope, row)).toBe('POL-1');
    expect(() => numberIn(envelope, { ...row, patient_id: patients[1]! })).toThrow('cannot be opened');
    expect(() => numberIn(envelope, { ...row, id: randomUUID() })).toThrow('cannot be opened');
    // And the plain column next to it is not a way around that.
    expect(() => numberIn(envelope, { ...row, id: randomUUID(), policy_number: 'POL-1' })).toThrow('cannot be opened');
  });
});

describe('a connection that Row-Level Security filters', () => {
  it('is refused by both commands instead of reporting an empty, clean table', async () => {
    const blind = build('runtime', { tenantContext: false });
    await insert({ plain: 'POL-1' });
    const before = await table();
    const encrypt = await encryptCli(blind, '--confirm', '--clear-plain');
    expect(encrypt.code).toBe(EXIT.refused);
    expect(encrypt.output).toContain('Row-Level Security');
    for (const mode of ['--dry-run', '--confirm']) {
      const rotate = await rotateCli(blind, mode);
      expect(rotate.code).toBe(ROTATE_EXIT.pooled);
      expect(rotate.output).toContain('Row-Level Security');
    }
    expect(await table()).toEqual(before);
  });
});
