import type { PublishedSlot, PublishedSlotService } from '../model/published-slot-service';

/**
 * Published slots over a session-lifetime in-memory store — the mock
 * adapter. It does what the server does and nothing more: a slot must start
 * in the future, may not overlap another live slot (or one in the same
 * request), a batch is all or nothing, and only an unbooked slot can be
 * withdrawn (idempotently). It knows no time off or appointments, so those
 * conflicts are the real server's alone.
 */

const MOCK_LATENCY_MS = 300;
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

const delay = () => new Promise((resolve) => setTimeout(resolve, MOCK_LATENCY_MS));

function conflict(detail: string, code: string, fieldErrors?: Record<string, string[]>): Error {
  return Object.assign(new Error(detail), {
    kind: 'conflict',
    code,
    detail,
    ...(fieldErrors === undefined ? {} : { fieldErrors }),
  });
}

function validation(fieldErrors: Record<string, string[]>): Error {
  return Object.assign(new Error('Validation failed'), { kind: 'validation', fieldErrors });
}

function notFound(): Error {
  return Object.assign(new Error('Slot not found'), { kind: 'not_found' });
}

/** Two open slots tomorrow and one booked the day after, on the hour. */
function seed(): Map<string, PublishedSlot> {
  const base = new Date(Date.now() + DAY_MS);
  base.setUTCMinutes(0, 0, 0);
  const created = new Date().toISOString();
  const rows: PublishedSlot[] = [
    { at: 0, booked: null },
    { at: 1, booked: null },
    { at: DAY_MS / HOUR_MS, booked: 'APT-MOCK-1' },
  ].map(({ at, booked }, index): PublishedSlot => ({
    id: `ps-mock-${String(index + 1)}`,
    startsAt: new Date(base.getTime() + at * HOUR_MS).toISOString(),
    durationMin: 30,
    status: booked === null ? 'published' : 'booked',
    appointmentId: booked,
    createdAt: created,
    withdrawnAt: null,
  }));
  return new Map(rows.map((row) => [row.id, row]));
}

const store = seed();
let sequence = store.size;

const span = (slot: { startsAt: string; durationMin: number }) => {
  const start = new Date(slot.startsAt).getTime();
  return [start, start + slot.durationMin * 60_000] as const;
};

const overlaps = (
  left: { startsAt: string; durationMin: number },
  right: { startsAt: string; durationMin: number },
) => {
  const [a0, a1] = span(left);
  const [b0, b1] = span(right);
  return a0 < b1 && b0 < a1;
};

/** The view as the server derives it: a live slot whose start has passed is `past`. */
function current(slot: PublishedSlot): PublishedSlot {
  return slot.status === 'published' && new Date(slot.startsAt).getTime() <= Date.now()
    ? { ...slot, status: 'past' }
    : slot;
}

export const mockPublishedSlotService: PublishedSlotService = {
  async list(query) {
    await delay();
    const from = query.from === undefined ? -Infinity : new Date(query.from).getTime();
    const to = query.to === undefined ? Infinity : new Date(query.to).getTime();
    const all = Array.from(store.values())
      .map(current)
      .filter((slot) => {
        const start = new Date(slot.startsAt).getTime();
        return start >= from && start < to;
      })
      .sort((a, b) => a.startsAt.localeCompare(b.startsAt));
    const offset = (query.page - 1) * query.pageSize;
    return {
      items: all.slice(offset, offset + query.pageSize),
      page: query.page,
      pageSize: query.pageSize,
      totalItems: all.length,
      totalPages: Math.ceil(all.length / query.pageSize),
    };
  },

  async publish(slots) {
    await delay();
    const now = Date.now();
    const single = slots.length === 1;
    const past: Record<string, string[]> = {};
    slots.forEach((slot, index) => {
      if (new Date(slot.startsAt).getTime() <= now) {
        past[single ? 'startsAt' : `${String(index)}.startsAt`] = [
          'A slot must start in the future',
        ];
      }
    });
    if (Object.keys(past).length > 0) throw validation(past);

    slots.forEach((slot, index) => {
      // The later-starting slot of an overlapping pair carries the refusal, as on the server.
      const earlier = slots.some(
        (other, at) =>
          at !== index &&
          overlaps(slot, other) &&
          other.startsAt <= slot.startsAt &&
          (other.startsAt < slot.startsAt || at < index),
      );
      if (earlier) {
        throw conflict('Two slots in the request overlap each other', 'slot_conflict', {
          reason: ['overlaps_in_batch'],
          slotIndex: [String(index)],
        });
      }
    });
    const live = Array.from(store.values()).filter((slot) => slot.withdrawnAt === null);
    slots.forEach((slot, index) => {
      if (live.some((existing) => overlaps(slot, existing))) {
        const label = single ? '' : `Slot ${String(index + 1)}: `;
        throw conflict(`${label}The slot overlaps one of your published slots`, 'slot_conflict', {
          reason: ['overlaps_slot'],
          slotIndex: [String(index)],
        });
      }
    });

    const created = new Date().toISOString();
    return slots.map((slot) => {
      sequence += 1;
      const row: PublishedSlot = {
        id: `ps-mock-${String(sequence)}`,
        startsAt: slot.startsAt,
        durationMin: slot.durationMin,
        status: 'published',
        appointmentId: null,
        createdAt: created,
        withdrawnAt: null,
      };
      store.set(row.id, row);
      return row;
    });
  },

  async withdraw(slotId) {
    await delay();
    const slot = store.get(slotId);
    if (slot === undefined) throw notFound();
    if (slot.status === 'booked') {
      throw conflict(
        'The slot is booked; cancel or reschedule the appointment instead',
        'slot_booked',
      );
    }
    if (slot.withdrawnAt !== null) return slot;
    const next: PublishedSlot = {
      ...slot,
      status: 'withdrawn',
      withdrawnAt: new Date().toISOString(),
    };
    store.set(slotId, next);
    return next;
  },
};
