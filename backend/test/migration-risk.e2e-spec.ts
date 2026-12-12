/**
 * The migration risk gate (#116, `npm run db:migration-risk`). Pure file
 * checks; no database. Rules: BACKUP_RESTORE_RUNBOOK.md section 8.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { assessMigration, BASELINE, gatedMigrations, stripSql } from '../prisma/migration-risk';

const rules = (sql: string) => assessMigration('20991231000000_x', sql).findings.map((f) => f.rule);
const tx = (body: string) => `BEGIN;\n${body}\nCOMMIT;\n`;
const REVIEW = [
  '-- migration-risk: reviewed',
  '-- risk: blocking index on a small table',
  '-- lock-impact: SHARE on t for < 1 s',
  '-- rehearsal: disposable PG19, 100k synthetic rows, 0.4 s',
].join('\n');

describe('migration risk rules (runbook section 8)', () => {
  it('passes a wrapped migration that only creates new objects', () => {
    const a = assessMigration('20991231000000_x', tx('CREATE TABLE t (id int NOT NULL); CREATE INDEX t_idx ON t (id);'));
    expect(a.findings).toEqual([]);
    expect(a.passes).toBe(true);
  });

  it('requires BEGIN … COMMIT', () => {
    expect(rules('CREATE TABLE t (id int);')).toContain('transaction');
  });

  it('requires CONCURRENTLY to stand alone, outside a transaction', () => {
    expect(rules('CREATE INDEX CONCURRENTLY IF NOT EXISTS a ON existing (x);')).toEqual([]);
    expect(rules('CREATE INDEX CONCURRENTLY a ON existing (x); CREATE INDEX CONCURRENTLY b ON existing (y);')).toContain('concurrent-alone');
    expect(rules(tx('CREATE INDEX CONCURRENTLY a ON existing (x);'))).toContain('concurrent-alone');
  });

  it.each([
    ['blocking-index', 'CREATE INDEX a ON public.existing (x);'],
    ['validate-separately', 'ALTER TABLE existing ADD CONSTRAINT c CHECK (x > 0);'],
    ['validate-separately', 'ALTER TABLE "existing" ADD CONSTRAINT f FOREIGN KEY (y) REFERENCES other (id);'],
    ['unique-existing', 'ALTER TABLE existing ADD CONSTRAINT u UNIQUE (x);'],
    ['rewrite', 'ALTER TABLE existing ALTER COLUMN x TYPE bigint;'],
    ['rewrite', 'ALTER TABLE existing ALTER COLUMN x SET NOT NULL;'],
    ['rewrite', 'ALTER TABLE existing ADD COLUMN y int NOT NULL;'],
    ['destructive', 'ALTER TABLE existing DROP COLUMN x;'],
    ['destructive', 'ALTER TABLE existing RENAME COLUMN x TO y;'],
    ['destructive', 'DROP TABLE existing;'],
    ['data-rewrite', 'UPDATE existing SET x = 1;'],
    ['definer-search-path', 'CREATE FUNCTION f() RETURNS int LANGUAGE sql SECURITY DEFINER AS $$ SELECT 1 $$;'],
  ])('flags %s: %s', (rule, sql) => {
    const a = assessMigration('20991231000000_x', tx(sql));
    expect(a.findings.map((f) => f.rule)).toContain(rule);
    expect(a.passes).toBe(false);
  });

  it('does not flag the safe forms', () => {
    expect(rules(tx('ALTER TABLE existing ADD CONSTRAINT c CHECK (x > 0) NOT VALID;'))).toEqual([]);
    expect(rules(tx('ALTER TABLE existing VALIDATE CONSTRAINT c;'))).toEqual([]);
    expect(rules(tx("ALTER TABLE existing ADD COLUMN y int NOT NULL DEFAULT 0;"))).toEqual([]);
    expect(rules(tx('ALTER TABLE existing ADD CONSTRAINT c CHECK (x IS NOT NULL) NOT VALID;'))).toEqual([]);
    expect(rules(tx('ALTER TABLE existing DROP CONSTRAINT IF EXISTS c;'))).toEqual([]);
    expect(rules(tx('ALTER TABLE existing ALTER COLUMN x DROP NOT NULL;'))).toEqual([]);
    expect(
      rules(tx('CREATE FUNCTION f() RETURNS int LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog AS $$ SELECT 1 $$;')),
    ).toEqual([]);
  });

  it('reports LOCK TABLE and session-time expressions as medium, which never fail', () => {
    const a = assessMigration('20991231000000_x', tx('LOCK TABLE existing IN ACCESS EXCLUSIVE MODE; SELECT now()::date;'));
    expect(a.findings.map((f) => [f.rule, f.severity])).toEqual([
      ['explicit-lock', 'medium'],
      ['session-time', 'medium'],
    ]);
    expect(a.passes).toBe(true);
  });

  it('ignores comments and function bodies, keeps string literals', () => {
    expect(stripSql("-- UPDATE x SET y = 1;\nSELECT 'a -- b';")).toContain("'a -- b'");
    const body = tx(
      "CREATE FUNCTION g() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $fn$ BEGIN UPDATE existing SET x = 1; RETURN NEW; END $fn$; /* DROP TABLE existing; */",
    );
    expect(rules(body)).toEqual([]);
  });
});

describe('the review header', () => {
  it('lets a reviewed high-risk migration pass, and names what is missing otherwise', () => {
    const risky = tx('CREATE INDEX a ON existing (x);');
    expect(assessMigration('20991231000000_x', `${REVIEW}\n${risky}`).passes).toBe(true);

    const partial = assessMigration('20991231000000_x', `-- migration-risk: reviewed\n-- risk: ok\n${risky}`);
    expect(partial.passes).toBe(false);
    expect(partial.missingReview).toEqual(['lock-impact', 'rehearsal']);

    const empty = assessMigration('20991231000000_x', `${REVIEW.replace('0.4 s', '').replace(/rehearsal: .*/, 'rehearsal:')}\n${risky}`);
    expect(empty.missingReview).toEqual(['rehearsal']);
  });
});

describe('the gate on the repository', () => {
  const dir = resolve(__dirname, '../prisma/migrations');
  const names = readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name);

  it('grandfathers every migration up to the baseline, which exists', () => {
    expect(names).toContain(BASELINE);
    expect(gatedMigrations(names).every((name) => name > BASELINE)).toBe(true);
  });

  it('passes for every gated migration currently in the repository', () => {
    for (const name of gatedMigrations(names)) {
      const a = assessMigration(name, readFileSync(join(dir, name, 'migration.sql'), 'utf8'));
      expect(a.passes, `${name}: ${a.findings.map((f) => f.rule).join(', ')}`).toBe(true);
    }
  });

  it('would have flagged the known lock-heavy migrations (calibration)', () => {
    const read = (name: string) => readFileSync(join(dir, name, 'migration.sql'), 'utf8');
    expect(assessMigration('m', read('20261212110000_queue_ticket_per_hospital_day')).findings.map((f) => f.rule)).toEqual(
      expect.arrayContaining(['data-rewrite', 'blocking-index']),
    );
    expect(assessMigration('m', read('20261212120000_messages_author_sent_at_idx')).findings.map((f) => f.rule)).toContain(
      'blocking-index',
    );
  });
});
