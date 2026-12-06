import { apiClient } from '@/api/client';
import {
  asRecord,
  malformedResponse,
  readBoolean,
  readData,
  readEnum,
  readNumber,
  readOptionalString,
  readString,
} from '@/api/http';

/**
 * Document templates over HTTP — API §18 (M23.5),
 * `backend/src/modules/administration/controllers/administration.controller.ts`.
 *
 * | Port method | Endpoint                                      |
 * | ----------- | --------------------------------------------- |
 * | `list`      | `GET /administration/document-templates`      |
 * | `create`    | `POST /administration/document-templates`     |
 * | `update`    | `PATCH /administration/document-templates/:id` |
 * | `remove`    | `DELETE /administration/document-templates/:id` (204) |
 *
 * ## What the wire does and does not carry
 *
 * - The list is a **bare array** in the `{ data }` envelope, ordered by name.
 *   Archived rows are included; the screen's filter decides what to show.
 * - A row is `{ id, name, kind, description | null, usageCount, archived }`.
 *   There is **no body/layout and no updated-at**, so the live screen shows
 *   neither. `usageCount` is counted by the server and never sent back.
 * - `description` is optional text on create and cannot be `null` on PATCH:
 *   an empty string clears it.
 * - A PATCH changes only the fields it names. DELETE is a soft delete.
 */

export const TEMPLATE_KINDS = [
  'prescription',
  'certificate',
  'referral',
  'lab-request',
  'radiology-request',
  'discharge',
] as const;
export type LiveTemplateKind = (typeof TEMPLATE_KINDS)[number];

/** Server limits (`administration.schema.ts`): name 1..120, description ≤ 300. */
export const TEMPLATE_NAME_MAX = 120;
export const TEMPLATE_DESCRIPTION_MAX = 300;

export interface LiveTemplate {
  readonly id: string;
  readonly name: string;
  readonly kind: LiveTemplateKind;
  readonly description: string | null;
  readonly usageCount: number;
  readonly archived: boolean;
}

export interface NewTemplate {
  readonly name: string;
  readonly kind: LiveTemplateKind;
  readonly description?: string;
}

/** Only the fields to change — `PATCH` leaves the rest alone. */
export type TemplateChanges = Partial<NewTemplate & { readonly archived: boolean }>;

export interface TemplatesService {
  list(): Promise<readonly LiveTemplate[]>;
  create(draft: NewTemplate): Promise<LiveTemplate>;
  update(id: string, changes: TemplateChanges): Promise<LiveTemplate>;
  remove(id: string): Promise<void>;
}

function toTemplate(value: unknown): LiveTemplate {
  const what = 'documentTemplates[]';
  const record = asRecord(value, what);
  return {
    id: readString(record, 'id', what),
    name: readString(record, 'name', what),
    kind: readEnum(record, 'kind', TEMPLATE_KINDS, what),
    description: readOptionalString(record, 'description', what),
    usageCount: readNumber(record, 'usageCount', what),
    archived: readBoolean(record, 'archived', what),
  };
}

export function toTemplates(body: unknown): readonly LiveTemplate[] {
  const data = readData(body, 'documentTemplates');
  if (!Array.isArray(data)) throw malformedResponse('documentTemplates');
  return (data as readonly unknown[]).map(toTemplate);
}

export function toTemplateRow(body: unknown): LiveTemplate {
  return toTemplate(readData(body, 'documentTemplate'));
}

const PATH = '/administration/document-templates';

export const httpTemplatesService: TemplatesService = {
  list: async () => toTemplates(await apiClient.get(PATH)),
  create: async (draft) => toTemplateRow(await apiClient.post(PATH, draft)),
  update: async (id, changes) =>
    toTemplateRow(await apiClient.patch(`${PATH}/${encodeURIComponent(id)}`, changes)),
  remove: async (id) => {
    await apiClient.delete(`${PATH}/${encodeURIComponent(id)}`);
  },
};

export const templateKeys = {
  list: ['admin', 'templates', 'live'] as const,
};
