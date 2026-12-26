import { randomUUID } from 'node:crypto';

import { vi } from 'vitest';

import type { OutboxMessage, OutboxPort } from '../../src/shared/outbox';

/**
 * Records the dedupe key of every event an application publishes from now on,
 * giving a key to an event that has none.
 *
 * `domain_events` is one table for the whole run and has no owner column.
 * Files that cleaned up by topic, or by everything but a list of topics,
 * deleted events another file was about to read (#461). With the keys a file
 * can delete exactly what its own application published.
 */
export function recordPublishedKeys(port: OutboxPort): ReadonlySet<string> {
  const keys = new Set<string>();
  const keyed = (message: OutboxMessage): OutboxMessage => {
    const dedupeKey = message.dedupeKey ?? `e2e-own:${randomUUID()}`;
    keys.add(dedupeKey);
    return { ...message, dedupeKey };
  };
  const publish = port.publish.bind(port);
  const publishWithin = port.publishWithin.bind(port);
  vi.spyOn(port, 'publish').mockImplementation((message) => publish(keyed(message)));
  vi.spyOn(port, 'publishWithin').mockImplementation((tx, message) => publishWithin(tx, keyed(message)));
  return keys;
}
