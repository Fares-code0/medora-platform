/**
 * Migration risk gate (#116). The rules are the migration safety checklist
 * that `docs/multi-hospital/BACKUP_RESTORE_RUNBOOK.md` §8 already requires of
 * every new migration, applied mechanically; the policy is
 * `backend/docs/MIGRATION_RISK_POLICY.md`.
 *
 * Only migrations newer than `BASELINE` are checked: the migrations before it
 * are applied and are never rewritten to satisfy the gate.
 *
 * A HIGH finding fails the gate unless the migration carries the review
 * header (all four lines, each non-empty):
 *
 *   -- migration-risk: reviewed
 *   -- risk: <which findings, and why they are acceptable here>
 *   -- lock-impact: <locks taken, on which tables, expected duration>
 *   -- rehearsal: <where it was rehearsed (disposable / synthetic data) and the timing>
 *
 * The scan is textual: comments and dollar-quoted bodies (function code) are
 * removed first, so a PL/pgSQL `UPDATE` inside a function is not a data
 * rewrite of the migration. It can miss what it cannot see (dynamic SQL in a
 * `DO` block); it is a gate for review, not a proof of safety.
 */

/** The last migration on `main` when the gate was introduced. Everything up to it is grandfathered. */
export const BASELINE = '20261212120000_messages_author_sent_at_idx';

export type Severity = 'high' | 'medium';

export interface Finding {
  readonly rule: string;
  readonly severity: Severity;
  readonly detail: string;
}

export interface Assessment {
  readonly migration: string;
  readonly findings: readonly Finding[];
  readonly reviewed: boolean;
  /** Review header lines missing or empty, when a HIGH finding needs them. */
  readonly missingReview: readonly string[];
  readonly passes: boolean;
}

const REVIEW_KEYS = ['migration-risk', 'risk', 'lock-impact', 'rehearsal'] as const;

/** Removes `-- …` comments, `/* … *\/` comments and dollar-quoted bodies; keeps single-quoted literals intact. */
export function stripSql(sql: string): string {
  let out = '';
  let i = 0;
  while (i < sql.length) {
    const rest = sql.slice(i);
    if (rest.startsWith('--')) {
      const end = sql.indexOf('\n', i);
      i = end === -1 ? sql.length : end;
      continue;
    }
    if (rest.startsWith('/*')) {
      const end = sql.indexOf('*/', i + 2);
      i = end === -1 ? sql.length : end + 2;
      out += ' ';
      continue;
    }
    const dollar = /^\$([A-Za-z_]\w*)?\$/.exec(rest);
    if (dollar !== null) {
      const tag = dollar[0];
      const end = sql.indexOf(tag, i + tag.length);
      i = end === -1 ? sql.length : end + tag.length;
      out += ' $body$ ';
      continue;
    }
    if (rest.startsWith("'")) {
      let j = i + 1;
      while (j < sql.length) {
        if (sql[j] === "'" && sql[j + 1] === "'") j += 2;
        else if (sql[j] === "'") break;
        else j += 1;
      }
      out += sql.slice(i, j + 1);
      i = j + 1;
      continue;
    }
    out += sql[i];
    i += 1;
  }
  return out;
}

/** The review header, read from the ORIGINAL text (it lives in comments). */
export function readReview(sql: string): Map<string, string> {
  const review = new Map<string, string>();
  for (const line of sql.split(/\r?\n/)) {
    const m = /^\s*--\s*(migration-risk|risk|lock-impact|rehearsal)\s*:\s*(.*)$/i.exec(line);
    if (m !== null && !review.has((m[1] ?? '').toLowerCase())) review.set((m[1] ?? '').toLowerCase(), (m[2] ?? '').trim());
  }
  return review;
}

const ident = (raw: string): string => raw.replace(/"/g, '').replace(/^public\./i, '').toLowerCase();

/** Assesses one migration's SQL against the runbook §8 rules. */
export function assessMigration(migration: string, sql: string): Assessment {
  const code = stripSql(sql);
  const statements = code
    .split(';')
    .map((s) => s.replace(/\s+/g, ' ').trim())
    .filter((s) => s !== '');
  const findings: Finding[] = [];
  const add = (rule: string, severity: Severity, detail: string) => findings.push({ rule, severity, detail });

  const created = new Set(
    [...code.matchAll(/CREATE\s+(?:UNLOGGED\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?("?[\w.]+"?(?:\."?\w+"?)?)/gi)].map((m) =>
      ident(m[1] ?? ''),
    ),
  );
  const existing = (table: string) => !created.has(ident(table));
  const concurrently = /\bCONCURRENTLY\b/i.test(code);
  const wrapped = /^\s*BEGIN\b/i.test(statements[0] ?? '') && /^\s*COMMIT\b/i.test(statements.at(-1) ?? '');

  // §8: wrapped in BEGIN … COMMIT, unless CONCURRENTLY — then one statement per file.
  if (concurrently) {
    if (statements.length !== 1) add('concurrent-alone', 'high', `CONCURRENTLY with ${String(statements.length)} statements: it must stand alone in its file, outside a transaction`);
    if (wrapped) add('concurrent-alone', 'high', 'CONCURRENTLY cannot run inside BEGIN … COMMIT');
  } else if (!wrapped) {
    add('transaction', 'high', 'not wrapped in BEGIN; … COMMIT; (Prisma adds no transaction; a mid-way failure would leave a half-applied migration)');
  }

  for (const s of statements) {
    let m: RegExpExecArray | null;
    // §8: non-concurrent CREATE INDEX blocks writes for the whole build.
    if ((m = /^CREATE\s+(?:UNIQUE\s+)?INDEX\s+(?!CONCURRENTLY)(?:IF\s+NOT\s+EXISTS\s+)?\S+\s+ON\s+(?:ONLY\s+)?("?[\w.]+"?(?:\."?\w+"?)?)/i.exec(s)) !== null && existing(m[1] ?? '')) {
      add('blocking-index', 'high', `non-concurrent index on existing table ${ident(m[1] ?? '')}: writes wait for the whole build`);
    }
    if ((m = /^ALTER\s+TABLE\s+(?:ONLY\s+)?(?:IF\s+EXISTS\s+)?("?[\w.]+"?(?:\."?\w+"?)?)\s+(.*)$/i.exec(s)) !== null && existing(m[1] ?? '')) {
      const table = ident(m[1] ?? '');
      const action = m[2] ?? '';
      // §8: a new CHECK / FK on an existing table: NOT VALID, then VALIDATE separately.
      if (/ADD\s+(?:CONSTRAINT\s+\S+\s+)?(?:CHECK|FOREIGN\s+KEY)\b/i.test(action) && !/\bNOT\s+VALID\b/i.test(action)) {
        add('validate-separately', 'high', `CHECK/FOREIGN KEY added to existing table ${table} without NOT VALID: a full scan under ACCESS EXCLUSIVE`);
      }
      // §8: UNIQUE on an existing table needs a data pre-check (it cannot be NOT VALID).
      if (/ADD\s+(?:CONSTRAINT\s+\S+\s+)?(?:UNIQUE|PRIMARY\s+KEY)\b/i.test(action)) {
        add('unique-existing', 'high', `UNIQUE/PRIMARY KEY added to existing table ${table}: needs a duplicate pre-check, and builds an index under lock`);
      }
      // §8: ALTER TYPE / SET NOT NULL rewrite or scan under ACCESS EXCLUSIVE.
      if (/ALTER\s+(?:COLUMN\s+)?\S+\s+(?:SET\s+DATA\s+)?TYPE\b/i.test(action)) add('rewrite', 'high', `column type change on ${table}: table rewrite under ACCESS EXCLUSIVE`);
      if (/ALTER\s+(?:COLUMN\s+)?\S+\s+SET\s+NOT\s+NULL\b/i.test(action)) add('rewrite', 'high', `SET NOT NULL on ${table}: full scan under ACCESS EXCLUSIVE`);
      // A new COLUMN only: `ADD CONSTRAINT … CHECK (x IS NOT NULL)` is not one.
      if (
        /ADD\s+(?:COLUMN\s+)?(?:IF\s+NOT\s+EXISTS\s+)?(?!CONSTRAINT\b|CHECK\b|FOREIGN\b|UNIQUE\b|PRIMARY\b|EXCLUDE\b)\S+\s+[^,(]*\bNOT\s+NULL\b/i.test(action) &&
        !/\bDEFAULT\b/i.test(action)
      ) {
        add('rewrite', 'high', `NOT NULL column without a default added to existing table ${table}: fails on a non-empty table`);
      }
      // Data or a name the running application may use. Replacing a constraint
      // (DROP CONSTRAINT, then ADD) or relaxing one (DROP NOT NULL) is not.
      if (/\bDROP\s+COLUMN\b/i.test(action) || /\bRENAME\s+(?:COLUMN\s+\S+\s+)?TO\b|\bRENAME\s+\S+\s+TO\b/i.test(action)) {
        add('destructive', 'high', `drop or rename on ${table}: the running application may still use it (expand → migrate → contract)`);
      }
    }
    if (/^DROP\s+TABLE\b/i.test(s)) add('destructive', 'high', `DROP TABLE: data is gone (${s.slice(0, 80)})`);
    if ((m = /^(?:UPDATE|DELETE\s+FROM)\s+(?:ONLY\s+)?("?[\w.]+"?(?:\."?\w+"?)?)/i.exec(s)) !== null && existing(m[1] ?? '')) {
      add('data-rewrite', 'high', `data change on existing table ${ident(m[1] ?? '')}: duration grows with the table; rehearse on production-sized data`);
    }
    if (/^LOCK\s+TABLE\b/i.test(s)) add('explicit-lock', 'medium', `explicit lock: ${s.slice(0, 100)}`);
    // §8: SECURITY DEFINER functions pin search_path.
    if (/^CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\b/i.test(s) && /\bSECURITY\s+DEFINER\b/i.test(s) && !/\bSET\s+search_path\b/i.test(s)) {
      add('definer-search-path', 'high', 'SECURITY DEFINER function without SET search_path');
    }
    // §8: no session-dependent expressions.
    if (/\b(?:now\(\)|current_timestamp|clock_timestamp\(\))\s*::\s*date\b|\bcurrent_date\b/i.test(s)) {
      add('session-time', 'medium', 'session-time-zone-dependent date expression: pin AT TIME ZONE \'UTC\'');
    }
  }

  const review = readReview(sql);
  const reviewed = (review.get('migration-risk') ?? '').toLowerCase() === 'reviewed';
  const high = findings.some((f) => f.severity === 'high');
  const missingReview = high ? REVIEW_KEYS.filter((k) => (k === 'migration-risk' ? !reviewed : (review.get(k) ?? '') === '')) : [];
  return { migration, findings, reviewed, missingReview, passes: !high || missingReview.length === 0 };
}

/** Migrations the gate applies to: newer than `BASELINE`, in name order. */
export function gatedMigrations(names: readonly string[], baseline = BASELINE): string[] {
  return names.filter((name) => /^\d{14}_/.test(name) && name > baseline).sort();
}
