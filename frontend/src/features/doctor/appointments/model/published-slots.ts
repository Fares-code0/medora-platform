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
  /** 1-based position in the request, when the server named one (`slotIndex + 1`). */
  readonly slotNumber?: number;
  /** 0-based position of the offending slot in the request: the row to highlight. */
  readonly slotIndex?: number;
  /** The server's own sentence, kept only for a reason this client has no copy for. */
  readonly detail?: string;
  /** Field problems from a 422, already localized by key. */
  readonly fields?: Readonly<Partial<Record<DraftField, MessageKey>>>;
  /** The refusal is the doctor's employment having ended: publishing cannot work. */
  readonly employmentEnded?: true;
  /** The remedy lives on the availability page (an empty or too narrow grid). */
  readonly linkToAvailability?: true;
}

/**
 * The `409 slot_conflict` reasons the server names in `fieldErrors.reason[0]`
 * (`published-slot.service.ts` `PUBLISH_CONFLICT_REASONS`). The English
 * `detail` is never read to tell them apart.
 */
const CONFLICT_REASON_KEY: Readonly<Record<string, Refusal>> = {
  past_midnight: { key: 'publishedSlots.conflict.pastMidnight' },
  time_off: { key: 'publishedSlots.conflict.timeOff' },
  overlaps_appointment: { key: 'publishedSlots.conflict.otherAppointment' },
  overlaps_slot: { key: 'publishedSlots.conflict.ownSlot' },
  overlaps_in_batch: { key: 'publishedSlots.conflict.withinRequest' },
  outside_working_hours: {
    key: 'publishedSlots.conflict.outsideWorkingHours',
    linkToAvailability: true,
  },
  employment_ended: { key: 'publishedSlots.error.employmentEnded', employmentEnded: true },
};

/** `fieldErrors.slotIndex[0]`, a 0-based index as a string, or `undefined`. */
function slotIndexOf(fieldErrors: Readonly<Record<string, readonly string[]>> | undefined) {
  const raw = fieldErrors?.slotIndex?.[0];
  if (raw === undefined || !/^\d+$/.test(raw)) return undefined;
  return Number(raw);
}

function conflictRefusal(error: {
  readonly code?: string;
  readonly detail: string;
  readonly fieldErrors?: Readonly<Record<string, readonly string[]>>;
}): Refusal {
  const reason = error.fieldErrors?.reason?.[0];
  const known =
    reason === undefined
      ? undefined
      : Object.prototype.hasOwnProperty.call(CONFLICT_REASON_KEY, reason)
        ? CONFLICT_REASON_KEY[reason]
        : undefined;
  const slotIndex = slotIndexOf(error.fieldErrors);
  const position = slotIndex === undefined ? {} : { slotIndex, slotNumber: slotIndex + 1 };
  if (known !== undefined) return { ...known, ...position };
  // `employment_ended` is also its own code, whatever the reason said.
  if (error.code === 'employment_ended') {
    return { ...CONFLICT_REASON_KEY.employment_ended!, ...position };
  }
  // An unknown reason: say what the server said, in its own words, as the
  // fallback — the page shows `detail` rather than a guess.
  return { key: 'publishedSlots.conflict.generic', ...position, detail: error.detail };
}

/** Where a 422 field path (`startsAt`, `3.startsAt`, `durationMin`, …) lands. */
function fieldsFrom(fieldErrors: Readonly<Record<string, readonly string[]>>): Refusal {
  const fields: Partial<Record<DraftField, MessageKey>> = {};
  let slotNumber: number | undefined;
  let slotIndex: number | undefined;
  for (const path of Object.keys(fieldErrors)) {
    const leaf = path.split('.').at(-1);
    const index = /^(\d+)\./.exec(path);
    if (leaf === 'durationMin') fields.durationMin = 'publishedSlots.issue.duration';
    else if (leaf === 'startsAt') {
      fields.firstStart = 'publishedSlots.issue.past';
      if (index !== null && slotIndex === undefined) {
        slotIndex = Number(index[1]);
        slotNumber = slotIndex + 1;
      }
    }
  }
  return {
    key:
      Object.keys(fields).length > 0
        ? 'publishedSlots.error.fields'
        : 'publishedSlots.error.validation',
    fields,
    ...(slotNumber === undefined || slotIndex === undefined ? {} : { slotNumber, slotIndex }),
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
      if (error.code === 'slot_conflict' || error.code === 'employment_ended') {
        return conflictRefusal(error);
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
