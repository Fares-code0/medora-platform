import { describe, expect, it } from 'vitest';

import {
  announcementPatchSchema,
  departmentPatchSchema,
  departmentSchema,
  roomPatchSchema,
  roomSchema,
  staffPatchSchema,
} from './administration.schema';

/**
 * Each PATCH schema parses to what the client sent and nothing else
 * (`patchOf`). Under Zod 4, `.partial()` of the create schema filled in
 * every default, so a rename also reset a staff member's status and
 * permissions, a department's head and a room's status.
 */
describe('the Administration Center PATCH schemas', () => {
  it.each([
    ['staff', staffPatchSchema, { name: 'Renamed' }],
    ['department', departmentPatchSchema, { name: 'Renamed' }],
    ['room', roomPatchSchema, { name: 'Renamed' }],
    ['announcement', announcementPatchSchema, { title: 'Renamed' }],
  ] as const)('%s: a rename parses to the rename alone', (_label, schema, body) => {
    expect(schema.parse(body)).toEqual(body);
  });

  it('takes a department name as long as its column, and no longer', () => {
    expect(departmentSchema.safeParse({ name: 'n'.repeat(80) }).success).toBe(true);
    expect(departmentSchema.safeParse({ name: 'n'.repeat(81) }).success).toBe(false);
    expect(departmentPatchSchema.safeParse({ name: 'n'.repeat(81) }).success).toBe(false);
  });

  it('still lets a department head be cleared with an explicit null', () => {
    expect(departmentPatchSchema.parse({ headStaffId: null })).toEqual({ headStaffId: null });
  });
});

describe('roomSchema', () => {
  const room = { name: 'Consult 1', kind: 'consultation', capacity: 2 };
  const id = '44444444-4444-4444-8444-444444444444';

  it('needs one department field, and either will do', () => {
    expect(roomSchema.safeParse({ ...room, departmentId: id }).success).toBe(true);
    expect(roomSchema.safeParse({ ...room, hospitalDepartmentId: id }).success).toBe(true);
    expect(roomSchema.safeParse(null).success).toBe(false);
  });

  it('reports a missing department beside the other fields’ errors', () => {
    const paths = roomSchema.safeParse({ ...room, capacity: 0 }).error?.issues.map((issue) => issue.path[0]);
    expect(paths).toEqual(['capacity', 'departmentId']);
  });
});
