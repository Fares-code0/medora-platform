import { describe, expect, it } from 'vitest';

import { envSchema, productionEnvSchema } from './env.schema';

/**
 * #55 / #301 (O4): `main.ts` prints an `EnvValidationError`'s message with
 * `console.error` before any logger exists. That message is each variable's
 * name and its validator's message — so it is safe only while no validator
 * message quotes the value it refused (a `DATABASE_URL` password, a JWT
 * secret, an encryption key).
 *
 * Every variable is given each of several invalid shapes carrying a marker;
 * the marker may appear in a message only for the variables listed here,
 * whose values are operator network configuration, not secrets or patient
 * data. A new validator that echoes its input fails this spec.
 */
const MARK = 'ZQXSYNTHETICMARK';

/** `TRUST_PROXY` names the entry it could not parse — a proxy address. */
const MAY_ECHO = new Set(['TRUST_PROXY']);

const SHAPES = [
  MARK,
  `${MARK}://x`,
  `https://${MARK}.example`,
  `${MARK}:1`,
  `postgres://user:${MARK}@host/db`,
  `1${MARK}`,
  `a,${MARK}`,
  ` ${MARK} `,
];

describe('environment validation messages do not echo values (#55, O4)', () => {
  it('no variable but the allow-listed ones quotes its refused value', () => {
    const keys = Object.keys(envSchema.shape);
    expect(keys.length).toBeGreaterThan(50);

    const echoed = new Set<string>();
    for (const shape of SHAPES) {
      const env = Object.fromEntries(keys.map((key) => [key, shape]));
      for (const schema of [envSchema, productionEnvSchema]) {
        const result = schema.safeParse(env);
        if (result.success) continue;
        for (const issue of result.error.issues) {
          if (issue.message.includes(MARK)) echoed.add(issue.path.join('.'));
        }
      }
    }

    expect([...echoed].filter((key) => !MAY_ECHO.has(key))).toEqual([]);
  });
});
