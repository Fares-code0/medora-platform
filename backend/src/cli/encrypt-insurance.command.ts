import {
  EncryptionInterruptedError,
  type EncryptionReport,
  type InsuranceEncryptionService,
  WrongEncryptionKeyError,
} from '../modules/patients/services/insurance-encryption.service';
import {
  ReencryptionBlindError,
  ReencryptionLockedError,
  ReencryptionPoolerDetectedError,
} from '../shared/crypto';

import type { CommandOutput } from './bootstrap-admin.command';

/**
 * The body of `npm run insurance:encrypt`, without the process around it, as
 * in `reencrypt-envelopes.command.ts`. A dry run unless `--confirm` is given.
 */
export const ENCRYPT_INSURANCE_USAGE = [
  'Usage: npm run insurance:encrypt -- [--confirm [--clear-plain [--number-read-through-api]]]',
  '                                    [--batch-size <n>]',
  '',
  'Encrypts the insurance numbers that are still stored in plain text. See',
  'docs/PRODUCTION_SETUP.md §2.2 for the order of a deployment.',
  '',
  '  (no option)       Dry run: report what would be done. Writes nothing.',
  '  --confirm         Encrypt each number, read it back and compare. The plain',
  '                    number stays. Safe to interrupt and to rerun.',
  '  --clear-plain     With --confirm: then remove every plain number whose',
  '                    encrypted one was opened and matches. It cannot be undone',
  '                    and the previous build no longer works after it.',
  '  --number-read-through-api',
  '                    With --clear-plain, and only needed when the run says that it',
  '                    cannot check the key: you opened a number that this',
  '                    command encrypted through the API, and it was right.',
  '  --batch-size <n>  Rows read per page (1-5000, default 200).',
  '',
  'Exit codes: 0 every number is encrypted (and cleared, if asked) · 1 work or',
  'rows that need a person remain, or the run failed · 2 usage · 3 a',
  're-encryption is running · 4 refused: wrong key, hidden rows or unsupported',
  'pooling, nothing written · 5 interrupted.',
].join('\n');

export const ENCRYPT_INSURANCE_EXIT = {
  done: 0,
  incomplete: 1,
  usage: 2,
  locked: 3,
  refused: 4,
  interrupted: 5,
} as const;

const MAX_BATCH_SIZE = 5000;

export interface EncryptInsuranceArgs {
  readonly confirm: boolean;
  readonly clearPlain: boolean;
  readonly numberReadThroughApi: boolean;
  readonly batchSize?: number;
}

export function parseEncryptInsuranceArgs(
  argv: readonly string[],
): EncryptInsuranceArgs | { readonly problem: string | null } {
  let confirm = false;
  let clearPlain = false;
  let numberReadThroughApi = false;
  let batchSize: number | undefined;
  for (let index = 0; index < argv.length; index++) {
    const token = argv[index];
    if (token === '--confirm') confirm = true;
    else if (token === '--clear-plain') clearPlain = true;
    else if (token === '--number-read-through-api') numberReadThroughApi = true;
    else if (token === '--batch-size') {
      const value = argv[++index] ?? '';
      batchSize = /^\d+$/.test(value) ? Number(value) : 0;
      if (batchSize < 1 || batchSize > MAX_BATCH_SIZE) {
        return { problem: `--batch-size needs a whole number from 1 to ${String(MAX_BATCH_SIZE)}` };
      }
    } else if (token === '--help' || token === '-h') return { problem: null };
    else return { problem: `Unknown argument: ${String(token)}` };
  }
  if (clearPlain && !confirm) return { problem: '--clear-plain needs --confirm. Nothing was done.' };
  if (numberReadThroughApi && !clearPlain) {
    return { problem: '--number-read-through-api needs --clear-plain. Nothing was done.' };
  }
  return { confirm, clearPlain, numberReadThroughApi, ...(batchSize === undefined ? {} : { batchSize }) };
}

export interface EncryptInsuranceApplication {
  readonly service: InsuranceEncryptionService;
  close(): Promise<void>;
}

export async function runEncryptInsuranceCommand(
  argv: readonly string[],
  open: () => Promise<EncryptInsuranceApplication>,
  out: CommandOutput,
  signal?: AbortSignal,
): Promise<number> {
  const args = parseEncryptInsuranceArgs(argv);
  if ('problem' in args) {
    if (args.problem !== null) out.error(`${args.problem}\n`);
    out.error(ENCRYPT_INSURANCE_USAGE);
    return ENCRYPT_INSURANCE_EXIT.usage;
  }

  const app = await open();
  try {
    const report = await app.service.run({ ...args, ...(signal === undefined ? {} : { signal }) });
    for (const line of describeEncryption(report)) out.log(line);
    return report.done ? ENCRYPT_INSURANCE_EXIT.done : ENCRYPT_INSURANCE_EXIT.incomplete;
  } catch (error) {
    // Messages written here, without data. Anything else goes to `finishCli`,
    // which withholds a database error's text.
    if (error instanceof ReencryptionLockedError) {
      out.error(error.message);
      return ENCRYPT_INSURANCE_EXIT.locked;
    }
    if (
      error instanceof WrongEncryptionKeyError ||
      error instanceof ReencryptionBlindError ||
      error instanceof ReencryptionPoolerDetectedError
    ) {
      out.error(error.message);
      return ENCRYPT_INSURANCE_EXIT.refused;
    }
    if (error instanceof EncryptionInterruptedError) {
      out.error(error.message);
      return ENCRYPT_INSURANCE_EXIT.interrupted;
    }
    throw error;
  } finally {
    await app.close();
  }
}

/** Counts, and the ids of rows that need a person. Never a number. */
export function describeEncryption(report: EncryptionReport): string[] {
  const { counts } = report;
  const lines = [
    `${report.confirm ? 'Run' : 'Dry run (nothing was written)'} ${report.runId}: ${String(counts.scanned)} row(s) read.`,
    `${String(counts.sealed)} ${report.confirm ? 'encrypted' : 'to encrypt'} · ${String(counts.alreadySealed)} already encrypted and verified · ${String(counts.cleared)} plain number(s) removed · ${String(counts.changed)} changed or deleted meanwhile`,
    `${String(counts.duplicate)} duplicate(s) · ${String(counts.mismatched)} mismatched · ${String(counts.unreadable)} unreadable`,
    `Now: ${String(report.notEncrypted)} row(s) without an encrypted number, ${String(report.plainRemaining)} with a plain one.`,
  ];
  if (report.problemIds.length > 0) {
    const total = counts.duplicate + counts.mismatched + counts.unreadable;
    const more = total - report.problemIds.length;
    lines.push(
      `Left untouched, a person must look at them (patient_insurance.id): ${report.problemIds.join(', ')}${more > 0 ? ` and ${String(more)} more` : ''}`,
    );
  }
  if (report.keyUnproven && report.plainRemaining > 0) {
    lines.push(
      'No encrypted value other than insurance numbers is stored, so the key could not be checked. Before --clear-plain, open a number that this command encrypted through the API. If it is right, add --number-read-through-api.',
    );
  }
  if (report.clearRefused && report.plainRemaining > 0) lines.push('For the reason above, no plain number was removed.');
  if (counts.cleared > 0) {
    lines.push(
      'Last step, as the owner of the table: VACUUM (FULL, ANALYZE) public.patient_insurance. Until then its file and planner statistics can still hold plain numbers. An open transaction elsewhere on the server keeps them in the file: add VERBOSE, and repeat it until it reports "0 dead row versions cannot be removed yet".',
    );
  }
  return lines;
}
