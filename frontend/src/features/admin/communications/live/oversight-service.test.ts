import { afterEach, describe, expect, it, vi } from 'vitest';

import { envelope, json, pageOf, stubApi } from '@/test/api-stub';

import { isGrantRequired, oversightService } from './oversight-service';

/**
 * The oversight adapter's contract with API §9.11
 * (`backend/src/modules/messaging/controllers/oversight.controller.ts`).
 */

const CV = '33333333-3333-4333-8333-333333333333';
const REQ = '66666666-6666-4666-8666-666666666666';

const grant = {
  id: REQ,
  conversationId: CV,
  justificationCategory: 'complaint',
  status: 'pending',
  accessRef: 'CAR-ABC-123',
  grantedAt: null,
  expiresAt: null,
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('oversightService', () => {
  it('lists conversation metadata, paged, with the MRN as the server masked it', async () => {
    const { requests } = stubApi({
      'GET /admin/conversations': () =>
        pageOf([
          {
            id: CV,
            kind: 'DIRECT',
            topic: null,
            patientMrn: 'MRN-•••42',
            participantCount: 2,
            messageCount: 7,
            readOnly: false,
            lastActivityAt: '2026-12-01T10:00:00.000Z',
          },
        ]),
    });
    const page = await oversightService.listConversations(2);
    expect(page.items[0]).toEqual({
      id: CV,
      kind: 'DIRECT',
      topic: null,
      patientMrn: 'MRN-•••42',
      participantCount: 2,
      messageCount: 7,
      readOnly: false,
      lastActivityAt: '2026-12-01T10:00:00.000Z',
    });
    expect(requests[0]?.query.get('page')).toBe('2');
    expect(requests[0]?.query.get('pageSize')).toBe('20');
  });

  it('refuses a row with an unknown kind rather than guessing', async () => {
    stubApi({
      'GET /admin/conversations': () =>
        pageOf([
          {
            id: CV,
            kind: 'BROADCAST',
            topic: null,
            patientMrn: null,
            participantCount: 1,
            messageCount: 0,
            readOnly: false,
            lastActivityAt: '',
          },
        ]),
    });
    await expect(oversightService.listConversations(1)).rejects.toMatchObject({
      code: 'malformed_response',
    });
  });

  it('requests access with the justification, the reason and the password', async () => {
    const { requests } = stubApi({
      [`POST /admin/conversations/${CV}/access-request`]: () => json(envelope(grant), 201),
    });
    const created = await oversightService.requestAccess(CV, {
      justificationCategory: 'complaint',
      reason: 'Patient complaint #412 about reply time',
      password: 'secret',
    });
    expect(created).toMatchObject({ id: REQ, status: 'pending', accessRef: 'CAR-ABC-123' });
    expect(requests[0]?.body).toEqual({
      justificationCategory: 'complaint',
      reason: 'Patient complaint #412 about reply time',
      password: 'secret',
    });
  });

  it('approves and revokes by request id', async () => {
    const { requests } = stubApi({
      [`POST /admin/conversations/access-requests/${REQ}/approve`]: () =>
        json(
          envelope({ ...grant, status: 'approved', expiresAt: '2026-12-01T11:00:00.000Z' }),
          201,
        ),
      [`POST /admin/conversations/access-requests/${REQ}/revoke`]: () =>
        json(envelope({ ...grant, status: 'revoked' }), 201),
    });
    await expect(oversightService.approve(REQ)).resolves.toMatchObject({ status: 'approved' });
    await expect(oversightService.revoke(REQ)).resolves.toMatchObject({ status: 'revoked' });
    expect(requests.map((request) => request.method)).toEqual(['POST', 'POST']);
  });

  it('reads content under a grant, and recognises the 403 that asks for one', async () => {
    stubApi({
      [`GET /admin/conversations/${CV}/content`]: () =>
        envelope({
          accessRef: 'CAR-ABC-123',
          readOnly: true,
          watermark: 'Medora · CAR-ABC-123 · admin-1',
          expiresAt: '2026-12-01T11:00:00.000Z',
          messages: [
            {
              id: 'm1',
              authorId: null,
              body: 'Started',
              sentAt: '2026-12-01T10:00:00.000Z',
              editedAt: null,
            },
          ],
        }),
    });
    await expect(oversightService.content(CV)).resolves.toMatchObject({
      accessRef: 'CAR-ABC-123',
      messages: [{ id: 'm1', authorId: null, body: 'Started' }],
    });

    stubApi({
      [`GET /admin/conversations/${CV}/content`]: () =>
        json(
          {
            message: 'Viewing message content requires an active access grant.',
            code: 'grant_required',
          },
          403,
        ),
    });
    const refusal: unknown = await oversightService.content(CV).catch((error: unknown) => error);
    expect(isGrantRequired(refusal)).toBe(true);
  });

  it('lists flags with a status filter and resolves one with its note', async () => {
    const { requests } = stubApi({
      'GET /admin/message-flags': () =>
        pageOf([
          {
            id: 'f1',
            messageId: 'm1',
            category: 'emergency_language',
            source: 'auto',
            excerpt: 'chest pain since this morning',
            status: 'open',
            resolution: null,
            resolutionNote: null,
            createdAt: '2026-12-01T10:00:00.000Z',
            resolvedAt: null,
          },
        ]),
      'POST /admin/message-flags/f1/resolve': () =>
        json(envelope({ id: 'f1', status: 'resolved', resolution: 'escalated' }), 201),
    });
    const flags = await oversightService.listFlags('open', 1);
    expect(flags.items[0]).toMatchObject({ id: 'f1', excerpt: 'chest pain since this morning' });
    expect(requests[0]?.query.get('status')).toBe('open');

    await oversightService.listFlags('all', 1);
    expect(requests[1]?.query.has('status')).toBe(false);

    await oversightService.resolveFlag('f1', {
      resolution: 'escalated',
      note: 'Called the patient',
    });
    expect(requests[2]?.body).toEqual({ resolution: 'escalated', note: 'Called the patient' });
  });
});
