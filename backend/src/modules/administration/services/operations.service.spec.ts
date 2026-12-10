/**
 * `assign-room` takes only a room of the operator's own hospital (D-02, #56):
 * the entry is confined first (404), then the room (422), and nothing is
 * written for a room outside the hospital.
 */

import { describe, expect, it, vi } from 'vitest';

import type { AuthenticatedUser } from '../../../common/auth/authenticated-user';
import { AppException } from '../../../common/errors/app.exception';
import type { TenantContextResolver } from '../../../shared/authz';
import type { OperationsRepository } from '../repositories/operations.repository';
import { OperationsService } from './operations.service';

const HOSPITAL_A = '11111111-1111-4111-8111-111111111111';
const ENTRY = '33333333-3333-4333-8333-333333333333';
const ROOM = '44444444-4444-4444-8444-444444444444';
const actor = { id: 'u-1', role: 'admin', sessionId: 's-1' } as unknown as AuthenticatedUser;

function setup(entryExists: boolean, roomInHospital: boolean) {
  const repo = {
    queueEntry: vi.fn().mockResolvedValue(entryExists ? { id: ENTRY } : null),
    roomInHospital: vi.fn().mockResolvedValue(roomInHospital),
    assignRoom: vi.fn().mockResolvedValue(null),
  };
  const tenants = {
    resolve: vi.fn().mockResolvedValue({ scope: 'hospital', hospitalId: HOSPITAL_A }),
  };
  const service = new OperationsService(
    repo as unknown as OperationsRepository,
    tenants as unknown as TenantContextResolver,
  );
  return { service, repo };
}

async function failureOf(promise: Promise<unknown>): Promise<AppException> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof AppException) return error;
    throw error;
  }
  throw new Error('expected a refusal');
}

describe('OperationsService.assignRoom', () => {
  it('refuses a room outside the operator’s hospital with 422 roomId, writing nothing', async () => {
    const { service, repo } = setup(true, false);
    const error = await failureOf(service.assignRoom(actor, ENTRY, ROOM));
    expect(error.getStatus()).toBe(422);
    expect(repo.roomInHospital).toHaveBeenCalledWith(ROOM, HOSPITAL_A);
    expect(repo.assignRoom).not.toHaveBeenCalled();
  });

  it('answers another hospital’s entry 404 before looking at the room', async () => {
    const { service, repo } = setup(false, true);
    expect((await failureOf(service.assignRoom(actor, ENTRY, ROOM))).getStatus()).toBe(404);
    expect(repo.roomInHospital).not.toHaveBeenCalled();
    expect(repo.assignRoom).not.toHaveBeenCalled();
  });

  it('assigns a room of the operator’s own hospital, confined to that hospital', async () => {
    const { service, repo } = setup(true, true);
    // The repository's re-read answers null here, so the call ends 404; what
    // matters is the scoped write.
    await failureOf(service.assignRoom(actor, ENTRY, ROOM));
    expect(repo.assignRoom).toHaveBeenCalledWith(ENTRY, ROOM, HOSPITAL_A);
  });
});
