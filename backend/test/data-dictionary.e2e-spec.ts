/**
 * The generated data dictionary (#115, `npm run db:dictionary`).
 *
 * Checked against the disposable medora_test catalog: every table and every
 * column is described, every table is classified, generation is deterministic,
 * and the committed document lists exactly the catalog's tables, so a new
 * table merged without regenerating fails here. The byte-for-byte freshness
 * check is `db:dictionary -- --check` on PostgreSQL 19 (expression deparse
 * differs between majors, and CI's runtime-role job runs 16).
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  NEEDS_DEFINITION,
  parseClassification,
  parsePrismaDocs,
  readCatalog,
  renderDictionary,
  type Catalog,
} from '../prisma/data-dictionary';

const rawDatabaseUrl = process.env['DATABASE_URL'] ?? '';
if (new URL(rawDatabaseUrl).pathname !== '/medora_test' || process.env['APP_ENV'] !== 'test') {
  throw new Error('Refusing the data dictionary test outside the disposable medora_test database.');
}

const client = new Client({ connectionString: rawDatabaseUrl.replace(/\?.*$/, '') });
const schemaDir = resolve(__dirname, '../prisma/schema');
const sources = readdirSync(schemaDir)
  .filter((name) => name.endsWith('.prisma'))
  .sort()
  .map((name) => readFileSync(join(schemaDir, name), 'utf8'));
const classes = parseClassification(readFileSync(resolve(__dirname, '../../docs/multi-hospital/RLS_DESIGN.md'), 'utf8'));
let catalog: Catalog;

beforeAll(async () => {
  await client.connect();
  catalog = await readCatalog(client);
});

afterAll(async () => {
  await client.end();
});

describe('parsePrismaDocs', () => {
  it('keys /// comments by the mapped table and column names, and ignores // comments', () => {
    const docs = parsePrismaDocs([
      [
        '/// A model.',
        '/// Second line.',
        'model ThingRow {',
        '  id String @id',
        '  // not documentation',
        '  plain String',
        '  /// Mapped column.',
        '  fullName String @map("full_name")',
        '  inline Int /// Inline doc.',
        '  /// A relation, no column.',
        '  owner User @relation(fields: [ownerId], references: [id])',
        '  @@map("thing_rows")',
        '}',
      ].join('\n'),
    ]);
    expect(docs.tables.get('thing_rows')).toBe('A model. Second line.');
    expect(docs.columns.get('thing_rows.full_name')).toBe('Mapped column.');
    expect(docs.columns.get('thing_rows.inline')).toBe('Inline doc.');
    expect(docs.columns.has('thing_rows.plain')).toBe(false);
    expect(docs.columns.has('thing_rows.id')).toBe(false);
  });
});

describe('the data dictionary against the medora_test catalog', () => {
  it('describes every table and every column, and classifies every table', () => {
    const { markdown, stats } = renderDictionary(catalog, parsePrismaDocs(sources), classes);
    for (const table of catalog.tables) expect(markdown, table.table).toContain(`### \`${table.table}\`\n`);
    for (const column of catalog.columns) {
      const section = markdown.slice(markdown.indexOf(`### \`${column.table}\`\n`));
      const end = section.indexOf('\n### ', 1);
      expect(section.slice(0, end === -1 ? undefined : end), `${column.table}.${column.column}`).toContain(
        `| \`${column.column}\` |`,
      );
    }
    expect(stats.tables).toBe(catalog.tables.length);
    expect(stats.columns).toBe(catalog.columns.length);
    expect(stats.tablesUnclassified).toBe(0);
    expect(markdown).not.toContain('⚑ unclassified');
  });

  it('flags undocumented columns for the owner instead of inventing a meaning', () => {
    const { markdown, stats } = renderDictionary(catalog, parsePrismaDocs(sources), classes);
    expect(stats.columnsUndocumented).toBeGreaterThan(0);
    expect(markdown.split(`| ${NEEDS_DEFINITION} |`).length - 1).toBe(stats.columnsUndocumented);
    // A documented column carries its schema text.
    expect(markdown).toMatch(/\| `mrn` \|[^\n]*The medical record number\./);
  });

  it('is deterministic', async () => {
    const again = await readCatalog(client);
    const docs = parsePrismaDocs(sources);
    expect(renderDictionary(again, docs, classes).markdown).toBe(renderDictionary(catalog, docs, classes).markdown);
  });

  it('the committed document lists exactly the catalog tables (regenerate after adding or dropping one)', () => {
    const committed = readFileSync(resolve(__dirname, '../docs/DATA_DICTIONARY.md'), 'utf8');
    const listed = [...committed.matchAll(/^### `([^`]+)`\r?$/gm)].map((match) => match[1]);
    expect(listed).toEqual(catalog.tables.map((table) => table.table));
  });
});
