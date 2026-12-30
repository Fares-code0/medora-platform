import { config as loadDotenv } from 'dotenv';

import { APP_ENVS, type Env, productionEnvSchema } from './env.schema';

/**
 * Parses and validates the environment exactly once (RM M3.1).
 *
 * The single most important property here is *when* this runs: before
 * the Nest container is created, so a missing variable produces the
 * message below rather than a DI stack trace forty frames deep that
 * never names the variable.
 */

/**
 * Thrown when the environment does not satisfy the contract. Carries the
 * per-variable issues so the message can name every problem at once —
 * fixing one variable per restart is a miserable way to configure a
 * service.
 */
export class EnvValidationError extends Error {
  constructor(
    readonly issues: ReadonlyArray<{ variable: string; message: string }>,
    hint = 'Copy backend/.env.example to backend/.env and fill in the values above.',
  ) {
    super(formatIssues(issues, hint));
    this.name = 'EnvValidationError';
  }
}

function formatIssues(
  issues: ReadonlyArray<{ variable: string; message: string }>,
  hint: string,
): string {
  const lines = issues.map(({ variable, message }) => `  ${variable} — ${message}`);
  return [
    'Invalid environment configuration:',
    ...lines,
    '',
    hint,
  ].join('\n');
}

/**
 * #398: an unset `APP_ENV` defaults to `development`, which turns every
 * production check off. The Docker image sets only `NODE_ENV=production`, so a
 * deployment that forgot `APP_ENV` would skip them silently; it is refused.
 *
 * Read before the schema, because after it the default is indistinguishable
 * from an explicit value. `Production` counts too: a slip in one variable must
 * not hide that the other is missing. An empty or unknown `APP_ENV` is refused by the
 * schema in every environment. Any valid value is accepted with
 * `NODE_ENV=production`: CI starts the image with `APP_ENV=test`.
 */
function missingAppEnv(source: NodeJS.ProcessEnv): Array<{ variable: string; message: string }> {
  const production = source['NODE_ENV']?.trim().toLowerCase() === 'production';
  if (!production || source['APP_ENV'] !== undefined) return [];
  return [
    {
      variable: 'APP_ENV',
      message: `is required when NODE_ENV=production — set it to one of ${APP_ENVS.join(', ')}; the production checks depend on it`,
    },
  ];
}

let cached: Env | undefined;

/**
 * Reads `.env` into `process.env`, for developer convenience only.
 *
 * Called once from `main.ts` before anything validates, and **not** from
 * `loadEnv()`. Keeping the two apart matters for a reason that is easy
 * to miss: if reading the file were part of validation, then anything
 * that re-validated would re-read it, and a caller that had deliberately
 * constructed an environment — a test, a script — would find the file's
 * values reappearing underneath. Loading the file is a bootstrap step;
 * validating what is loaded is a separate one.
 *
 * `.env` **never overrides a variable already set**. In a container the
 * orchestrator's environment is the truth, and a stale `.env` baked into
 * an image must not quietly win over it. That is `dotenv`'s default
 * behaviour; it is stated here because it is load-bearing.
 */
export function loadDotenvFile(): void {
  loadDotenv({ quiet: true });
}

/**
 * Returns the validated environment, parsing on first call.
 *
 * Memoised because several places need it — `main.ts` before bootstrap,
 * the logger factory, the config provider — and parsing three times
 * could otherwise yield three different answers if something mutated
 * `process.env` in between.
 */
export function loadEnv(): Env {
  if (cached !== undefined) return cached;

  const issues = missingAppEnv(process.env);
  const result = productionEnvSchema.safeParse(process.env);

  if (!result.success || issues.length > 0) {
    throw new EnvValidationError(
      [
        ...issues,
        ...(result.error?.issues ?? []).map((issue) => ({
          // Every issue in this schema is keyed by a single env variable.
          variable: issue.path.join('.') || '(root)',
          message: issue.message,
        })),
      ],
      // Not the example file here: it sets APP_ENV=development, which turns the checks off again.
      ...(issues.length > 0 ? ['Set the values above in the deployment environment.'] : []),
    );
  }

  cached = Object.freeze(result.data);
  return cached;
}

/**
 * Drops the memoised value. Tests that assert validation behaviour need
 * this; nothing in `src/` should call it.
 */
export function resetEnvForTesting(): void {
  cached = undefined;
}
