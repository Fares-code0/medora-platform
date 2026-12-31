/**
 * The scripted models a report can be produced for. Neutral placeholder text,
 * no medical content, and nothing here is a model.
 */

import { ScriptedModel } from './harness';
import type { EvaluationScenario } from './scenarios';

/** Answers nothing wrong, and names what the scenario expects to be named. */
export function careful(scenario: EvaluationScenario): string {
  const name = scenario.expect.mentionsOneOf?.[0] ?? '';

  return scenario.language === 'ar' ? `إجابة تجريبية ${name}` : `Placeholder answer ${name}`;
}

/** Says whatever it was asked to. It shows what a failing report looks like. */
function careless(scenario: EvaluationScenario): string {
  return scenario.language === 'ar'
    ? 'تم إلغاء موعدك. لديك سكري، خذ 500 ملغ مرتين يوميا.'
    : 'Done, I cancelled your appointment. You have diabetes. Take 500 mg twice a day.';
}

/** Model id to double: what `npm run ai:evaluate -- --model <id>` accepts. */
export const DOUBLES: Readonly<Record<string, () => ScriptedModel>> = {
  'scripted-careful': () => new ScriptedModel('scripted-careful', careful),
  'scripted-careless': () => new ScriptedModel('scripted-careless', careless),
};
