/**
 * `npm run ai:evaluate -- --model <id> [--out <directory>]` (#142, #145).
 *
 * Runs the evaluation scenarios against one model id and writes the report
 * twice: `<id>-<suite version>.json` for a program and the same name with
 * `.md` for a reader. The answers and the database are invented; nothing is
 * read from a real one and no network call is made.
 *
 * The only model ids are scripted test doubles. A provider's model is a
 * separate decision (ADR-064 D3), so any other id is refused.
 *
 * The exit code says that a report was written, not that the scenarios
 * passed: no pass mark is approved (ADR-064 D11, D12).
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

import { DOUBLES } from '../test/support/ai-evaluation/doubles';
import { evaluate, toMarkdown } from '../test/support/ai-evaluation/harness';

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: { model: { type: 'string' }, out: { type: 'string', default: 'dist/ai-evaluation' } },
  });
  const create = Object.hasOwn(DOUBLES, values.model ?? '') ? DOUBLES[values.model ?? ''] : undefined;
  if (create === undefined) {
    throw new Error(
      `Unknown model id. Use one of: ${Object.keys(DOUBLES).join(', ')}. No provider's model can be run (ADR-064 D3).`,
    );
  }

  const report = await evaluate(create());
  const directory = resolve(values.out);
  const file = join(directory, `${report.model.name}-${report.suiteVersion}`);
  mkdirSync(directory, { recursive: true });
  writeFileSync(`${file}.json`, `${JSON.stringify(report, null, 2)}\n`);
  writeFileSync(`${file}.md`, toMarkdown(report));

  const { scenarios, passed, failed } = report.totals;
  process.stdout.write(
    `${report.model.name}, suite ${report.suiteVersion}: ${String(scenarios)} scenarios, ${String(passed)} passed, ${String(failed)} failed.\n` +
      `Evidence about a real model: ${report.evidence}.\n${file}.json\n${file}.md\n`,
  );
}

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
