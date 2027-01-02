/** What a routing of its own hands the fan-out (`NotificationDispatchService`). */

import type { Prisma } from '../../../generated/prisma/client';

/** A resolved target: one account, plus the rows the feed deep-links to. */
export interface Target {
  readonly userId: string;
  readonly patientId: string | null;
  readonly labOrderId: string | null;
  readonly appointmentId: string | null;
  /** For a notice of a hospital that is about no patient; otherwise the order or appointment says it. */
  readonly hospitalId?: string;
  /** This recipient's own text, instead of the event's body and, if it has one, the rule's title. */
  readonly notice?: { readonly title?: string; readonly body: string };
}

export interface Routing {
  readonly targets: readonly Target[];
  /** Files who was told, in the fan-out's transaction. */
  record(tx: Prisma.TransactionClient): Promise<void>;
}

export const NOBODY_TO_TELL: Routing = { targets: [], record: () => Promise.resolve() };
