/**
 * Legacy allergy / medication import — DRY-RUN REPORT (owner decision 5).
 *
 * One command, no persistent change:
 *
 *   MEDORA_LEGACY_DRY_RUN=read-only DATABASE_URL=… npm run legacy:dry-run -- [--format markdown|json] [--out file] [--patient-ids id,id] [--max-ids 50]
 *
 * - Everything runs inside ONE `BEGIN READ ONLY` transaction that is always
 *   rolled back. PostgreSQL itself refuses a write (SQLSTATE 25006), the tool
 *   issues no write statement, and the report states whether the transaction
 *   ever obtained a transaction id (it must not).
 * - The report holds counts, reason codes and row UUIDs only — never an
 *   allergen, medication name, reaction or any other clinical value.
 * - It refuses to start without `MEDORA_LEGACY_DRY_RUN=read-only`, and in
 *   NODE_ENV=production also without `MEDORA_LEGACY_DRY_RUN_AUTHORIZED=<owner
 *   authorisation reference>` (recorded in the report). The import itself is a
 *   separate, still-blocked step (docs/multi-hospital/LEGACY_IMPORT_VALIDATION.md).
 * - The connection follows the application's TLS policy (#395): in production
 *   and staging it needs DATABASE_SSL_MODE=verify-full and DATABASE_SSL_CA_FILE.
 * - Requires migrations 20261205145000 and 20261206170000 (it checks).
 *
 * Rules and reason codes: `RULES` below (mirrors the SQL in migration
 * 20261206170000_legacy_import_validation; a test keeps the two in step).
 */

import 'dotenv/config';

import { writeFileSync } from 'node:fs';

import { Client } from 'pg';

import { databaseScriptConnection } from '../../../src/config/database-tls';

export type Effect = 'reject' | 'hold' | 'warn';
export type Section = 'missing_patient' | 'validation' | 'duplicate' | 'conflict' | 'informational';

export interface Rule {
  readonly code: string;
  readonly effect: Effect;
  readonly section: Section;
  readonly applies: string;
  readonly rule: string;
}

/** The reason-code catalogue. Reject/hold rows are never imported; warn rows are imported unchanged. */
export const RULES: readonly Rule[] = [
  {
    code: 'PATIENT_MISSING',
    effect: 'reject',
    section: 'missing_patient',
    applies: 'all',
    rule: 'patient_id has no row in patients (orphan; the FK normally prevents it)',
  },
  {
    code: 'NAME_MISSING',
    effect: 'reject',
    section: 'validation',
    applies: 'all',
    rule: 'allergen / medication name is NULL or blank',
  },
  {
    code: 'DATE_RANGE_INVALID',
    effect: 'reject',
    section: 'validation',
    applies: 'medication',
    rule: 'end_date is before start_date',
  },
  {
    code: 'PATIENT_SOFT_DELETED',
    effect: 'hold',
    section: 'missing_patient',
    applies: 'all',
    rule: 'the patient is soft-deleted; an owner decision on retention is needed first',
  },
  {
    code: 'ENCOUNTER_RECORD_DELETED',
    effect: 'hold',
    section: 'validation',
    applies: 'encounter_*',
    rule: 'the parent medical record is soft-deleted',
  },
  {
    code: 'NAME_MULTI_ITEM',
    effect: 'hold',
    section: 'validation',
    applies: 'all',
    rule: 'free text that is not a single item (contains , ; / & + | newline, the words and/or/with/plus, or is over 80 characters)',
  },
  {
    code: 'REACTION_MISSING',
    effect: 'hold',
    section: 'validation',
    applies: 'allergy, encounter_allergy',
    rule: 'reaction is blank',
  },
  {
    code: 'DOSAGE_MISSING',
    effect: 'hold',
    section: 'validation',
    applies: 'medication, encounter_medication',
    rule: 'dosage is blank',
  },
  {
    code: 'FREQUENCY_MISSING',
    effect: 'hold',
    section: 'validation',
    applies: 'medication, encounter_medication',
    rule: 'frequency is blank',
  },
  {
    code: 'SOURCE_SOFT_DELETED',
    effect: 'warn',
    section: 'informational',
    applies: 'all',
    rule: 'source row is soft-deleted; imported with current_per_source = false',
  },
  {
    code: 'ACTIVE_BUT_ENDED',
    effect: 'warn',
    section: 'validation',
    applies: 'medication',
    rule: "status 'active' but end_date has passed; imported as NOT current",
  },
  {
    code: 'PATIENT_POSSIBLE_DUPLICATE',
    effect: 'warn',
    section: 'duplicate',
    applies: 'all',
    rule: 'another live patient has the same normalised full name and date of birth (no merge model exists; reported only)',
  },
  {
    code: 'DUPLICATE_LEGACY',
    effect: 'warn',
    section: 'duplicate',
    applies: 'allergy, medication',
    rule: 'another live legacy row, same patient, same normalised name, same values',
  },
  {
    code: 'DUPLICATE_LEGACY_CONFLICT',
    effect: 'warn',
    section: 'conflict',
    applies: 'allergy, medication',
    rule: 'as DUPLICATE_LEGACY but severity, or dosage/frequency/status, differs',
  },
  {
    code: 'CONFLICT_ALLERGY_SEVERITY',
    effect: 'warn',
    section: 'conflict',
    applies: 'allergy',
    rule: 'a live hospital-attributed allergy of the same patient and allergen has a different severity',
  },
  {
    code: 'CONFLICT_ALLERGY_REACTION',
    effect: 'warn',
    section: 'conflict',
    applies: 'allergy',
    rule: 'as above with a different reaction',
  },
  {
    code: 'CONFLICT_MED_DOSE_OR_FREQUENCY',
    effect: 'warn',
    section: 'conflict',
    applies: 'medication',
    rule: 'a live hospital medication of the same name has a different dosage or frequency',
  },
  {
    code: 'CONFLICT_MED_STATUS',
    effect: 'warn',
    section: 'conflict',
    applies: 'medication',
    rule: 'a live hospital medication of the same name has a different status',
  },
  {
    code: 'OVERLAP_MED_PERIOD',
    effect: 'warn',
    section: 'conflict',
    applies: 'medication',
    rule: 'another live medication (legacy or hospital) of the same name has an overlapping start/end period',
  },
  {
    code: 'ENCOUNTER_ONLY_ALLERGY',
    effect: 'warn',
    section: 'informational',
    applies: 'encounter_allergy',
    rule: 'documented at a legacy encounter and on no live patient allergy list; never current',
  },
];

interface RowRecord {
  category: string;
  source_table: string;
  source_id: string;
  patient_id: string;
  disposition: 'eligible' | 'held' | 'rejected';
  reason_codes: string[];
  current_per_source: boolean;
  imported: boolean;
}
interface FindingRecord {
  category: string;
  source_id: string;
  patient_id: string;
  code: string;
  effect: Effect;
  related_id: string | null;
}

export interface CodeSummary {
  readonly code: string;
  readonly effect: Effect;
  readonly rows: number;
  readonly patients: number;
  readonly sourceIds: readonly string[];
  readonly idsTruncated: boolean;
}

export interface DryRunReport {
  readonly generatedAt: string;
  readonly label: string;
  readonly database: { readonly name: string; readonly server: string; readonly host: string };
  readonly authorization: string | null;
  readonly scope: { readonly patientIds: readonly string[] | null };
  readonly safety: {
    readonly transactionReadOnly: boolean;
    readonly transactionIdAssigned: boolean;
    readonly rolledBack: true;
  };
  readonly eligible: readonly {
    category: string;
    sourceRows: number;
    eligible: number;
    currentPerSource: number;
    alreadyImported: number;
    toImport: number;
  }[];
  readonly rejected: { readonly rows: number; readonly byCode: readonly CodeSummary[] };
  readonly held: { readonly rows: number };
  readonly duplicates: readonly CodeSummary[];
  readonly missingPatientMappings: readonly CodeSummary[];
  readonly validationFailures: readonly CodeSummary[];
  readonly potentialConflicts: readonly CodeSummary[];
  readonly informational: readonly CodeSummary[];
  readonly notMigrated: {
    readonly patientsWithMedicalNotes: number;
    readonly liveLegacyPrescriptions: number;
  };
  readonly rules: readonly Rule[];
}

export interface DryRunOptions {
  readonly patientIds?: readonly string[] | undefined;
  readonly maxIds?: number | undefined;
  readonly label?: string | undefined;
  readonly authorization?: string | null | undefined;
}

/** Runs the whole report in one READ ONLY transaction and always rolls back. */
export async function buildReport(
  client: Client,
  options: DryRunOptions = {},
): Promise<DryRunReport> {
  const ids =
    options.patientIds !== undefined && options.patientIds.length > 0
      ? [...options.patientIds]
      : null;
  const maxIds = options.maxIds ?? 50;
  await client.query('BEGIN READ ONLY');
  try {
    await client.query("SET LOCAL TimeZone = 'UTC'");
    await client.query("SET LOCAL statement_timeout = '10min'");
    await client.query("SET LOCAL lock_timeout = '5s'");

    const present = await client.query<{ a: boolean; b: boolean; c: boolean }>(
      `SELECT to_regprocedure('public.legacy_clinical_validated_rows(uuid[])') IS NOT NULL AS a,
              to_regprocedure('public.legacy_clinical_findings(uuid[])') IS NOT NULL AS b,
              to_regclass('public.legacy_clinical_entries') IS NOT NULL AS c`,
    );
    const have = present.rows[0];
    if (have === undefined || !have.a || !have.b || !have.c) {
      throw new Error(
        'Migrations 20261205145000_legacy_clinical_provenance and 20261206170000_legacy_import_validation must be deployed (or run against a restored copy that has them).',
      );
    }

    const info = await client.query<{ db: string; v: string; ro: string; host: string | null }>(
      `SELECT current_database() AS db, current_setting('server_version') AS v,
              current_setting('transaction_read_only') AS ro, host(inet_server_addr()) AS host`,
    );
    const rows = (
      await client.query<RowRecord>(
        `SELECT v.category, v.source_table, v.source_id, v.patient_id, v.disposition, v.reason_codes, v.current_per_source,
                (e.id IS NOT NULL) AS imported
           FROM public.legacy_clinical_validated_rows($1::uuid[]) AS v
           LEFT JOIN public.legacy_clinical_entries AS e
             ON e.source_table = v.source_table AND e.source_column = v.source_column AND e.source_id = v.source_id
          ORDER BY v.category, v.source_id`,
        [ids],
      )
    ).rows;
    const findings = (
      await client.query<FindingRecord>(
        `SELECT category, source_id, patient_id, code, effect, related_id
           FROM public.legacy_clinical_findings($1::uuid[]) ORDER BY code, source_id`,
        [ids],
      )
    ).rows;
    const notMigrated = (
      await client.query<{ notes: string; rx: string }>(
        `SELECT (SELECT count(*) FROM public.patients p WHERE p.medical_notes IS NOT NULL AND btrim(p.medical_notes) <> ''
                    AND ($1::uuid[] IS NULL OR p.id = ANY ($1::uuid[])))::text AS notes,
                (SELECT count(*) FROM public.prescriptions x WHERE x.hospital_id IS NULL AND x.deleted_at IS NULL
                    AND x.status::text IN ('pending-approval', 'active', 'dispensed')
                    AND ($1::uuid[] IS NULL OR x.patient_id = ANY ($1::uuid[])))::text AS rx`,
        [ids],
      )
    ).rows[0];
    const xid = await client.query<{ none: boolean }>(
      'SELECT pg_current_xact_id_if_assigned() IS NULL AS none',
    );

    const summarise = (section: Section): CodeSummary[] =>
      RULES.filter((rule) => rule.section === section)
        .map((rule): CodeSummary => {
          const hits = findings.filter((finding) => finding.code === rule.code);
          const unique = [...new Set(hits.map((hit) => hit.source_id))];
          return {
            code: rule.code,
            effect: rule.effect,
            rows: unique.length,
            patients: new Set(hits.map((hit) => hit.patient_id)).size,
            sourceIds: unique.slice(0, maxIds),
            idsTruncated: unique.length > maxIds,
          };
        })
        .filter((summary) => summary.rows > 0);

    const rejectedRows = rows.filter((row) => row.disposition === 'rejected');
    const rejectedCodes = new Map<string, Set<string>>();
    for (const finding of findings) {
      if (finding.effect !== 'reject') continue;
      const set = rejectedCodes.get(finding.code) ?? new Set<string>();
      set.add(finding.source_id);
      rejectedCodes.set(finding.code, set);
    }
    const categories = [...new Set(rows.map((row) => row.category))].sort();

    const report: DryRunReport = {
      generatedAt: new Date().toISOString(),
      label: options.label ?? 'unlabelled',
      database: {
        name: info.rows[0]?.db ?? '',
        server: info.rows[0]?.v ?? '',
        host: info.rows[0]?.host ?? 'local socket',
      },
      authorization: options.authorization ?? null,
      scope: { patientIds: ids },
      safety: {
        transactionReadOnly: info.rows[0]?.ro === 'on',
        transactionIdAssigned: xid.rows[0]?.none !== true,
        rolledBack: true,
      },
      eligible: categories.map((category) => {
        const own = rows.filter((row) => row.category === category);
        const eligible = own.filter((row) => row.disposition === 'eligible');
        return {
          category,
          sourceRows: own.length,
          eligible: eligible.length,
          currentPerSource: eligible.filter((row) => row.current_per_source).length,
          alreadyImported: eligible.filter((row) => row.imported).length,
          toImport: eligible.filter((row) => !row.imported).length,
        };
      }),
      rejected: {
        rows: rejectedRows.length,
        byCode: [...rejectedCodes.entries()].map(([code, set]) => ({
          code,
          effect: 'reject' as const,
          rows: set.size,
          patients: new Set(findings.filter((f) => f.code === code).map((f) => f.patient_id)).size,
          sourceIds: [...set].slice(0, maxIds),
          idsTruncated: set.size > maxIds,
        })),
      },
      held: { rows: rows.filter((row) => row.disposition === 'held').length },
      duplicates: summarise('duplicate'),
      missingPatientMappings: summarise('missing_patient'),
      validationFailures: summarise('validation'),
      potentialConflicts: summarise('conflict'),
      informational: summarise('informational'),
      notMigrated: {
        patientsWithMedicalNotes: Number(notMigrated?.notes ?? 0),
        liveLegacyPrescriptions: Number(notMigrated?.rx ?? 0),
      },
      rules: RULES,
    };
    return report;
  } finally {
    await client.query('ROLLBACK');
  }
}

const table = (
  head: readonly string[],
  body: readonly (readonly (string | number | boolean)[])[],
): string =>
  [
    `| ${head.join(' | ')} |`,
    `| ${head.map(() => '---').join(' | ')} |`,
    ...body.map((row) => `| ${row.join(' | ')} |`),
  ].join('\n');

const codeTable = (items: readonly CodeSummary[]): string =>
  items.length === 0
    ? '_none_'
    : table(
        ['code', 'effect', 'rows', 'patients', 'source ids'],
        items.map((item) => [
          item.code,
          item.effect,
          item.rows,
          item.patients,
          item.sourceIds.join(', ') + (item.idsTruncated ? ', …' : ''),
        ]),
      );

export function renderMarkdown(report: DryRunReport): string {
  const out: string[] = [
    '# Legacy allergy / medication import — dry-run report',
    '',
    `- Data set: **${report.label}**`,
    `- Generated: ${report.generatedAt}`,
    `- Database: ${report.database.name} (PostgreSQL ${report.database.server}, ${report.database.host})`,
    `- Scope: ${report.scope.patientIds === null ? 'all patients' : `${report.scope.patientIds.length} patient(s)`}`,
    `- Authorisation reference: ${report.authorization ?? 'none (non-production run)'}`,
    `- Safety: read-only transaction = ${report.safety.transactionReadOnly}; transaction id assigned = ${report.safety.transactionIdAssigned}; rolled back = ${report.safety.rolledBack}`,
    '- Contains counts, reason codes and row ids only; no clinical values.',
    '',
    '## 1. Eligible records (would be copied to the provenance ledger, unverified)',
    '',
    report.eligible.length === 0
      ? '_no legacy rows_'
      : table(
          [
            'category',
            'source rows',
            'eligible',
            'current per source',
            'already imported',
            'to import',
          ],
          report.eligible.map((e) => [
            e.category,
            e.sourceRows,
            e.eligible,
            e.currentPerSource,
            e.alreadyImported,
            e.toImport,
          ]),
        ),
    '',
    `## 2. Rejected records (${report.rejected.rows}; not imported) and held records (${report.held.rows}; not imported, need a human decision)`,
    '',
    codeTable(report.rejected.byCode),
    '',
    '## 3. Duplicates',
    '',
    codeTable(report.duplicates),
    '',
    '## 4. Missing patient mappings',
    '',
    codeTable(report.missingPatientMappings),
    '',
    '## 5. Validation failures (incomplete / ambiguous entries)',
    '',
    codeTable(report.validationFailures),
    '',
    '## 6. Potential conflicts (legacy vs legacy, legacy vs hospital-attributed)',
    '',
    codeTable(report.potentialConflicts),
    '',
    '## 7. Other findings and sources that are not migrated',
    '',
    codeTable(report.informational),
    '',
    `- Patients with free-text \`medical_notes\` (never parsed): ${report.notMigrated.patientsWithMedicalNotes}`,
    `- Live legacy prescriptions (already canonical, not imported): ${report.notMigrated.liveLegacyPrescriptions}`,
    '',
    '## Rules',
    '',
    table(
      ['code', 'effect', 'applies to', 'rule'],
      report.rules.map((r) => [r.code, r.effect, r.applies, r.rule]),
    ),
    '',
  ];
  return out.join('\n');
}

export interface Cli {
  readonly format: 'markdown' | 'json';
  readonly out: string | null;
  readonly patientIds: string[] | undefined;
  readonly maxIds: number;
  readonly label: string;
}

export function parseArgs(argv: readonly string[]): Cli {
  const get = (name: string): string | undefined => {
    const index = argv.indexOf(name);
    return index >= 0 ? argv[index + 1] : undefined;
  };
  const format = get('--format') ?? 'markdown';
  if (format !== 'markdown' && format !== 'json')
    throw new Error('--format must be markdown or json');
  const requested = get('--patient-ids')
    ?.split(',')
    .map((id) => id.trim())
    .filter((id) => id !== '');
  for (const id of requested ?? []) {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id))
      throw new Error(`not a uuid: ${id}`);
  }
  // A repeated id would only repeat a scope entry; normalise so the report's scope count is honest.
  const patientIds =
    requested === undefined ? undefined : [...new Set(requested.map((id) => id.toLowerCase()))];
  // A bad bound must be refused, not coerced (NaN would silently print no ids, a negative number would slice from the end).
  const rawMax = get('--max-ids') ?? '50';
  if (!/^[0-9]+$/.test(rawMax) || Number(rawMax) < 1 || Number(rawMax) > 10_000)
    throw new Error('--max-ids must be an integer from 1 to 10000');
  return {
    format,
    out: get('--out') ?? null,
    patientIds,
    maxIds: Number(rawMax),
    label: get('--label') ?? 'unlabelled',
  };
}

export function assertAcknowledged(env: NodeJS.ProcessEnv): string | null {
  if (env['MEDORA_LEGACY_DRY_RUN'] !== 'read-only') {
    throw new Error(
      'Refusing to run: set MEDORA_LEGACY_DRY_RUN=read-only to acknowledge this tool only reads.',
    );
  }
  if (env['NODE_ENV'] === 'production') {
    const reference = env['MEDORA_LEGACY_DRY_RUN_AUTHORIZED'];
    if (reference === undefined || reference.trim() === '') {
      throw new Error(
        'Refusing to run in production without MEDORA_LEGACY_DRY_RUN_AUTHORIZED=<owner authorisation reference>.',
      );
    }
    return reference;
  }
  return env['MEDORA_LEGACY_DRY_RUN_AUTHORIZED'] ?? null;
}

async function main(): Promise<void> {
  const authorization = assertAcknowledged(process.env);
  const cli = parseArgs(process.argv.slice(2));
  const name =
    process.env['LEGACY_DRY_RUN_DATABASE_URL'] === undefined
      ? 'DATABASE_URL'
      : 'LEGACY_DRY_RUN_DATABASE_URL';
  const raw = process.env[name];
  if (raw === undefined || raw === '')
    throw new Error(
      'Set DATABASE_URL (or LEGACY_DRY_RUN_DATABASE_URL), an owner/maintenance role.',
    );
  // The application's TLS policy (#395): refuses here, before connecting, when it is not met.
  const tls = databaseScriptConnection(process.env, raw, name);
  const url = new URL(tls.connectionString);
  url.searchParams.delete('schema');
  const client = new Client({ ...tls, connectionString: url.toString() });
  await client.connect();
  try {
    const report = await buildReport(client, {
      patientIds: cli.patientIds,
      maxIds: cli.maxIds,
      label: cli.label,
      authorization,
    });
    const text =
      cli.format === 'json' ? `${JSON.stringify(report, null, 2)}\n` : renderMarkdown(report);
    if (cli.out === null) process.stdout.write(text);
    else writeFileSync(cli.out, text, 'utf8');
  } finally {
    await client.end();
  }
}

if (require.main === module) {
  main().catch((error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
