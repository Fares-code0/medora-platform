import { describe, expect, it } from 'vitest';

import { classifySchedulerOwnership } from './job-topology';

describe('classifySchedulerOwnership (#138)', () => {
  const cases = [
    // driver, enabled, declared -> topology
    ['inline', false, false, 'disabled'],
    ['inline', false, true, 'disabled'],
    ['bullmq', false, false, 'disabled'],
    ['bullmq', false, true, 'disabled'],
    ['bullmq', true, false, 'broker'],
    ['bullmq', true, true, 'broker'],
    ['inline', true, true, 'single-instance-declared'],
    ['inline', true, false, 'unsafe-unknown'],
  ] as const;

  it.each(cases)('%s enabled=%s declared=%s -> %s', (driver, enabled, declared, topology) => {
    expect(
      classifySchedulerOwnership({ driver, enabled, inlineSingleInstance: declared }),
    ).toEqual({ driver, firingEnabled: enabled, topology });
  });
});
