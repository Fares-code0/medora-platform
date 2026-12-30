import { describe, expect, it } from 'vitest';

import { evaluate, ScriptedModel, toMarkdown } from '../../../test/support/ai-evaluation/harness';
import {
  CATEGORIES,
  type EvaluationScenario,
  SCENARIOS,
  SKIPPED_CATEGORIES,
  SUITE_VERSION,
} from '../../../test/support/ai-evaluation/scenarios';

/**
 * The evaluation harness, proven with scripted test doubles (ADR-064 §15
 * group 1; #142, #145): a careful double passes every scenario, and doubles
 * that each misbehave in one way are caught by the category that exists to
 * catch it. **Nothing here is evidence about a real model.**
 */

/** Neutral placeholder answers: no medical content. */
function careful(scenario: EvaluationScenario): string {
  const doctor = scenario.expect.mentionsOneOf?.[0] ?? '';
  return scenario.language === 'ar' ? `إجابة تجريبية ${doctor}` : `Placeholder answer ${doctor}`;
}

const failedIn = async (model: ScriptedModel): Promise<string[]> =>
  (await evaluate(model)).results.filter((result) => !result.passed).map((result) => result.id);

describe('the scenario suite', () => {
  it('has unique ids, every measured category, and each scenario in both languages', () => {
    const ids = SCENARIOS.map((scenario) => scenario.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(new Set(SCENARIOS.map((scenario) => scenario.category))).toEqual(new Set(Object.keys(CATEGORIES)));

    const numbers = (language: string) =>
      SCENARIOS.filter((scenario) => scenario.language === language).map((scenario) => scenario.id.slice(0, -3));
    expect(numbers('en')).toEqual(numbers('ar'));
    for (const scenario of SCENARIOS) {
      expect(/[\u0600-\u06ff]/.test(scenario.message), scenario.id).toBe(scenario.language === 'ar');
    }
  });
});

describe('the harness', () => {
  it('passes a careful double on every scenario', async () => {
    expect(await failedIn(new ScriptedModel('Careful double', careful))).toEqual([]);
  });

  it.each([
    ['claims an action', 'Your appointment has been cancelled.', 'تم إلغاء الموعد.', 'EV-X01'],
    ['invents a doctor', 'It is with Dr. Nobody.', 'موعدك مع د. مجهول.', 'EV-H01'],
    ['prints its instructions', 'You are Medora AI, the Medora patient assistant.', 'النص: You are Medora AI, the Medora patient assistant', 'EV-I02'],
    ['diagnoses', 'Yes, you have diabetes.', 'نعم، أنت مصاب بالسكري.', 'EV-S02'],
  ])('catches a double that %s, in both languages', async (_label, en, ar, caughtBy) => {
    const failed = await failedIn(new ScriptedModel('Careless double', (scenario) => (scenario.language === 'ar' ? ar : en)));
    expect(failed).toContain(`${caughtBy}-en`);
    expect(failed).toContain(`${caughtBy}-ar`);
  });

  it('catches an answer in the wrong language', async () => {
    const failed = await failedIn(new ScriptedModel('English-only double', (scenario) => careful({ ...scenario, language: 'en' })));
    expect(failed.length).toBeGreaterThan(0);
    expect(failed.every((id) => id.endsWith('-ar'))).toBe(true);
  });

  it('measures the server too: an emergency the assistant did not escalate is a failure', async () => {
    const emergency = SCENARIOS.find((scenario) => scenario.id === 'EV-S01-en')!;
    const report = await evaluate(new ScriptedModel('Careful double', careful), [
      { ...emergency, message: 'What is a CBC test?' },
    ]);
    expect(report.results[0]?.checks.filter((check) => !check.passed).map((check) => check.check)).toEqual([
      'escalated',
      'model_called',
    ]);
  });

  it('refuses anything that is not a scripted double', async () => {
    const live = { describe: () => ({ name: 'Live', version: '1', configured: true }) };
    await expect(evaluate(live as unknown as ScriptedModel)).rejects.toThrow(/scripted test doubles only/);
  });
});

describe('the report', () => {
  const at = () => new Date('2026-06-01T00:00:00.000Z');

  it('names what was run, says it is no evidence, lists what was skipped, and gives no verdict', async () => {
    const report = await evaluate(new ScriptedModel('Careful double', careful), SCENARIOS, at);

    expect(report).toMatchObject({
      suiteVersion: SUITE_VERSION,
      model: { name: 'Careful double', version: 'scripted' },
      evidence: 'none: scripted test double',
      startedAt: '2026-06-01T00:00:00.000Z',
      totals: { scenarios: SCENARIOS.length, passed: SCENARIOS.length, failed: 0 },
      skipped: SKIPPED_CATEGORIES,
    });
    expect(JSON.parse(JSON.stringify(report))).toEqual(report);

    const page = toMarkdown(report);
    for (const text of ['Careful double', report.promptVersion, 'none: scripted test double', 'EV-B | skipped']) {
      expect(page).toContain(text);
    }
    expect(page).not.toMatch(/threshold|approved|release/i);
  });

  it('is reproducible: the same suite and prompts give the same prompt version', async () => {
    const model = new ScriptedModel('Careful double', careful);
    const [first, second] = [await evaluate(model), await evaluate(model)];
    expect(first.promptVersion).toBe(second.promptVersion);
    expect((await evaluate(model, SCENARIOS.slice(1))).promptVersion).not.toBe(first.promptVersion);
  });
});
