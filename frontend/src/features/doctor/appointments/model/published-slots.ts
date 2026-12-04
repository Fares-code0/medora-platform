import { wallClockIn, type MessageKey } from '@/i18n';
import { isApiError } from '@/types/api';

import { instantForWallClock, minutesOf, timeOf } from './booking';
import type { DateKey } from './calendar';
import {
  MAX_SLOTS_PER_REQUEST,
  SLOT_DURATION_MAX,
  SLOT_DURATION_MIN,
  type PublishSlotInput,
} from './published-slot-service';

/**
 * Publishing slots (`/doctor/appointments/published-slots`) as pure logic.
 *
 * ## Clinic time, as the booking flow reads it
 *
 * Every date and time the doctor types is a wall clock in the clinic's zone
 * (`clinicTimezone` from `GET /me/availability`; `null` = the device's, which
 * the page then discloses). `instantForWallClock` — the booking flow's one
 * conversion — turns it into the instant that is sent.
 *
 * ## A series is back to back, buffer included
 *
 * The server refuses two slots of one request that overlap *with the
 * doctor's buffer* (`assertNoOverlapWithinBatch`), so a series steps by
 * `durationMin + bufferMin`. The checks here restate the server's own
 * (future start, 5–480 minutes, not past the clinic's midnight, at most 100
 * per request) so the preview is honest; the server's answer stays final.
 */

export type SeriesMode = 'single' | 'until' | 'count';

export interface SlotDraft {
  /** Clinic-zone civil date, `YYYY-MM-DD`, or `''`. */
  readonly date: DateKey;
  /** Clinic-zone `HH:MM`, or `''`. */
  readonly firstStart: string;
  readonly mode: SeriesMode;
  /** Clinic-zone `HH:MM` — the latest a slot of an `until` series may start. */
  readonly lastStart: string;
  /** How many slots a `count` series has, as typed. */
  readonly count: string;
  /** As typed. */
  readonly durationMin: string;
}

export type DraftField = 'date' | 'firstStart' | 'lastStart' | 'count' | 'durationMin';

export interface PlannedSlot {
  /** Clinic-zone `HH:MM`. */
  readonly time: string;
  /** Clinic-zone `HH:MM` the slot ends at (`24:00` for midnight). */
  readonly endTime: string;
  readonly startsAt: string;
  readonly durationMin: number;
}

export interface SlotPlan {
  /** Field problems; the plan is empty while any exist. */
  readonly issues: Readonly<Partial<Record<DraftField, MessageKey>>>;
  /** The slots to publish — empty when there is any issue. */
  readonly slots: readonly PlannedSlot[];
  /** How many slots the draft describes when that exceeds the cap; else `null`. */
  readonly overCap: number | null;
}

const EMPTY: SlotPlan = { issues: {}, slots: [], overCap: null };

const DATE_KEY = /^\d{4}-\d{2}-\d{2}$/;
const WHOLE = /^\d+$/;
const DAY_MINUTES = 24 * 60;

/**
 * The slots `draft` describes in `timeZone`, or the reasons it describes
 * none. `bufferMin` is the doctor's (`GET /me/availability`).
 */
export function planSlots(
  draft: SlotDraft,
  options: { readonly timeZone: string | null; readonly bufferMin: number; readonly now: Date },
): SlotPlan {
  const issues: Partial<Record<DraftField, MessageKey>> = {};

  if (!DATE_KEY.test(draft.date)) issues.date = 'publishedSlots.issue.date';
  const first = minutesOf(draft.firstStart);
  if (Number.isNaN(first)) issues.firstStart = 'publishedSlots.issue.time';

  const duration = WHOLE.test(draft.durationMin.trim()) ? Number(draft.durationMin) : Number.NaN;
  if (Number.isNaN(duration) || duration < SLOT_DURATION_MIN || duration > SLOT_DURATION_MAX) {
    issues.durationMin = 'publishedSlots.issue.duration';
  }

  let wanted = 1;
  if (draft.mode === 'count') {
    const count = WHOLE.test(draft.count.trim()) ? Number(draft.count) : Number.NaN;
    if (Number.isNaN(count) || count < 1) issues.count = 'publishedSlots.issue.count';
    else wanted = count;
  } else if (draft.mode === 'until') {
    const last = minutesOf(draft.lastStart);
    if (Number.isNaN(last)) issues.lastStart = 'publishedSlots.issue.time';
    else if (!Number.isNaN(first) && last < first)
      issues.lastStart = 'publishedSlots.issue.lastBeforeFirst';
    else if (!Number.isNaN(first) && !Number.isNaN(duration)) {
      wanted = Math.floor((last - first) / (duration + Math.max(0, options.bufferMin))) + 1;
    }
  }

  if (Object.keys(issues).length > 0) return { ...EMPTY, issues };
  if (wanted > MAX_SLOTS_PER_REQUEST) return { ...EMPTY, overCap: wanted };

  const step = duration + Math.max(0, options.bufferMin);
  // The field a "past midnight" refusal belongs to: the one that made the day too long.
  const pastMidnight: SlotPlan = {
    ...EMPTY,
    issues: {
      [draft.mode === 'count' ? 'count' : draft.mode === 'until' ? 'lastStart' : 'durationMin']:
        'publishedSlots.issue.pastMidnight',
    },
  };
  const slots: PlannedSlot[] = [];
  for (let index = 0; index < wanted; index += 1) {
    const start = first + index * step;
    if (start + duration > DAY_MINUTES) return pastMidnight;
    const time = timeOf(start);
    const instant = instantForWallClock(draft.date, time, options.timeZone);
    if (instant === null) {
      return { ...EMPTY, issues: { firstStart: 'publishedSlots.issue.skippedTime' } };
    }
    if (instant.getTime() <= options.now.getTime()) {
      return { ...EMPTY, issues: { firstStart: 'publishedSlots.issue.past' } };
    }
    // The server's midnight rule is read on the instant, as `staysWithinOneDay` does.
    const end = new Date(instant.getTime() + duration * 60_000);
    const endClock = wallClockIn(end, options.timeZone);
    if (endClock.date !== draft.date && endClock.minutes !== 0) return pastMidnight;
    slots.push({
      time,
      endTime: timeOf(start + duration),
      startsAt: instant.toISOString(),
      durationMin: duration,
    });
  }
  return { issues: {}, slots, overCap: null };
}

export function toPublishInput(slots: readonly PlannedSlot[]): readonly PublishSlotInput[] {
  return slots.map((slot) => ({ startsAt: slot.startsAt, durationMin: slot.durationMin }));
}

/* ── What a refusal means ──────────────────────────────────────── */

export interface Refusal {
  readonly key: MessageKey;
  readonly params?: Readonly<Record<string, string | number>>;
  /** 1-based position in the request, when the server named one (`Slot N: …`). */
  readonly slotNumber?: number;
  /** Field problems from a 422, already localized by key. */
  readonly fields?: Readonly<Partial<Record<DraftField, MessageKey>>>;
}

const SLOT_PREFIX = /^Slot (\d+): /;

/**
 * The `409 slot_conflict` reasons the server words
 * (`slot-conflict.ts` `findOccupancyConflict`, `published-slot.service.ts`),
 * matched on their sentence because the code alone does not say which.
 */
function slotConflictKey(detail: string): Refusal {
  if (/past midnight/i.test(detail)) return { key: 'publishedSlots.conflict.pastMidnight' };
  if (/unavailable at that time/i.test(detail)) return { key: 'publishedSlots.conflict.timeOff' };
  const appointment = /overlaps appointment (\S+)/i.exec(detail);
  if (appointment !== null) {
    return {
      key: 'publishedSlots.conflict.appointment',
      params: { reference: appointment[1] ?? '' },
    };
  }
  // PR #93: an appointment the caller cannot see (another hospital's) is not named.
  if (/overlaps another appointment of the doctor/i.test(detail)) {
    return { key: 'publishedSlots.conflict.otherAppointment' };
  }
  if (/overlaps one of your published slots/i.test(detail)) {
    return { key: 'publishedSlots.conflict.ownSlot' };
  }
  if (/overlap each other/i.test(detail)) return { key: 'publishedSlots.conflict.withinRequest' };
  return { key: 'publishedSlots.conflict.generic' };
}

/** Where a 422 field path (`startsAt`, `3.startsAt`, `durationMin`, …) lands. */
function fieldsFrom(fieldErrors: Readonly<Record<string, readonly string[]>>): Refusal {
  const fields: Partial<Record<DraftField, MessageKey>> = {};
  let slotNumber: number | undefined;
  for (const path of Object.keys(fieldErrors)) {
    const leaf = path.split('.').at(-1);
    const index = /^(\d+)\./.exec(path);
    if (leaf === 'durationMin') fields.durationMin = 'publishedSlots.issue.duration';
    else if (leaf === 'startsAt') {
      fields.firstStart = 'publishedSlots.issue.past';
      if (index !== null && slotNumber === undefined) slotNumber = Number(index[1]) + 1;
    }
  }
  return {
    key:
      Object.keys(fields).length > 0
        ? 'publishedSlots.error.fields'
        : 'publishedSlots.error.validation',
    fields,
    ...(slotNumber === undefined ? {} : { slotNumber }),
  };
}

export function publishRefusal(error: unknown): Refusal {
  if (!isApiError(error)) return { key: 'publishedSlots.error.publishGeneric' };
  // 503 `service_unavailable`: the doctor's schedule is locked mid-change.
  if (error.code === 'service_unavailable') return { key: 'appointments.error.scheduleBusy' };
  switch (error.kind) {
    case 'validation':
      return fieldsFrom(error.fieldErrors);
    case 'conflict': {
      if (error.code === 'idempotency_request_in_progress') {
        return { key: 'publishedSlots.error.inProgress' };
      }
      if (error.code === 'slot_conflict') {
        const numbered = SLOT_PREFIX.exec(error.detail);
        const reason = slotConflictKey(error.detail.replace(SLOT_PREFIX, ''));
        return numbered === null ? reason : { ...reason, slotNumber: Number(numbered[1]) };
      }
      if (/no active employment/i.test(error.detail)) {
        return { key: 'publishedSlots.error.employmentEnded' };
      }
      return { key: 'publishedSlots.conflict.generic' };
    }
    case 'not_found':
      // `requireEmployment`: no active clinical employment for this account.
      return { key: 'publishedSlots.error.noEmployment' };
    case 'forbidden':
      return { key: 'publishedSlots.error.forbidden' };
    case 'network':
      return { key: 'publishedSlots.error.network' };
    default:
      return { key: 'publishedSlots.error.publishGeneric' };
  }
}

export function withdrawRefusal(error: unknown): MessageKey {
  if (isApiError(error)) {
    if (error.kind === 'conflict' && error.code === 'slot_booked') {
      return 'publishedSlots.error.booked';
    }
    if (error.kind === 'not_found') return 'publishedSlots.error.withdrawNotFound';
    if (error.kind === 'forbidden') return 'publishedSlots.error.forbidden';
    if (error.kind === 'network') return 'publishedSlots.error.network';
  }
  return 'publishedSlots.error.withdrawGeneric';
}
