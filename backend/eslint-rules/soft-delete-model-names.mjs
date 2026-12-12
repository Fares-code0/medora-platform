// The soft-deleted models, read from the Prisma schema (never hand-listed).
//
// A model is soft-deleted when its block declares a `deletedAt` field. The
// list is derived at lint start-up so a model added later is covered with no
// edit here; `test/soft-delete-write-lint.e2e-spec.ts` proves the derivation
// agrees with the generated client's own metadata.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const SCHEMA_DIR = join(import.meta.dirname, '..', 'prisma', 'schema');

/** @returns {string[]} model names (PascalCase), sorted. */
export function softDeletedModelNames(schemaDir = SCHEMA_DIR) {
  const names = [];
  for (const file of readdirSync(schemaDir).filter((f) => f.endsWith('.prisma')).sort()) {
    const source = readFileSync(join(schemaDir, file), 'utf8');
    for (const match of source.matchAll(/^model\s+(\w+)\s*\{([\s\S]*?)^\}/gm)) {
      const [, name, body] = match;
      if (/^\s*deletedAt\s/m.test(body)) names.push(name);
    }
  }
  return names.sort();
}

/** The Prisma client delegate name of a model: first letter lower-cased. */
export const delegateName = (model) => model.charAt(0).toLowerCase() + model.slice(1);
