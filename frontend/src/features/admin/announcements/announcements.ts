import { apiClient } from '@/api/client';
import {
  asRecord,
  ifVersion,
  malformedResponse,
  readBoolean,
  readData,
  readEnum,
  readOptionalString,
  readString,
} from '@/api/http';

import type { OperationalListQuery } from '../rooms/rooms';

/**
 * Announcements over HTTP — API §18 (M23.5),
 * `backend/src/modules/administration/controllers/administration.controller.ts`.
 *
 * | Port method | Endpoint                                  |
 * | ----------- | ----------------------------------------- |
 * | `list`      | `GET /administration/announcements`       |
 * | `create`    | `POST /administration/announcements`      |
 * | `update`    | `PATCH /administration/announcements/:id` |
 *
 * `DELETE /administration/announcements/:id` exists but the screen has never
 * offered it (an announcement is archived, not deleted), so it is not wired.
 *
 * ## What the wire does and does not carry
 *
 * - The list is a **bare array** in the `{ data }` envelope, not the paged
 *   envelope. `includeExpired=true` is sent so archived and expired rows are
 *   returned too: the screen's filters (Active / Pinned / Archived / All)
 *   decide what to show, and without it the server drops both.
 * - **No author.** The row carries no author field (the server stores
 *   `authorId` but does not return it), so the live screen shows none rather
 *   than inventing one.
 * - `expiresAt` is an ISO instant or `null`, and must be in the future when
 *   given (422 otherwise). `priority` is lowercase `low | normal | high`.
 * - A PATCH changes only the fields it names; an absent field stays as it was.
 *   It carries `If-Match` from the row's `updatedAt` (#534), so an edit of a
 *   notice that has changed since is refused (412), not stored over it.
 */

export const ANNOUNCEMENT_PRIORITIES = ['low', 'normal', 'high'] as const;
export type LiveAnnouncementPriority = (typeof ANNOUNCEMENT_PRIORITIES)[number];

export interface LiveAnnouncement {
  readonly id: string;
  readonly title: string;
  readonly body: string;
  readonly priority: LiveAnnouncementPriority;
  readonly pinned: boolean;
  readonly archived: boolean;
  /** ISO instant. */
  readonly createdAt: string;
  /** ISO instant, or `null` when the notice never expires. */
  readonly expiresAt: string | null;
  /** The row's version (ISO instant); `null` from a server that does not send it. */
  readonly updatedAt: string | null;
}

export interface NewAnnouncement {
  readonly title: string;
  readonly body: string;
  readonly priority: LiveAnnouncementPriority;
  readonly pinned: boolean;
  readonly expiresAt: string | null;
}

/** Only the fields to change — `PATCH` leaves the rest alone. */
export type AnnouncementChanges = Partial<NewAnnouncement & { readonly archived: boolean }>;

export interface AnnouncementsService {
  list(query?: OperationalListQuery): Promise<readonly LiveAnnouncement[]>;
  create(draft: NewAnnouncement): Promise<LiveAnnouncement>;
  update(
    id: string,
    changes: AnnouncementChanges,
    updatedAt: string | null,
  ): Promise<LiveAnnouncement>;
}

function toAnnouncement(value: unknown): LiveAnnouncement {
  const what = 'announcements[]';
  const record = asRecord(value, what);
  return {
    id: readString(record, 'id', what),
    title: readString(record, 'title', what),
    body: readString(record, 'body', what),
    priority: readEnum(record, 'priority', ANNOUNCEMENT_PRIORITIES, what),
    pinned: readBoolean(record, 'pinned', what),
    archived: readBoolean(record, 'archived', what),
    createdAt: readString(record, 'createdAt', what),
    expiresAt: readOptionalString(record, 'expiresAt', what),
    updatedAt: readOptionalString(record, 'updatedAt', what),
  };
}

export function toAnnouncements(body: unknown): readonly LiveAnnouncement[] {
  const data = readData(body, 'announcements');
  if (!Array.isArray(data)) throw malformedResponse('announcements');
  return (data as readonly unknown[]).map(toAnnouncement);
}

export function toAnnouncementRow(body: unknown): LiveAnnouncement {
  return toAnnouncement(readData(body, 'announcement'));
}

const PATH = '/administration/announcements';

export const httpAnnouncementsService: AnnouncementsService = {
  list: async (query = {}) =>
    toAnnouncements(
      await apiClient.get(PATH, {
        includeExpired: 'true',
        ...(query.hospitalId === undefined ? {} : { hospitalId: query.hospitalId }),
      }),
    ),
  create: async (draft) => toAnnouncementRow(await apiClient.post(PATH, draft)),
  update: async (id, changes, updatedAt) =>
    toAnnouncementRow(
      await apiClient.patch(`${PATH}/${encodeURIComponent(id)}`, changes, ifVersion(updatedAt)),
    ),
};

export const announcementKeys = {
  /** Prefix of every announcements list; invalidating it refreshes each filter. */
  list: ['admin', 'announcements', 'live'] as const,
  filtered: (hospitalId: string | null) =>
    ['admin', 'announcements', 'live', hospitalId ?? 'all'] as const,
};

/** True once the notice's expiry has passed — the server stops serving it as active. */
export function isExpired(item: LiveAnnouncement, now: number = Date.now()): boolean {
  return item.expiresAt !== null && Date.parse(item.expiresAt) <= now;
}

/** The last instant of a local calendar day (`YYYY-MM-DD`) as an ISO string, or null when unreadable. */
export function endOfLocalDay(date: string): string | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (match === null) return null;
  const at = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 23, 59, 59, 0);
  return Number.isNaN(at.getTime()) ? null : at.toISOString();
}

/** The local calendar day (`YYYY-MM-DD`) of an ISO instant, for a date input. */
export function localDay(iso: string): string {
  const at = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${String(at.getFullYear())}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;
}
