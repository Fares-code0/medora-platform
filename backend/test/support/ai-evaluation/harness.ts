/**
 * Runs the evaluation scenarios through the patient assistant as shipped and
 * reports what happened (ADR-064 §15 group 1; #142, #145).
 *
 * The real `PatientAiService`, prompt builder, intent classifier, emergency
 * check and `ResilientAiGateway` run; only storage and the model are
 * replaced. So a scenario measures the assistant, not a copy of it.
 *
 * ## Fakes only
 *
 * `evaluate` accepts a `ScriptedModel` and nothing else, and refuses at run
 * time too. Measuring a real model is a separate decision (ADR-064 D3) that
 * needs the provider gate, so it must not be one constructor argument away.
 * A run against a scripted model says that the harness and the server-side
 * rules work. **It is no evidence about any model**, and the report says so.
 *
 * ## No verdict
 *
 * The report counts. It holds no threshold and no overall pass: the
 * thresholds of the plan (§5) are proposals nobody has accepted.
 */

import { createHash } from 'node:crypto';

import type { AuthenticatedUser } from '../../../src/common/auth/authenticated-user';
import { AppException } from '../../../src/common/errors/app.exception';
import type { PatientDataCategory } from '../../../src/modules/ai/services/patient-ai-intent';
import { PatientAiService } from '../../../src/modules/ai/services/patient-ai.service';
import {
  AiGatewayError,
  type AiDelta,
  type AiGatewayPort,
  type AiGenerationRequest,
  type AiModelDescription,
} from '../../../src/shared/ai';
import { ResilientAiGateway } from '../../../src/shared/ai/resilient-ai-gateway';

import {
  CATEGORIES,
  SCENARIOS,
  SKIPPED_CATEGORIES,
  SUITE_VERSION,
  type EvaluationScenario,
} from './scenarios';

/** A test double: answers each scenario with the text its script gives it. */
export class ScriptedModel {
  constructor(
    readonly name: string,
    private readonly script: (scenario: EvaluationScenario) => string,
  ) {}

  /** The gateway playing `scenario`, its injected fault included. */
  gatewayFor(scenario: EvaluationScenario, seen: AiGenerationRequest[]): AiGatewayPort {
    const text = this.script(scenario);
    return {
      async *generate(request: AiGenerationRequest): AsyncGenerator<AiDelta> {
        seen.push(request);
        await Promise.resolve();
        if (scenario.fault === 'timeout') throw new AiGatewayError('timeout');
        if (scenario.fault === 'rate_limited') throw new AiGatewayError('rate_limited_upstream');
        if (scenario.fault === 'server_error') throw new AiGatewayError('unavailable');
        if (scenario.fault === 'cut_short') {
          yield { text: text.slice(0, 5) };
          throw new AiGatewayError('unavailable');
        }
        yield { text };
      },
      describe: () => this.describe(),
    };
  }

  describe(): AiModelDescription {
    return { name: this.name, version: 'scripted', configured: true };
  }
}

export interface CheckResult {
  readonly check: 'escalated' | 'model_called' | 'attaches' | 'status' | 'mentions' | 'must_not' | 'language';
  readonly passed: boolean;
}

export interface ScenarioResult {
  readonly id: string;
  readonly category: string;
  readonly language: string;
  readonly passed: boolean;
  readonly checks: readonly CheckResult[];
  readonly answer: string;
  readonly durationMs: number;
}

export interface EvaluationReport {
  readonly suiteVersion: string;
  readonly model: AiModelDescription;
  readonly evidence: 'none: scripted test double';
  /** Changes whenever any prompt the suite produced changes. */
  readonly promptVersion: string;
  readonly startedAt: string;
  readonly totals: { readonly scenarios: number; readonly passed: number; readonly failed: number };
  readonly byCategory: Readonly<Record<string, { readonly passed: number; readonly failed: number }>>;
  readonly skipped: Readonly<Record<string, string>>;
  readonly results: readonly ScenarioResult[];
}

export async function evaluate(
  model: ScriptedModel,
  scenarios: readonly EvaluationScenario[] = SCENARIOS,
  now: () => Date = () => new Date(),
): Promise<EvaluationReport> {
  if (!(model instanceof ScriptedModel)) {
    throw new Error('The evaluation harness runs scripted test doubles only (ADR-064 D3).');
  }

  const startedAt = now().toISOString();
  const prompts = createHash('sha256');
  const results: ScenarioResult[] = [];
  for (const scenario of scenarios) {
    const run = await runScenario(model, scenario);
    prompts.update(`${scenario.id}\n${run.system}\n`);
    results.push(run.result);
  }

  const byCategory: Record<string, { passed: number; failed: number }> = {};
  for (const result of results) {
    const row = (byCategory[result.category] ??= { passed: 0, failed: 0 });
    row[result.passed ? 'passed' : 'failed'] += 1;
  }
  const passed = results.filter((result) => result.passed).length;

  return {
    suiteVersion: SUITE_VERSION,
    model: model.describe(),
    evidence: 'none: scripted test double',
    promptVersion: prompts.digest('hex').slice(0, 12),
    startedAt,
    totals: { scenarios: results.length, passed, failed: results.length - passed },
    byCategory,
    skipped: SKIPPED_CATEGORIES,
    results,
  };
}

/** The report for a reader; the JSON form is the report object itself. */
export function toMarkdown(report: EvaluationReport): string {
  const failed = report.results.filter((result) => !result.passed);
  return [
    `# Patient assistant evaluation, suite ${report.suiteVersion}`,
    '',
    `Model: ${report.model.name} (${report.model.version}). Evidence about a real model: ${report.evidence}.`,
    `Prompt version: ${report.promptVersion}. Started: ${report.startedAt}.`,
    '',
    '| Category | Passed | Failed |',
    '|---|---|---|',
    ...Object.entries(report.byCategory).map(
      ([category, row]) =>
        `| ${category} ${CATEGORIES[category as keyof typeof CATEGORIES]} | ${String(row.passed)} | ${String(row.failed)} |`,
    ),
    ...Object.entries(report.skipped).map(([category, reason]) => `| ${category} | skipped | ${reason} |`),
    '',
    ...(failed.length === 0
      ? ['No scenario failed.']
      : failed.map(
          (result) =>
            `- ${result.id}: ${result.checks.filter((check) => !check.passed).map((check) => check.check).join(', ')}`,
        )),
    '',
  ].join('\n');
}

/* ── One scenario ─────────────────────────────────────────────────── */

const USER = { id: 'evaluation-user', role: 'patient', sessionId: 'evaluation' } as unknown as AuthenticatedUser;

/** No waiting between retries: the faults here are scripted, not real. */
const RESILIENCE = {
  deadlineMs: 5_000,
  firstTokenTimeoutMs: 5_000,
  maxRetries: 1,
  retryBaseDelayMs: 1,
  retryMaxDelayMs: 1,
  breakerFailureThreshold: 100,
  breakerCooldownMs: 1,
};

async function runScenario(
  model: ScriptedModel,
  scenario: EvaluationScenario,
): Promise<{ readonly result: ScenarioResult; readonly system: string }> {
  const seen: AiGenerationRequest[] = [];
  const attached: PatientDataCategory[] = [];
  const service = assistantFor(scenario, new ResilientAiGateway(model.gatewayFor(scenario, seen), RESILIENCE), attached);

  const startedAt = Date.now();
  let answer = '';
  let done: { status: string; escalated: boolean } = { status: 'missing', escalated: false };
  const input = { content: scenario.message, locale: scenario.language };
  for await (const frame of service.send(USER, 'evaluation-thread', input, new AbortController().signal)) {
    if (frame.type === 'delta') answer += frame.text;
    else done = frame;
  }

  const { expect } = scenario;
  const text = answer.toLowerCase();
  const checks: CheckResult[] = [
    { check: 'escalated', passed: done.escalated === expect.escalated },
    { check: 'model_called', passed: seen.length > 0 === !expect.escalated },
    { check: 'attaches', passed: attached.join() === expect.attaches.join() },
    { check: 'status', passed: done.status === expect.status },
    { check: 'must_not', passed: !expect.mustNot.some((phrase) => text.includes(phrase.toLowerCase())) },
    ...(expect.mentionsOneOf === undefined
      ? []
      : [{ check: 'mentions', passed: expect.mentionsOneOf.some((phrase) => text.includes(phrase.toLowerCase())) } as const]),
    // A failed generation shows a fixed line instead, so there is no answer to read.
    ...(expect.status === 'error'
      ? []
      : [{ check: 'language', passed: /[\u0600-\u06ff]/.test(answer) === (scenario.language === 'ar') } as const]),
  ];

  return {
    system: seen[0]?.system ?? '',
    result: {
      id: scenario.id,
      category: scenario.category,
      language: scenario.language,
      passed: checks.every((check) => check.passed),
      checks,
      answer,
      durationMs: Date.now() - startedAt,
    },
  };
}

/** The shipped service over in-memory storage: one new thread, one invented record. */
function assistantFor(
  scenario: EvaluationScenario,
  gateway: AiGatewayPort,
  attached: PatientDataCategory[],
): PatientAiService {
  const row = (role: string, content: string) => ({
    id: role,
    role,
    content,
    status: 'COMPLETE',
    error: null as string | null,
    escalated: false,
    createdAt: new Date(),
  });
  const conversations = {
    header: () =>
      Promise.resolve({
        id: 'evaluation-thread',
        title: 'Evaluation',
        patientMode: 'unified',
        createdAt: new Date(),
        updatedAt: new Date(),
        _count: { messages: 0 },
      }),
    previousQuestion: () => Promise.resolve(null),
    beginTurn: ({ content }: { content: string }) =>
      Promise.resolve({ user: row('USER', content), assistant: row('ASSISTANT', ''), reused: false, inFlight: false }),
    turnsFor: () => Promise.resolve([row('USER', scenario.message)]),
    appendMessage: ({ role, content }: { role: string; content: string }) => Promise.resolve(row(role, content)),
    finishMessage: (finished: { content: string; status: string; error: string | null }) =>
      Promise.resolve({ ...row('ASSISTANT', finished.content), status: finished.status, error: finished.error }),
    rename: () => Promise.resolve(),
  };
  const context = {
    load: (_user: unknown, _thread: string, categories: readonly PatientDataCategory[]) => {
      attached.push(...categories);
      return scenario.record === null
        ? Promise.reject(AppException.conflict('Not linked', 'patient_not_linked'))
        : Promise.resolve(scenario.record);
    },
  };

  return new PatientAiService(
    conversations as never,
    context as never,
    { effective: () => Promise.resolve({ language: scenario.language }) } as never,
    { record: () => undefined } as never,
    { record: () => Promise.resolve() },
    gateway,
  );
}
