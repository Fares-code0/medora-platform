/**
 * The database data dictionary (#115): one generated document describing every
 * table and column of the canonical schema.
 *
 * Three sources, each authoritative for one thing; nothing is invented:
 *   - **Structure** — the PostgreSQL catalog of a database migrated with
 *     `prisma migrate deploy`: columns, types, nullability, defaults, keys,
 *     foreign keys, checks, indexes, enums, RLS and triggers. The catalog, not
 *     the Prisma schema, because migrations carry objects Prisma cannot model
 *     (partial and expression indexes, CHECKs, triggers, policies).
 *   - **Meaning** — the `///` documentation comments of `prisma/schema/*.prisma`
 *     on models and fields. A table or column without one is FLAGGED for the
 *     owner ("definition needed"), never given a guessed definition.
 *   - **Tenant class and sensitivity** — `docs/multi-hospital/RLS_DESIGN.md`
 *     Appendix A, which `test/rls-inventory.e2e-spec.ts` keeps complete. A table
 *     missing there is flagged "unclassified".
 *
 * Reproducible: no timestamp, and every list is sorted, so two runs against
 * the same migrations produce the same bytes. Expression text (defaults,
 * CHECKs, index definitions) is PostgreSQL's own deparse, which can differ
 * between major versions: the committed document is generated on the major
 * the CI backend job uses (19).
 */
import type { Client } from 'pg';

export interface PrismaDocs {
  /** table name → the model's `///` text */
  readonly tables: ReadonlyMap<string, string>;
  /** `table.column` → the field's `///` text */
  readonly columns: ReadonlyMap<string, string>;
}

export interface Classification {
  readonly cls: string;
  readonly sensitivity: string;
}

export interface CatalogColumn {
  readonly table: string;
  readonly column: string;
  readonly position: number;
  readonly type: string;
  readonly notNull: boolean;
  readonly defaultExpr: string | null;
  readonly identity: string | null;
  readonly generated: string | null;
}

export interface CatalogTable {
  readonly table: string;
  readonly rls: boolean;
  readonly forceRls: boolean;
  readonly policies: number;
  readonly partitioned: boolean;
}

export interface CatalogConstraint {
  readonly table: string;
  readonly name: string;
  /** p primary key, u unique, f foreign key, c check, x exclusion */
  readonly kind: string;
  readonly definition: string;
}

export interface CatalogIndex {
  readonly table: string;
  readonly name: string;
  readonly definition: string;
}

export interface CatalogTrigger {
  readonly table: string;
  readonly name: string;
  readonly definition: string;
}

export interface CatalogEnum {
  readonly name: string;
  readonly values: readonly string[];
}

export interface Catalog {
  readonly serverMajor: number;
  readonly migrations: number;
  readonly latestMigration: string;
  readonly tables: readonly CatalogTable[];
  readonly columns: readonly CatalogColumn[];
  readonly constraints: readonly CatalogConstraint[];
  readonly indexes: readonly CatalogIndex[];
  readonly triggers: readonly CatalogTrigger[];
  readonly enums: readonly CatalogEnum[];
}

/** Tables a dictionary describes: ordinary and partitioned tables of `public`, not partitions, not Prisma's ledger. */
const TABLE_FILTER = `c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p')
  AND c.oid NOT IN (SELECT inhrelid FROM pg_inherits) AND c.relname <> '_prisma_migrations'`;

/** Reads the catalog. Read-only: SELECTs on system catalogs and the migration ledger. */
export async function readCatalog(client: Client): Promise<Catalog> {
  const q = async <T extends object>(sql: string): Promise<T[]> => (await client.query<T>(sql)).rows;

  const [version] = await q<{ v: string }>(`SELECT current_setting('server_version_num') AS v`);
  const [ledger] = await q<{ n: string; latest: string | null }>(
    `SELECT count(*) AS n, max(migration_name) AS latest FROM _prisma_migrations
      WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL`,
  );

  const tables = await q<{ table: string; rls: boolean; force: boolean; policies: string; partitioned: boolean }>(
    `SELECT c.relname AS table, c.relrowsecurity AS rls, c.relforcerowsecurity AS force,
            (SELECT count(*) FROM pg_policy p WHERE p.polrelid = c.oid) AS policies,
            c.relkind = 'p' AS partitioned
       FROM pg_class c WHERE ${TABLE_FILTER} ORDER BY 1`,
  );

  const columns = await q<{
    table: string;
    column: string;
    position: number;
    type: string;
    notnull: boolean;
    def: string | null;
    identity: string;
    generated: string;
  }>(
    `SELECT c.relname AS table, a.attname AS column, a.attnum AS position,
            format_type(a.atttypid, a.atttypmod) AS type, a.attnotnull AS notnull,
            pg_get_expr(d.adbin, d.adrelid) AS def, a.attidentity AS identity, a.attgenerated AS generated
       FROM pg_class c
       JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
       LEFT JOIN pg_attrdef d ON d.adrelid = c.oid AND d.adnum = a.attnum
      WHERE ${TABLE_FILTER}
      ORDER BY 1, 3`,
  );

  const constraints = await q<CatalogConstraint>(
    `SELECT c.relname AS table, k.conname AS name, k.contype::text AS kind,
            pg_get_constraintdef(k.oid, true) AS definition
       FROM pg_constraint k JOIN pg_class c ON c.oid = k.conrelid
      WHERE ${TABLE_FILTER} AND k.contype IN ('p', 'u', 'f', 'c', 'x')
      ORDER BY 1, 3, 2`,
  );

  const indexes = await q<CatalogIndex>(
    `SELECT c.relname AS table, i.relname AS name, pg_get_indexdef(x.indexrelid) AS definition
       FROM pg_index x
       JOIN pg_class c ON c.oid = x.indrelid
       JOIN pg_class i ON i.oid = x.indexrelid
      WHERE ${TABLE_FILTER}
      ORDER BY 1, 2`,
  );

  const triggers = await q<CatalogTrigger>(
    `SELECT c.relname AS table, t.tgname AS name, pg_get_triggerdef(t.oid, true) AS definition
       FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
      WHERE ${TABLE_FILTER} AND NOT t.tgisinternal
      ORDER BY 1, 2`,
  );

  const enums = await q<{ name: string; values: string[] }>(
    `SELECT t.typname AS name, array_agg(e.enumlabel::text ORDER BY e.enumsortorder) AS values
       FROM pg_type t JOIN pg_enum e ON e.enumtypid = t.oid
      WHERE t.typnamespace = 'public'::regnamespace
      GROUP BY t.typname ORDER BY 1`,
  );

  return {
    serverMajor: Math.floor(Number(version?.v ?? '0') / 10000),
    migrations: Number(ledger?.n ?? 0),
    latestMigration: ledger?.latest ?? '',
    tables: tables.map((t) => ({
      table: t.table,
      rls: t.rls,
      forceRls: t.force,
      policies: Number(t.policies),
      partitioned: t.partitioned,
    })),
    columns: columns.map((c) => ({
      table: c.table,
      column: c.column,
      position: c.position,
      type: c.type,
      notNull: c.notnull,
      defaultExpr: c.def,
      identity: c.identity === '' ? null : c.identity === 'a' ? 'ALWAYS' : 'BY DEFAULT',
      generated: c.generated === '' ? null : 'STORED',
    })),
    constraints,
    indexes,
    triggers,
    enums: enums.map((e) => ({ name: e.name, values: e.values })),
  };
}

/** snake_case of a Prisma name, as Prisma itself does NOT do: only used when no @map/@@map exists. */
function unmapped(name: string): string {
  return name;
}

/**
 * The `///` comments of the Prisma schema, keyed by the TABLE and COLUMN names
 * the catalog uses (`@@map`, `@map`), so they join the catalog directly.
 * `//` comments are ignored: only `///` is documentation by Prisma's convention.
 */
export function parsePrismaDocs(sources: readonly string[]): PrismaDocs {
  const tables = new Map<string, string>();
  const columns = new Map<string, string>();

  for (const source of sources) {
    const lines = source.split(/\r?\n/);
    let pending: string[] = [];
    let model: { name: string; doc: string; fields: { column: string; doc: string }[]; table: string } | null = null;

    for (const raw of lines) {
      const line = raw.trim();
      const doc = /^\/\/\/\s?(.*)$/.exec(line);
      if (doc !== null) {
        pending.push(doc[1] ?? '');
        continue;
      }

      if (model === null) {
        const open = /^model\s+(\w+)\s*\{/.exec(line);
        if (open !== null) {
          const name = open[1] ?? '';
          model = { name, doc: pending.join(' ').trim(), fields: [], table: unmapped(name) };
        }
        pending = [];
        continue;
      }

      if (line === '}') {
        if (model.doc !== '') tables.set(model.table, model.doc);
        for (const field of model.fields) {
          if (field.doc !== '') columns.set(`${model.table}.${field.column}`, field.doc);
        }
        model = null;
        pending = [];
        continue;
      }

      const tableMap = /^@@map\(\s*"([^"]+)"\s*\)/.exec(line);
      if (tableMap !== null) {
        model.table = tableMap[1] ?? model.table;
        pending = [];
        continue;
      }

      const field = /^(\w+)\s+([A-Za-z_]\w*)(\[\])?(\?)?(.*)$/.exec(line);
      if (field !== null && !line.startsWith('@@')) {
        const name = field[1] ?? '';
        const rest = field[5] ?? '';
        const mapped = /@map\(\s*"([^"]+)"\s*\)/.exec(rest);
        // A trailing `///` on the same line documents the field too.
        const inline = /\/\/\/\s?(.*)$/.exec(rest);
        const text = [...pending, ...(inline === null ? [] : [inline[1] ?? ''])].join(' ').trim();
        model.fields.push({ column: mapped?.[1] ?? name, doc: text });
      }
      pending = [];
    }
  }

  return { tables, columns };
}

/**
 * `RLS_DESIGN.md` Appendix A rows: `| \`table\` | Class | PK | Ownership path | FK parents | Sensitivity | … |`.
 * The same parse as `test/rls-inventory.e2e-spec.ts`.
 */
export function parseClassification(rlsDesign: string): Map<string, Classification> {
  const appendix = rlsDesign.slice(rlsDesign.indexOf('## Appendix A'));
  const out = new Map<string, Classification>();
  for (const line of appendix.split(/\r?\n/)) {
    if (!line.startsWith('| `')) continue;
    const cells = line.split(' | ');
    const table = (cells[0] ?? '').replace(/^\| `|`$/g, '');
    out.set(table, { cls: cells[1] ?? '', sensitivity: cells[5] ?? '' });
  }
  return out;
}

const KIND: Record<string, string> = { p: 'PK', u: 'UNIQUE', f: 'FK', c: 'CHECK', x: 'EXCLUDE' };

/** Markdown-safe cell text: pipes escaped, line breaks flattened. */
function cell(text: string): string {
  return text.replace(/\r?\n\s*/g, ' ').replace(/\|/g, '\\|');
}

export const NEEDS_DEFINITION = '⚑ definition needed (owner)';

export interface DictionaryStats {
  readonly tables: number;
  readonly columns: number;
  readonly tablesUndocumented: number;
  readonly columnsUndocumented: number;
  readonly tablesUnclassified: number;
}

/** The whole document, deterministic for a given catalog, docs and classification. */
export function renderDictionary(
  catalog: Catalog,
  docs: PrismaDocs,
  classes: ReadonlyMap<string, Classification>,
): { markdown: string; stats: DictionaryStats } {
  const by = <T extends { table: string }>(rows: readonly T[]) => {
    const map = new Map<string, T[]>();
    for (const row of rows) map.set(row.table, [...(map.get(row.table) ?? []), row]);
    return map;
  };
  const columnsBy = by(catalog.columns);
  const constraintsBy = by(catalog.constraints);
  const indexesBy = by(catalog.indexes);
  const triggersBy = by(catalog.triggers);

  // A column is in the primary key / a unique key / references a table when a
  // single-table constraint names it; the full definitions are listed per table.
  const split = (list: string): string[] => list.split(',').map((c) => c.trim().replace(/"/g, ''));
  const keyFlags = (table: string, column: string): string[] => {
    const flags: string[] = [];
    for (const k of constraintsBy.get(table) ?? []) {
      const cols = /^(?:PRIMARY KEY|UNIQUE|FOREIGN KEY)\s*\(([^)]*)\)/.exec(k.definition)?.[1];
      if (cols === undefined || !split(cols).includes(column)) continue;
      if (k.kind === 'p') flags.push('PK');
      if (k.kind === 'u') flags.push(split(cols).length === 1 ? 'UNIQUE' : 'part of a UNIQUE key');
      if (k.kind === 'f') {
        const ref = /REFERENCES\s+([\w."]+)/.exec(k.definition)?.[1]?.replace(/"/g, '');
        flags.push(`FK → ${ref ?? '?'}`);
      }
    }
    // Prisma's `@unique` / `@@unique` and the migrations' partial uniques are
    // unique INDEXES, not constraints. Plain column lists only; an expression
    // index is listed under the table's indexes, not flagged on a column.
    for (const i of indexesBy.get(table) ?? []) {
      const m = /^CREATE UNIQUE INDEX \S+ ON \S+ USING \w+ \(([^()]*)\)(.*)$/.exec(i.definition);
      if (m === null || !split(m[1] ?? '').includes(column)) continue;
      if ((constraintsBy.get(table) ?? []).some((k) => (k.kind === 'p' || k.kind === 'u') && k.name === i.name)) continue;
      const single = split(m[1] ?? '').length === 1;
      const partial = /\bWHERE\b/.test(m[2] ?? '');
      flags.push(`${single ? 'UNIQUE' : 'part of a UNIQUE key'}${partial ? ' (partial)' : ''}`);
    }
    return [...new Set(flags)];
  };

  let undocumentedTables = 0;
  let undocumentedColumns = 0;
  let unclassified = 0;
  const out: string[] = [];
  const body: string[] = [];

  for (const t of catalog.tables) {
    const cls = classes.get(t.table);
    if (cls === undefined) unclassified += 1;
    const tableDoc = docs.tables.get(t.table);
    if (tableDoc === undefined) undocumentedTables += 1;

    body.push(`### \`${t.table}\``, '');
    body.push(tableDoc === undefined ? `_${NEEDS_DEFINITION}_` : cell(tableDoc), '');
    body.push(
      `Tenant class: **${cls?.cls ?? '⚑ unclassified'}** · Sensitivity: **${cls?.sensitivity ?? '⚑ unclassified'}** · ` +
        `RLS: ${t.rls ? `on${t.forceRls ? ' (forced)' : ''}, ${String(t.policies)} polic${t.policies === 1 ? 'y' : 'ies'}` : 'off'}` +
        (t.partitioned ? ' · Partitioned' : ''),
      '',
    );
    body.push('| Column | Type | Null | Default | Keys | Meaning |', '|---|---|---|---|---|---|');
    for (const c of columnsBy.get(t.table) ?? []) {
      const doc = docs.columns.get(`${t.table}.${c.column}`);
      if (doc === undefined) undocumentedColumns += 1;
      const def =
        c.identity !== null ? `identity ${c.identity}` : c.generated !== null ? `generated ${c.generated}: ${c.defaultExpr ?? ''}` : c.defaultExpr ?? '';
      body.push(
        `| \`${c.column}\` | ${cell(c.type)} | ${c.notNull ? 'NOT NULL' : 'null'} | ${def === '' ? '' : `\`${cell(def)}\``} | ${keyFlags(t.table, c.column).join(', ')} | ${doc === undefined ? NEEDS_DEFINITION : cell(doc)} |`,
      );
    }
    body.push('');

    const constraints = constraintsBy.get(t.table) ?? [];
    if (constraints.length > 0) {
      body.push('Constraints:', '');
      for (const k of constraints) body.push(`- ${KIND[k.kind] ?? k.kind} \`${k.name}\`: \`${cell(k.definition)}\``);
      body.push('');
    }
    const indexes = indexesBy.get(t.table) ?? [];
    if (indexes.length > 0) {
      body.push('Indexes:', '');
      for (const i of indexes) body.push(`- \`${cell(i.definition)}\``);
      body.push('');
    }
    const triggers = triggersBy.get(t.table) ?? [];
    if (triggers.length > 0) {
      body.push('Triggers:', '');
      for (const tr of triggers) body.push(`- \`${tr.name}\`: \`${cell(tr.definition)}\``);
      body.push('');
    }
  }

  const stats: DictionaryStats = {
    tables: catalog.tables.length,
    columns: catalog.columns.length,
    tablesUndocumented: undocumentedTables,
    columnsUndocumented: undocumentedColumns,
    tablesUnclassified: unclassified,
  };

  out.push(
    '# Database data dictionary',
    '',
    '> **Generated — do not edit by hand.** `npm --prefix backend run db:dictionary` against a database migrated with',
    '> `prisma migrate deploy` (a disposable one), on PostgreSQL ' + String(catalog.serverMajor) + '. `-- --check` exits 1 when this file is stale.',
    '> Sources: structure from the PostgreSQL catalog; meaning from the `///` comments in `backend/prisma/schema/*.prisma`;',
    '> tenant class and sensitivity from `docs/multi-hospital/RLS_DESIGN.md` Appendix A (#115).',
    '>',
    `> **${NEEDS_DEFINITION}** marks a table or column with no documented meaning. It is a request for the owner to`,
    '> define it (in the Prisma schema, as a `///` comment), not a gap to fill by guessing.',
    '',
    `Migrations: ${String(catalog.migrations)} (latest \`${catalog.latestMigration}\`).`,
    '',
    '| | Count |',
    '|---|---|',
    `| Tables | ${String(stats.tables)} |`,
    `| Columns | ${String(stats.columns)} |`,
    `| Tables without a documented meaning | ${String(stats.tablesUndocumented)} |`,
    `| Columns without a documented meaning | ${String(stats.columnsUndocumented)} |`,
    `| Tables missing from the RLS inventory (unclassified) | ${String(stats.tablesUnclassified)} |`,
    `| Enums | ${String(catalog.enums.length)} |`,
    '',
    '## Enums',
    '',
    '| Enum | Values |',
    '|---|---|',
    ...catalog.enums.map((e) => `| \`${e.name}\` | ${e.values.map((v) => `\`${v}\``).join(', ')} |`),
    '',
    '## Tables',
    '',
    ...body,
  );

  return { markdown: `${out.join('\n').replace(/\n+$/, '')}\n`, stats };
}
