/**
 * Encrypts the insurance numbers stored before encryption existed (#410):
 * the body of `npm run insurance:encrypt`, run by an operator, never on a
 * schedule. The order of a deployment is in PRODUCTION_SETUP.md §2.2.
 *
 * 1. **Seal.** Each row with only a plain number gets its ciphertext and
 *    digest, in a transaction of its own. The row is read back and opened in
 *    that transaction. Unless the result is the plain number, it rolls back.
 *    The plain number stays, so the previous build still works.
 * 2. **Clear**, only when asked and only when step 1 left nothing to resolve,
 *    and not under a key nothing confirms. The rows this command wrote are no
 *    confirmation: a wrong key opens them too. If they are the only encrypted
 *    values, the operator must say that the API opened one.
 *    Each ciphertext is opened and compared again under the row's lock before
 *    the plain number next to it is removed.
 *
 * Safe to stop and to rerun: a row is either done or untouched. A row that
 * needs a person (a number the patient has twice, a ciphertext that does not
 * open or says something else) is counted, named by its row id and left alone.
 *
 * It holds the re-encryption lock, so it never overlaps a key rotation, and it
 * refuses to start under a key that opens nothing already stored.
 */

import { randomUUID } from 'node:crypto';

import { Injectable } from '@nestjs/common';

import { TransactionalAuditWriter } from '../../../shared/audit';
import {
  EnvelopeReencryptionService,
  EnvelopeService,
  type HeldLock,
  openPolicyNumber,
  policyNumberDigests,
  PolicyNumberUnreadableError,
  ReencryptionLock,
  ReencryptionLockedError,
  sealPolicyNumber,
} from '../../../shared/crypto';
import { isRawUniqueViolation, PrismaService, runAsSystem } from '../../../shared/database';
import {
  InsuranceNumberRepository,
  type StoredInsuranceNumber,
} from '../repositories/insurance-number.repository';

export const DEFAULT_BATCH_SIZE = 200;
export const MAX_REPORTED_IDS = 20;
/** One row's transaction: a lock wait and four short statements. */
const ROW_TX = { maxWait: 10_000, timeout: 30_000 } as const;

export interface EncryptionOptions {
  readonly confirm: boolean;
  /** Remove plain numbers whose ciphertext was verified. Needs `confirm`. */
  readonly clearPlain: boolean;
  /**
   * The operator read a number this command encrypted through the API. Needed by
   * `clearPlain` when no other encrypted value can confirm the key.
   */
  readonly numberReadThroughApi: boolean;
  readonly batchSize?: number;
  readonly signal?: AbortSignal;
}

export interface EncryptionCounts {
  scanned: number;
  /** Encrypted by this run (in a dry run: would be). */
  sealed: number;
  /** Already encrypted, and the ciphertext opens and matches. */
  alreadySealed: number;
  /** The patient has another live policy with this number. */
  duplicate: number;
  /** Plain and encrypted number differ, or the digest does not fit. */
  mismatched: number;
  /** No configured key opens the ciphertext. */
  unreadable: number;
  /** Deleted, or its number changed, while the run was working. */
  changed: number;
  cleared: number;
}

export interface EncryptionReport {
  readonly runId: string;
  readonly confirm: boolean;
  readonly counts: Readonly<EncryptionCounts>;
  /** Row ids, never numbers; at most `MAX_REPORTED_IDS`. */
  readonly problemIds: readonly string[];
  /** Counted after the last write. */
  readonly notEncrypted: number;
  readonly plainRemaining: number;
  /** Asked to clear, but problems were found first or the key could not be checked. */
  readonly clearRefused: boolean;
  /** Nothing to check the key against: insurance numbers are the only encrypted values. */
  readonly keyUnproven: boolean;
  /** Nothing needs a person, every number is encrypted and, if asked, no plain one is left. */
  readonly done: boolean;
}

/** `DATA_ENCRYPTION_KEY` is not the key this database's values are sealed under. */
export class WrongEncryptionKeyError extends Error {
  constructor() {
    super(
      'DATA_ENCRYPTION_KEY opens none of the encrypted values already in this database, so nothing was written. Use the API’s own configuration, and finish a key rotation before this command.',
    );
    this.name = 'WrongEncryptionKeyError';
  }
}

export class EncryptionInterruptedError extends Error {
  constructor() {
    super('Interrupted between two rows. Everything written so far is complete; run it again.');
    this.name = 'EncryptionInterruptedError';
  }
}

/** A row just written did not open to the number it was made from. Its transaction is rolled back. */
class ReadBackError extends Error {
  constructor(insuranceId: string) {
    super(`The encrypted number of row ${insuranceId} did not read back as the plain one`);
    this.name = 'ReadBackError';
  }
}

/** The column this command writes, as `EnvelopeReencryptionService` names it. */
const OWN_COLUMN = 'patient_insurance.policy_number_enc';

interface KeyEvidence {
  readonly unproven: boolean;
  /** Good enough to remove the plain numbers. */
  readonly clearable: boolean;
}

type RowState = 'plain' | 'sealed' | 'mismatched' | 'unreadable';
type Problem = 'duplicate' | 'mismatched' | 'unreadable';

@Injectable()
export class InsuranceEncryptionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly numbers: InsuranceNumberRepository,
    private readonly envelope: EnvelopeService,
    private readonly rotation: EnvelopeReencryptionService,
    private readonly rotationLock: ReencryptionLock,
    private readonly audit: TransactionalAuditWriter,
  ) {}

  /**
   * Under `system`: the command belongs to no hospital and must reach every
   * row. `assertSeesEveryRow` refuses a connection that would not.
   */
  run(options: EncryptionOptions): Promise<EncryptionReport> {
    return runAsSystem(() => this.runAsOperator(options));
  }

  private async runAsOperator(options: EncryptionOptions): Promise<EncryptionReport> {
    await this.rotation.assertSeesEveryRow();
    // Its own column proves nothing, but it can still show that the key is wrong.
    const elsewhere = await this.rotation.currentKeyInUse((name) => name !== OWN_COLUMN);
    const here = await this.rotation.currentKeyInUse((name) => name === OWN_COLUMN);
    if (elsewhere === false || (elsewhere === null && here === false)) throw new WrongEncryptionKeyError();
    const key: KeyEvidence = {
      unproven: elsewhere === null,
      // Before the first run there is no encrypted number the API could have opened.
      clearable: elsewhere === true || (here === true && options.numberReadThroughApi),
    };

    const runId = randomUUID();
    const work = new Work();
    if (!options.confirm) return this.work(options, runId, work, null, key);

    const held = await this.rotationLock.acquire();
    if (held === null) throw new ReencryptionLockedError();
    try {
      await this.record('patient_insurance.encrypt_started', runId, options, work);
      try {
        const report = await this.work(options, runId, work, held, key);
        await this.record('patient_insurance.encrypted', runId, options, work, report);
        return report;
      } catch (error) {
        // The counts say what was written; the failure itself goes to the caller.
        await this.record('patient_insurance.encrypt_failed', runId, options, work).catch(() => undefined);
        throw error;
      }
    } finally {
      await held.release();
    }
  }

  private async work(
    options: EncryptionOptions,
    runId: string,
    work: Work,
    held: HeldLock | null,
    key: KeyEvidence,
  ): Promise<EncryptionReport> {
    await this.walk(options, held, async (row) => {
      work.counts.scanned++;
      await this.sealRow(row, options.confirm, work);
    });

    // An unproven key may be a wrong one, and the plain number is then the only good copy.
    const clearRefused = options.clearPlain && (work.problems > 0 || !key.clearable);
    if (options.confirm && options.clearPlain && !clearRefused) {
      await this.walk(options, held, (row) =>
        row.policyNumber === null ? Promise.resolve() : this.clearRow(row, work),
      );
    }

    const { notEncrypted, plain } = await this.numbers.remaining();
    return {
      runId,
      confirm: options.confirm,
      counts: { ...work.counts },
      problemIds: work.problemIds,
      notEncrypted,
      plainRemaining: plain,
      clearRefused,
      keyUnproven: key.unproven,
      done: work.problems === 0 && notEncrypted === 0 && (!options.clearPlain || plain === 0),
    };
  }

  private async walk(
    options: EncryptionOptions,
    held: HeldLock | null,
    visit: (row: StoredInsuranceNumber) => Promise<void>,
  ): Promise<void> {
    let after: string | null = null;
    for (;;) {
      await held?.assertHeld();
      const rows = await this.numbers.page(after, options.batchSize ?? DEFAULT_BATCH_SIZE);
      for (const row of rows) {
        if (options.signal?.aborted === true) throw new EncryptionInterruptedError();
        await visit(row);
      }
      const last = rows.at(-1);
      if (last === undefined) return;
      after = last.id;
    }
  }

  /** What a row holds. `sealed` means that the ciphertext was opened and fits. */
  private stateOf(row: StoredInsuranceNumber): RowState {
    if (row.policyNumberEnc === null) return 'plain';
    let opened: string;
    try {
      opened = openPolicyNumber(this.envelope, row);
    } catch (error) {
      if (error instanceof PolicyNumberUnreadableError) return 'unreadable';
      throw error;
    }
    const digests = policyNumberDigests(this.envelope, row.patientId, opened);
    const fits =
      (row.policyNumber === null || row.policyNumber === opened) &&
      row.policyNumberHash !== null &&
      digests.includes(row.policyNumberHash);
    return fits ? 'sealed' : 'mismatched';
  }

  private async sealRow(seen: StoredInsuranceNumber, confirm: boolean, work: Work): Promise<void> {
    const state = this.stateOf(seen);
    if (state === 'sealed') {
      work.counts.alreadySealed++;
      return;
    }
    if (state !== 'plain') {
      work.problem(state, seen.id);
      return;
    }

    let outcome: 'sealed' | 'duplicate' | 'changed';
    try {
      outcome = await this.prisma.$transaction(async (tx) => {
        await this.numbers.lock(tx, seen.patientId);
        const row = confirm ? await this.numbers.readForUpdate(tx, seen.id) : seen;
        if (
          row === null ||
          row.policyNumber === null ||
          row.policyNumberEnc !== null ||
          row.patientId !== seen.patientId
        ) {
          return 'changed';
        }
        // A removed policy may repeat a number, as the unique index allows.
        const holder =
          row.deletedAt === null
            ? await this.numbers.rowHolding(tx, row.patientId, row.policyNumber, row.id)
            : null;
        if (holder !== null) return 'duplicate';
        if (!confirm) return 'sealed';

        const owner = { insuranceId: row.id, patientId: row.patientId };
        if (!(await this.numbers.seal(tx, row.id, sealPolicyNumber(this.envelope, owner, row.policyNumber)))) {
          return 'changed';
        }
        const written = await this.numbers.readForUpdate(tx, row.id);
        if (written?.policyNumber !== row.policyNumber || this.stateOf(written) !== 'sealed') {
          throw new ReadBackError(row.id);
        }
        return 'sealed';
      }, ROW_TX);
    } catch (error) {
      // The unique index refused it: a writer that did not take the lock.
      if (!isRawUniqueViolation(error)) throw error;
      outcome = 'duplicate';
    }

    if (outcome === 'duplicate') work.problem('duplicate', seen.id);
    else work.counts[outcome]++;
  }

  private async clearRow(seen: StoredInsuranceNumber, work: Work): Promise<void> {
    const outcome = await this.prisma.$transaction(async (tx) => {
      await this.numbers.lock(tx, seen.patientId);
      const row = await this.numbers.readForUpdate(tx, seen.id);
      if (row === null || row.policyNumber === null || row.policyNumberEnc === null) return 'changed';
      const state = this.stateOf(row);
      if (state === 'mismatched' || state === 'unreadable') return state;
      return (await this.numbers.clearPlain(tx, row.id, row.policyNumberEnc)) ? 'cleared' : 'changed';
    }, ROW_TX);

    if (outcome === 'mismatched' || outcome === 'unreadable') work.problem(outcome, seen.id);
    else work.counts[outcome]++;
  }

  /** Counts and the run's id only. The first row must be written before anything else is. */
  private async record(
    action: string,
    runId: string,
    options: EncryptionOptions,
    work: Work,
    report?: EncryptionReport,
  ): Promise<void> {
    await this.prisma.$transaction((tx) =>
      this.audit.recordWithin(tx, {
        action,
        // The system: an operator at the server's shell, not an account.
        actor: { userId: null, role: null },
        entityType: 'patient_insurance',
        entityId: 'policy_number',
        metadata: {
          runId,
          clearPlain: options.clearPlain,
          numberReadThroughApi: options.numberReadThroughApi,
          ...(action === 'patient_insurance.encrypt_started' ? {} : work.counts),
          ...(report === undefined
            ? {}
            : { notEncrypted: report.notEncrypted, plainRemaining: report.plainRemaining, done: report.done }),
        },
      }),
    );
  }
}

class Work {
  readonly counts: EncryptionCounts = {
    scanned: 0,
    sealed: 0,
    alreadySealed: 0,
    duplicate: 0,
    mismatched: 0,
    unreadable: 0,
    changed: 0,
    cleared: 0,
  };
  readonly problemIds: string[] = [];

  get problems(): number {
    return this.counts.duplicate + this.counts.mismatched + this.counts.unreadable;
  }

  problem(kind: Problem, id: string): void {
    this.counts[kind]++;
    if (this.problemIds.length < MAX_REPORTED_IDS) this.problemIds.push(id);
  }
}
