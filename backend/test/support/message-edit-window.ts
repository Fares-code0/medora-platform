import type { INestApplication } from '@nestjs/common';
import { vi } from 'vitest';

import { MessageRepository } from '../../src/modules/messaging/repositories/message.repository';
import { PrismaService } from '../../src/shared/database';

type Write = (...args: unknown[]) => Promise<unknown>;

/** `target` with one of its methods replaced. */
function withMethod<T extends object>(target: T, name: string, replace: (original: Write) => Write): T {
  return new Proxy(target, {
    get(object, key) {
      const value: unknown = Reflect.get(object, key, object);
      return key === name ? replace((value as Write).bind(object)) : value;
    },
  });
}

/**
 * Runs `meanwhile` once in the next edit of a message, inside its transaction:
 * before it stores the text it replaces, or between that and the new text.
 *
 * `meanwhile` ends the author's access. The restricted role then meets the
 * database's own answer to the next statement. The owner is not subject to
 * Row-Level Security, so its answer is stood in for.
 */
export function duringNextEdit(app: INestApplication, moment: 'before the insert' | 'after the insert', meanwhile: () => Promise<unknown>): void {
  const repository = app.get(MessageRepository);
  const prisma = app.get(PrismaService);
  const edit = repository.edit.bind(repository);

  vi.spyOn(repository, 'edit').mockImplementationOnce(async (input) => {
    const [row] = await prisma.$queryRaw<{ active: boolean }[]>`SELECT row_security_active('public.messages') AS active`;
    const filtered = row?.active === true;
    const transaction = prisma.$transaction.bind(prisma) as (work: (tx: object) => Promise<unknown>) => Promise<unknown>;

    vi.spyOn(prisma, '$transaction').mockImplementationOnce(((work: (tx: object) => Promise<unknown>) =>
      transaction((tx) => {
        const revisions = withMethod(Reflect.get(tx, 'messageRevision') as object, 'createMany', (store) => async (...args) => {
          if (moment === 'after the insert') {
            const stored = await store(...args);
            await meanwhile();
            return stored;
          }
          await meanwhile();
          if (!filtered) throw new Error('refused by the database');
          return store(...args);
        });
        const messages = withMethod(Reflect.get(tx, 'message') as object, 'updateMany', (update) => (...args) =>
          filtered ? update(...args) : Promise.resolve({ count: 0 }),
        );
        return work(
          new Proxy(tx, {
            get(object, key) {
              if (key === 'messageRevision') return revisions;
              if (key === 'message') return messages;
              const value: unknown = Reflect.get(object, key, object);
              return typeof value === 'function' ? (value as Write).bind(object) : value;
            },
          }),
        );
      })) as never);

    return edit(input);
  });
}
