/**
 * `npm run db:dictionary [-- --check]` — writes `docs/DATA_DICTIONARY.md` from
 * the database at DATABASE_URL (#115). See `prisma/data-dictionary.ts`.
 *
 * Run it against a DISPOSABLE database freshly migrated with `prisma migrate
 * deploy`: it only reads the catalog, but a dictionary describes the canonical
 * schema, not a drifted copy. `--check` writes nothing and exits 1 when the
 * committed file differs from what this database produces.
 */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { Client } from 'pg';

import { parseClassification, parsePrismaDocs, readCatalog, renderDictionary } from './data-dictionary';

const OUTPUT = resolve('docs/DATA_DICTIONARY.md');

async function main(): Promise<number> {
  const args = process.argv.slice(2);
  const unknown = args.filter((arg) => arg !== '--check');
  if (unknown.length > 0) {
    console.error(`Unknown argument(s): ${unknown.join(' ')}. Usage: db:dictionary [--check]`);
    return 2;
  }
  const url = process.env['DATABASE_URL'];
  if (url === undefined || url === '') {
    console.error('DATABASE_URL is not set (a disposable database migrated with prisma migrate deploy).');
    return 2;
  }

  const schemaDir = resolve('prisma/schema');
  const sources = readdirSync(schemaDir)
    .filter((name) => name.endsWith('.prisma'))
    .sort()
    .map((name) => readFileSync(join(schemaDir, name), 'utf8'));
  const classes = parseClassification(readFileSync(resolve('../docs/multi-hospital/RLS_DESIGN.md'), 'utf8'));

  // pg rejects Prisma's `?schema=` parameter; the dictionary reads `public` only.
  const client = new Client({ connectionString: url.replace(/([?&])schema=[^&]*(&|$)/, '$1').replace(/[?&]$/, '') });
  await client.connect();
  try {
    await client.query('SET default_transaction_read_only = on');
    const { markdown, stats } = renderDictionary(await readCatalog(client), parsePrismaDocs(sources), classes);

    if (args.includes('--check')) {
      let current = '';
      try {
        current = readFileSync(OUTPUT, 'utf8').replace(/\r\n/g, '\n');
      } catch {
        current = '';
      }
      if (current !== markdown) {
        console.error('docs/DATA_DICTIONARY.md is stale: run `npm run db:dictionary` on a freshly migrated database.');
        // Name what differs (#110): the lines only the committed file has
        // (expected, missing from this database) and only this database has.
        const committed = new Set(current.split('\n'));
        const generated = new Set(markdown.split('\n'));
        const missing = [...committed].filter((line) => line !== '' && !generated.has(line));
        const extra = [...generated].filter((line) => line !== '' && !committed.has(line));
        for (const line of missing.slice(0, 20)) console.error(`  - expected, not in this database: ${line}`);
        for (const line of extra.slice(0, 20)) console.error(`  + in this database, not committed: ${line}`);
        const more = Math.max(0, missing.length - 20) + Math.max(0, extra.length - 20);
        if (more > 0) console.error(`  … and ${String(more)} more differing line(s)`);
        return 1;
      }
      console.log('docs/DATA_DICTIONARY.md is up to date.');
      return 0;
    }

    writeFileSync(OUTPUT, markdown);
    console.log(
      `Wrote docs/DATA_DICTIONARY.md: ${String(stats.tables)} tables, ${String(stats.columns)} columns; ` +
        `${String(stats.columnsUndocumented)} columns and ${String(stats.tablesUndocumented)} tables need a definition; ` +
        `${String(stats.tablesUnclassified)} unclassified.`,
    );
    return 0;
  } finally {
    await client.end();
  }
}

main().then(
  (code) => process.exit(code),
  (error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  },
);
