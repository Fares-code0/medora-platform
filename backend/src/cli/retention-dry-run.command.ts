
import { runAsSystem } from '../shared/database/tenant-context';
import { createCliContext } from './cli-failure';
import { RetentionService } from './retention-dry-run.service';

import { RetentionDryRunCliModule } from './retention-dry-run.module';

export interface RetentionDryRunApplication {
  readonly service: Pick<RetentionService, 'categories' | 'dryRun' | 'report' | 'preview'>;
  close(): Promise<void>;
}

export interface CommandOutput {
  log(line: string): void;
  error(line: string): void;
}

export const EXIT_BAD_ARGS = 2;

export interface DryRunArgs {
  readonly category: string | null;
  readonly runKey: string | undefined;
  /** `--preview`: evaluate through the read-only function and record nothing. */
  readonly preview: boolean;
}

/** `--category <name>` (default: every category, one run each) and `--run-key <key>` (retry-safe). */
export function parseArgs(argv: readonly string[]): DryRunArgs | null {
  let category: string | null = null;
  let runKey: string | undefined;
  let preview = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const value = argv[i + 1];
    if (arg === '--category' && value !== undefined) {
      category = value;
      i += 1;
    } else if (arg === '--run-key' && value !== undefined) {
      runKey = value;
      i += 1;
    } else if (arg === '--all') {
      category = null;
    } else if (arg === '--preview') {
      preview = true;
    } else {
      return null;
    }
  }
  return { category, runKey, preview };
}

export async function openRetentionDryRun(): Promise<RetentionDryRunApplication> {
  // #301: a DI failure is rethrown to `finishCli`, reported redacted.
  const app = await createCliContext(RetentionDryRunCliModule.forEnv());
  return { service: app.get(RetentionService), close: () => app.close() };
}

/**
 * `npm run retention:dry-run [-- --category <name>] [--run-key <key>]`.
 * Counts only — candidates, held, oldest record, policy state, hold status,
 * proposed action and the reason (eligible / ineligible) per category and
 * hospital — under an explicit signed system scope. Deletes nothing;
 * `--preview` additionally records nothing.
 */
export async function runRetentionDryRunCommand(
  argv: readonly string[],
  open: () => Promise<RetentionDryRunApplication>,
  out: CommandOutput,
): Promise<number> {
  const args = parseArgs(argv);
  if (args === null) {
    out.error('usage: retention:dry-run [--category <name> | --all] [--run-key <key>] [--preview]');
    return EXIT_BAD_ARGS;
  }
  const app = await open();
  try {
    const categories = args.category === null ? await runAsSystem(() => app.service.categories()) : [args.category];
    const report = [];
    for (const category of categories) {
      if (args.preview) {
        // Read-only: nothing is recorded.
        report.push(...(await runAsSystem(() => app.service.preview(category))));
        continue;
      }
      // One category per run; the unique key is (category, run key).
      const id = await runAsSystem(() => app.service.dryRun(category, args.runKey));
      report.push(...(await runAsSystem(() => app.service.report(id))));
    }
    out.log(JSON.stringify({ mode: 'dry_run', destructive: false, recorded: !args.preview, report }, null, 2));
    return 0;
  } finally {
    await app.close();
  }
}
