import { Logger } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';

import { AppException } from '../../../common/errors/app.exception';
import type { AuthenticatedUser } from '../../../common/auth/authenticated-user';
import type { AiGatewayPort, AiGenerationRequest } from '../../../shared/ai';
import type { PatientAiMode } from '../repositories/patient-ai-conversation.repository';

import type { PatientDataCategory } from './patient-ai-intent';
import type { PatientFacingContext } from './patient-ai-prompt.builder';
import { ESCALATION_MESSAGE } from './patient-ai-red-flags';
import { PatientAiService } from './patient-ai.service';

/**
 * Medora AI's routing, without a database (ADR-050 amendment, 2026-12-12).
 *
 * The e2e spec (`test/patient-ai.e2e-spec.ts`) proves the same rules
 * against PostgreSQL. This one pins the decisions the service makes —
 * which categories reach `context.load`, what reaches the model, and that
 * legacy threads are untouched — with in-memory fakes.
 */

const PATIENT: AuthenticatedUser = {
  id: '00000000-0000-4000-8000-000000000001',
  role: 'patient',
  sessionId: 'session-1',
} as unknown as AuthenticatedUser;

const THREAD_ID = '00000000-0000-4000-8000-0000000000aa';

const CONTEXT: PatientFacingContext = {
  readAt: '2026-12-12T09:00:00.000Z',
  appointments: [
    {
      id: 'APT-7001',
      startsAt: '2026-12-20T10:00:00.000Z',
      durationMin: 30,
      status: 'confirmed',
      visitType: 'Consultation',
      department: 'Cardiology',
      doctorName: 'Dr Omar Haddad',
      specialty: 'Cardiology',
      hospital: 'Medora General',
    },
  ],
  labOrders: [
    {
      id: 'LAB-7001',
      testName: 'Lipid Panel',
      category: 'Chemistry',
      specimenType: 'Serum',
      status: 'completed',
      requestedAt: '2026-12-01T08:00:00.000Z',
      collectedAt: '2026-12-02T08:00:00.000Z',
      completedAt: '2026-12-03T08:00:00.000Z',
      hospital: 'Medora General',
    },
  ],
  insurance: {
    providerName: 'Nile Health',
    plan: 'Gold',
    validUntil: '2027-06-30',
    isActive: true,
    updatedAt: '2026-01-10T00:00:00.000Z',
  },
};

interface Harness {
  readonly service: PatientAiService;
  readonly conversations: Readonly<Record<'header' | 'beginTurn' | 'appendEscalation' | 'rename', ReturnType<typeof vi.fn>>>;
  readonly calls: AiGenerationRequest[];
  readonly loads: (readonly PatientDataCategory[] | undefined)[];
  readonly creates: PatientAiMode[];
  readonly requireLinked: ReturnType<typeof vi.fn>;
  readonly transcript: ReturnType<typeof vi.fn>;
  readonly settings: ReturnType<typeof vi.fn>;
}

function harness(options: {
  readonly mode?: PatientAiMode;
  readonly linked?: boolean;
  readonly previous?: string | null;
  /** The thread already holds an answered turn. */
  readonly answered?: boolean;
}): Harness {
  const calls: AiGenerationRequest[] = [];
  const loads: (readonly PatientDataCategory[] | undefined)[] = [];
  const creates: PatientAiMode[] = [];
  const linked = options.linked ?? true;
  const message = (role: 'USER' | 'ASSISTANT', content: string) => ({
    id: `${role}-1`,
    role,
    content,
    status: 'COMPLETE',
    error: null,
    escalated: false,
    createdAt: new Date(),
  });

  const conversations = {
    header: vi.fn(() => Promise.resolve({
      id: THREAD_ID,
      title: 'New conversation',
      patientMode: options.mode ?? 'unified',
      createdAt: new Date(),
      updatedAt: new Date(),
      _count: { messages: 0 },
    })),
    previousQuestion: vi.fn(() => Promise.resolve(options.previous ?? null)),
    beginTurn: vi.fn(({ content }: { content: string }) => Promise.resolve({
      user: message('USER', content),
      assistant: message('ASSISTANT', ''),
      reused: false,
      inFlight: false,
    })),
    turnsFor: vi.fn(() => Promise.resolve(options.answered ? [message('ASSISTANT', 'Tuesday at 10.')] : [])),
    finishMessage: vi.fn(({ content, status }: { content: string; status: string }) => Promise.resolve({
      ...message('ASSISTANT', content),
      status,
    })),
    rename: vi.fn(() => Promise.resolve()),
    appendEscalation: vi.fn(() => Promise.resolve('ASSISTANT-1')),
    create: vi.fn(({ mode }: { mode: PatientAiMode }) => {
      creates.push(mode);
      return Promise.resolve({ id: THREAD_ID, title: 'New conversation', patientMode: mode, createdAt: new Date() });
    }),
  };

  const notLinked = () =>
    AppException.conflict('This account is not linked to a patient record yet', 'patient_not_linked');
  const requireLinked = vi.fn(() => (linked ? Promise.resolve('PT-1') : Promise.reject(notLinked())));
  const context = {
    requireLinkedPatient: requireLinked,
    load: vi.fn((_user: unknown, _id: string, categories?: readonly PatientDataCategory[]) => {
      if (!linked) return Promise.reject(notLinked());
      loads.push(categories);
      return Promise.resolve(CONTEXT);
    }),
  };

  const gateway: AiGatewayPort = {
    async *generate(request: AiGenerationRequest) {
      calls.push(request);
      await Promise.resolve();
      yield { text: 'An answer.' };
    },
    describe: () => ({ name: 'Fake', version: 'test', configured: true }),
  };

  const transcript = vi.fn();
  const settings = vi.fn(() => Promise.resolve({ language: 'en' }));
  const service = new PatientAiService(
    conversations as never,
    context as never,
    { effective: settings } as never,
    { record: transcript } as never,
    { record: vi.fn(() => Promise.resolve()) },
    gateway,
  );

  return { service, conversations, calls, loads, creates, requireLinked, transcript, settings };
}

async function ask(h: Harness, content: string): Promise<string> {
  for await (const _frame of h.service.send(PATIENT, THREAD_ID, { content }, new AbortController().signal)) {
    // drain
  }
  expect(h.calls).toHaveLength(1);
  return h.calls[0]!.system;
}

describe('creating a thread', () => {
  it('defaults to unified, and needs no linked record', async () => {
    const h = harness({ linked: false });
    const created = await h.service.create(PATIENT, {});

    expect(created.mode).toBe('unified');
    expect(h.creates).toEqual(['unified']);
    expect(h.requireLinked).not.toHaveBeenCalled();
  });

  it('still refuses a legacy personal thread on an unlinked account (older apps)', async () => {
    const h = harness({ linked: false });

    await expect(h.service.create(PATIENT, { mode: 'personal' })).rejects.toMatchObject({
      code: 'patient_not_linked',
    });
  });
});

describe('a unified thread reads only what the message asks for', () => {
  it('a general question reads nothing', async () => {
    const h = harness({});
    const system = await ask(h, 'What is a CBC test?');

    expect(h.loads).toEqual([]);
    expect(system).not.toContain('patient_facing_data');
    expect(system).not.toContain('APT-7001');
  });

  it.each([
    ['When is my next appointment?', ['appointments'], 'APT-7001', ['LAB-7001', 'Nile Health']],
    ['هل نتيجة تحليلي جاهزة؟', ['tests'], 'LAB-7001', ['APT-7001', 'Nile Health']],
    ['Is my insurance still active?', ['insurance'], 'Nile Health', ['APT-7001', 'LAB-7001']],
  ] as const)('%j reads %j only', async (question, categories, present, absent) => {
    const h = harness({});
    const system = await ask(h, question);

    expect(h.loads).toEqual([categories]);
    expect(system).toContain(present);
    for (const fact of absent) expect(system).not.toContain(fact);
  });

  it.each([
    ['a general question in a new thread', { mode: 'unified' }, false],
    ['a general question after an earlier answer, which may quote the record', { mode: 'unified', answered: true }, true],
    ['a legacy general thread', { mode: 'general', answered: true }, false],
  ] as const)('the incident log marks %s as patient-bound: %j → %s', async (_label, options, bound) => {
    const h = harness(options);
    await ask(h, 'What is a CBC test?');

    expect(h.transcript).toHaveBeenCalledWith(expect.objectContaining({ patientBound: bound }));
  });

  it('an ambiguous question reads nothing and asks which', async () => {
    const h = harness({});
    const system = await ask(h, 'شو عندي؟');

    expect(h.loads).toEqual([]);
    expect(system).toMatch(/not clear which/);
  });

  it('a follow-up reuses the previous question’s category only', async () => {
    const h = harness({ previous: 'Do I have an appointment tomorrow?' });
    const system = await ask(h, 'What time is it?');

    expect(h.loads).toEqual([['appointments']]);
    expect(system).toContain('APT-7001');
  });

  it('an unlinked account gets an honest "not linked" prompt, not a 409', async () => {
    const h = harness({ linked: false });
    const system = await ask(h, 'When is my next appointment?');

    expect(system).toMatch(/not linked to a clinic patient record/);
    expect(system).not.toContain('patient_facing_data');
  });
});

describe('a send past the rate limit (#269)', () => {
  const LIMITED = AppException.rateLimited(30, 'Too many requests. Try again shortly.');

  async function frames(h: Harness, content: string, locale?: 'en' | 'ar') {
    const out = [];
    for await (const frame of h.service.send(PATIENT, THREAD_ID, { content, locale }, new AbortController().signal, LIMITED)) {
      out.push(frame);
    }
    return out;
  }

  it('is refused before anything is read, stored or generated', async () => {
    const h = harness({});
    await expect(frames(h, 'When is my next appointment?')).rejects.toBe(LIMITED);
    expect(h.conversations.header).not.toHaveBeenCalled();
    expect(h.conversations.beginTurn).not.toHaveBeenCalled();
    expect(h.conversations.appendEscalation).not.toHaveBeenCalled();
    expect(h.calls).toEqual([]);
  });

  it.each([['I have severe chest pain', 'en'], ['عندي ألم في الصدر', 'ar']] as const)(
    'still answers an emergency (%s) with the fixed text, storing nothing and calling no model',
    async (content, locale) => {
      const h = harness({});
      const [delta, done] = await frames(h, content, locale);
      expect(delta).toEqual({ type: 'delta', text: ESCALATION_MESSAGE[locale] });
      expect(done).toEqual({ type: 'done', messageId: null, status: 'complete', error: null, escalated: true });
      expect(h.conversations.header).toHaveBeenCalled();
      expect(h.conversations.beginTurn).not.toHaveBeenCalled();
      expect(h.conversations.appendEscalation).not.toHaveBeenCalled();
      expect(h.calls).toEqual([]);
    },
  );
});

describe('an emergency message when the database does not work', () => {
  const EMERGENCY = 'I have severe chest pain';
  const answered = (messageId: string | null) => [
    { type: 'delta', text: ESCALATION_MESSAGE.en },
    { type: 'done', messageId, status: 'complete', error: null, escalated: true },
  ];
  async function frames(h: Harness) {
    const out = [];
    for await (const frame of h.service.send(PATIENT, THREAD_ID, { content: EMERGENCY }, new AbortController().signal)) {
      out.push(frame);
    }
    return out;
  }

  it.each([['the exchange', 'appendEscalation', null], ['the title', 'rename', 'ASSISTANT-1']] as const)(
    'still answers with the fixed text when %s cannot be stored, and logs no patient text',
    async (_what, write, messageId) => {
      const h = harness({});
      h.conversations[write].mockRejectedValueOnce(new Error(`insert failed for "${EMERGENCY}"`));
      const logged = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      try {
        expect(await frames(h)).toEqual(answered(messageId));
        expect(h.calls).toEqual([]);
        expect(logged).toHaveBeenCalledTimes(1);
        expect(JSON.stringify(logged.mock.calls)).not.toContain('chest pain');
      } finally {
        logged.mockRestore();
      }
    },
  );

  it('answers in English when the language setting cannot be read; any other message fails', async () => {
    const h = harness({});
    h.settings.mockRejectedValue(new Error('no database'));
    expect(await frames(h)).toEqual(answered('ASSISTANT-1'));
    const signal = new AbortController().signal;
    await expect(h.service.send(PATIENT, THREAD_ID, { content: 'Hello' }, signal).next()).rejects.toThrow('no database');
  });
});

describe('legacy threads are unchanged', () => {
  it('a legacy general thread reads nothing, even for an own-data question', async () => {
    const h = harness({ mode: 'general' });
    const system = await ask(h, 'When is my next appointment?');

    expect(h.loads).toEqual([]);
    expect(system).not.toContain('patient_facing_data');
  });

  it('a legacy personal thread reads all three categories, as before', async () => {
    const h = harness({ mode: 'personal' });
    const system = await ask(h, 'What is a CBC test?');

    expect(h.loads).toEqual([undefined]);
    for (const fact of ['APT-7001', 'LAB-7001', 'Nile Health']) expect(system).toContain(fact);
  });

  it('a legacy personal thread on an unlinked account is still refused with 409', async () => {
    const h = harness({ mode: 'personal', linked: false });
    const run = async () => {
      for await (const _frame of h.service.send(
        PATIENT,
        THREAD_ID,
        { content: 'hello' },
        new AbortController().signal,
      )) {
        // drain
      }
    };

    await expect(run()).rejects.toMatchObject({ code: 'patient_not_linked' });
  });
});
