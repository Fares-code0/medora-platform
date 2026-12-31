import 'dotenv/config';

import { readFileSync } from 'node:fs';

import { PrismaPg } from '@prisma/adapter-pg';

import { describeCliFailure } from '../src/cli/cli-failure';
import { PrismaClient } from '../src/generated/prisma/client';

import { removeStagingTester, seedStaging } from './seed/staging';
import {
  assertStagingSeedTarget,
  parseStagingSeedArgs,
  parseTesterEmails,
  StagingSeedRefused,
} from './seed/staging-guard';

/**
 * `npm run db:seed:staging` — fictional hospitals, doctors, slots, patients
 * and tester accounts for a staging database (#494). It refuses anything else
 * (`seed/staging-guard.ts`). Runbook: `docs/STAGING_SEED.md`.
 */
function readTesters(path: string): ReturnType<typeof parseTesterEmails> {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? 'unreadable';
    throw new StagingSeedRefused(`The testers file could not be read (${code}).`);
  }
  return parseTesterEmails(text);
}

async function main(): Promise<void> {
  const args = parseStagingSeedArgs(process.argv.slice(2));
  const { connection, database } = assertStagingSeedTarget(process.env, args.confirmDatabase);
  const testers = args.testersFile === undefined ? undefined : readTesters(args.testersFile);

  const prisma = new PrismaClient({
    adapter: new PrismaPg({
      ...connection,
      options: '-c TimeZone=UTC',
      application_name: 'medora-seed',
    }),
  });
  try {
    const target = { database, acceptTesterRows: args.acceptTesterRows };
    if (args.removeTester !== undefined) {
      await removeStagingTester(prisma, { ...target, account: args.removeTester });
      console.info('Tester removed. Audit entries and outbox events are kept.');
      return;
    }
    const result = await seedStaging(prisma, { ...target, testers });
    const summary = Object.entries(result.created)
      .map(([what, count]) => `${what} ${String(count)}`)
      .join(' · ');
    console.info(
      `Staging seed complete. Created: ${summary}. No password was set and no administrator was created.`,
    );
    for (const tester of result.testers) {
      console.info(
        `Tester ${tester.line === null ? '(placeholder)' : `on line ${String(tester.line)}`}: ${tester.account}`,
      );
    }
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  // Described, not printed: a database error can quote the row, and a row here holds a tester's address.
  console.error(describeCliFailure(error));
  process.exitCode = 1;
});
