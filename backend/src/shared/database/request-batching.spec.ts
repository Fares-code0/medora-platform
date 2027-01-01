import { describe, expect, it } from 'vitest';

import { keepRequestsApart } from './request-batching';
import { currentTenantContext, runWithTenantContext } from './tenant-context';

/** Prisma's queue, as it is in 7.x: one tick, then everything from whoever came first. */
function client() {
  const sent: { hospital: string | undefined; names: string[] }[] = [];
  const at = () => currentTenantContext()?.hospitalId;
  const options = {
    batchBy: (request: { name: string; key?: string }) => request.key,
    singleLoader: (request: { name: string }) => {
      sent.push({ hospital: at(), names: [request.name] });
      return Promise.resolve();
    },
    batchLoader: (requests: { name: string }[]) => {
      sent.push({ hospital: at(), names: requests.map(({ name }) => name) });
      return Promise.resolve();
    },
  };
  const batches = new Map<string, { name: string; key?: string }[]>();
  const request = (item: { name: string; key?: string }) => {
    const key = options.batchBy(item);
    if (key === undefined) return void options.singleLoader(item);
    if (batches.size === 0) {
      process.nextTick(() => {
        for (const items of batches.values()) {
          if (items.length === 1 && items[0] !== undefined) void options.singleLoader(items[0]);
          else void options.batchLoader(items);
        }
        batches.clear();
      });
    }
    batches.set(key, [...(batches.get(key) ?? []), item]);
  };
  return { _requestHandler: { dataloader: { options } }, request, sent };
}

const at = (hospitalId: string, work: () => void) => {
  runWithTenantContext({ scope: 'hospital', hospitalId }, work);
};
const nextTurn = () => new Promise((resolve) => setImmediate(resolve));

describe('keepRequestsApart', () => {
  it('sends each queued operation in the context of its own caller', async () => {
    const prisma = client();
    keepRequestsApart(prisma);
    at('A', () => {
      prisma.request({ name: 'a1', key: 'same' });
      prisma.request({ name: 'a2', key: 'same' });
    });
    at('B', () => {
      prisma.request({ name: 'b1', key: 'same' });
      prisma.request({ name: 'b2', key: 'other' });
      prisma.request({ name: 'b3' });
    });
    prisma.request({ name: 'none', key: 'same' });
    await nextTurn();
    expect(prisma.sent).toEqual([
      { hospital: 'B', names: ['b3'] },
      { hospital: 'A', names: ['a1', 'a2'] },
      { hospital: 'B', names: ['b1'] },
      { hospital: 'B', names: ['b2'] },
      { hospital: undefined, names: ['none'] },
    ]);
  });

  it('shows the fault it removes', async () => {
    const prisma = client();
    at('A', () => {
      prisma.request({ name: 'a1', key: 'same' });
    });
    at('B', () => {
      prisma.request({ name: 'b1', key: 'same' });
    });
    await nextTurn();
    expect(prisma.sent).toEqual([{ hospital: 'A', names: ['a1', 'b1'] }]);
  });

  it('refuses a Prisma whose queue is somewhere else', () => {
    expect(() => {
      keepRequestsApart({});
    }).toThrow(/request queue/);
  });
});
