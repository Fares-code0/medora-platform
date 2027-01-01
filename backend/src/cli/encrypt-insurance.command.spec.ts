import { describe, expect, it, vi } from 'vitest';

import {
  ENCRYPT_INSURANCE_EXIT,
  parseEncryptInsuranceArgs,
  runEncryptInsuranceCommand,
} from './encrypt-insurance.command';

describe('insurance:encrypt arguments', () => {
  it('is a dry run unless --confirm is given', () => {
    expect(parseEncryptInsuranceArgs([])).toEqual({
      confirm: false,
      clearPlain: false,
      numberReadThroughApi: false,
    });
    expect(parseEncryptInsuranceArgs(['--batch-size', '50'])).toEqual({
      confirm: false,
      clearPlain: false,
      numberReadThroughApi: false,
      batchSize: 50,
    });
    expect(parseEncryptInsuranceArgs(['--clear-plain', '--confirm'])).toEqual({
      confirm: true,
      clearPlain: true,
      numberReadThroughApi: false,
    });
    expect(
      parseEncryptInsuranceArgs(['--confirm', '--clear-plain', '--number-read-through-api']),
    ).toEqual({ confirm: true, clearPlain: true, numberReadThroughApi: true });
  });

  it.each([
    [['--clear-plain'], /needs --confirm/],
    [['--confirm', '--number-read-through-api'], /needs --clear-plain/],
    [['--batch-size', '0'], /whole number/],
    [['--batch-size', '5001'], /whole number/],
    [['--batch-size', '--confirm'], /whole number/],
    [['--batch-size'], /whole number/],
    [['--Confirm'], /Unknown argument/],
    [['--help'], null],
  ])('%j opens nothing and exits 2', async (argv, problem) => {
    const open = vi.fn();
    const error = vi.fn();
    const code = await runEncryptInsuranceCommand(argv, open, { log: vi.fn(), error });
    expect(code).toBe(ENCRYPT_INSURANCE_EXIT.usage);
    expect(open).not.toHaveBeenCalled();
    if (problem !== null) expect(error.mock.calls[0]?.[0]).toMatch(problem);
  });
});
