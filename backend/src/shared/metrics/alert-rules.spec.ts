/**
 * `docs/runbooks/alerts/medora.rules.yml` watches metrics by name. A renamed
 * metric would leave its alert silent for good, and silence looks healthy.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

const read = (path: string): string => readFileSync(resolve(__dirname, path), 'utf8');

describe('alert rules', () => {
  it('watch only metrics that the API reports', () => {
    const rules = read('../../../../docs/runbooks/alerts/medora.rules.yml');
    const source = ['metrics.registry.ts', 'rate-limit-metrics.ts', 'ai-gateway-metrics.ts'].map((file) => read(`./${file}`)).join('\n');
    const watched = [...new Set(rules.match(/\bmedora_[a-z_]+/g))];
    expect(watched.length).toBeGreaterThan(4);
    expect(watched.filter((name) => !new RegExp(`\\b${name}\\b`).test(source))).toEqual([]);
  });
});
