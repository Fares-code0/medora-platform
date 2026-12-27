import { setTimeout as sleep } from 'node:timers/promises';

import type { Client } from 'pg';

/**
 * A table lock that never makes the other spec files queue (#257).
 *
 * Every signed-in request reads `roles`, and nearly every write adds to
 * `audit_events`. A spec that asks for a strong lock on one of them waits for
 * every transaction already using the table, and **while it waits, PostgreSQL
 * queues every later request behind it**. One slow transaction in any file
 * then stops every request in every file for as long as it lasts.
 *
 * So the lock is asked for in short attempts. An attempt that is not granted
 * within `ATTEMPT_MS` gives up its place, which lets the others through, and
 * is made again a moment later.
 */

/** The longest one attempt can hold the other files up. */
const ATTEMPT_MS = 200;
const PAUSE_MS = 100;
/** Longer than any transaction of the suite; past it, the holder is the fault to look for. */
const GIVE_UP_MS = 90_000;

const LOCK_NOT_AVAILABLE = '55P03';

/**
 * Opens a transaction on `client` and runs `lock` in it, from the start again
 * whenever it is not granted in time. Returns with the transaction open and
 * the lock held; the caller commits or rolls back, soon.
 */
export async function beginWithBriefLock(client: Client, lock: () => Promise<unknown>): Promise<void> {
  const deadline = Date.now() + GIVE_UP_MS;
  for (;;) {
    await client.query('BEGIN');
    try {
      await client.query(`SET LOCAL lock_timeout = ${String(ATTEMPT_MS)}`);
      await lock();
      await client.query('SET LOCAL lock_timeout = DEFAULT');
      return;
    } catch (error) {
      await client.query('ROLLBACK');
      if ((error as { code?: unknown }).code !== LOCK_NOT_AVAILABLE || Date.now() > deadline) throw error;
    }
    await sleep(PAUSE_MS);
  }
}
