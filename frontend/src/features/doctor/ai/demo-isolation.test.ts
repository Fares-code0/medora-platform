import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { apiClient, ApiClient } from '@/api/client';
import { fetchActiveHospital } from '@/api/endpoints/session';
import { isAiAssistantAvailable } from '@/configs/ai-availability';
import {
  assertMockTransportAllowed,
  isDemoAiMockAllowed,
  MockTransportRefusedError,
  setMockTransportBypassForTests,
} from '@/configs/demo-isolation';

import { onlyInDemo, unavailableAiService } from './http/unavailable-ai-service';
import { mockAiService } from './mock/mock-ai-service';
import { AI_UNAVAILABLE } from './model/ai-service';
import { DEFAULT_AI_SETTINGS, GENERAL_CONTEXT } from './model/types';

/**
 * Owner decision M1: the public demo may use the AI mock; nothing else may,
 * and a mock build never reaches any backend. `env.enableMocks` is a module
 * constant, so it is driven through a getter; the raw `import.meta.env` values
 * the demo definition reads are driven with `vi.stubEnv`.
 */

const flags = vi.hoisted(() => ({ enableMocks: true }));
vi.mock('@/configs/env', async (importOriginal) => {
  const actual = await importOriginal<{ env: Record<string, unknown> }>();
  return {
    ...actual,
    env: {
      ...actual.env,
      get enableMocks() {
        return flags.enableMocks;
      },
    },
  };
});

const generateInput = {
  prompt: 'summarise',
  promptId: null,
  context: GENERAL_CONTEXT,
  settings: DEFAULT_AI_SETTINGS,
  attempt: 1,
} as const;

/** The designated demo, as vercel.json builds it. */
function demoConfig(): void {
  flags.enableMocks = true;
  vi.stubEnv('VITE_APP_ENV', 'staging');
  vi.stubEnv('VITE_ENABLE_MOCKS', 'true');
}

let fetchSpy: ReturnType<typeof vi.fn>;

beforeEach(() => {
  fetchSpy = vi.fn(() => Promise.reject(new Error('the network must not be reached')));
  vi.stubGlobal('fetch', fetchSpy);
  // These tests are about the guard, so it is on (setup.ts turns it off).
  setMockTransportBypassForTests(false);
});

afterEach(() => {
  setMockTransportBypassForTests(true);
  flags.enableMocks = true;
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('the designated demo (staging, mocks on, not production)', () => {
  it('allows the AI mock, and it answers', async () => {
    demoConfig();
    expect(isDemoAiMockAllowed()).toBe(true);
    expect(isAiAssistantAvailable()).toBe(true);

    const demoAi = onlyInDemo(mockAiService);
    const created = demoAi.createConversation({ context: GENERAL_CONTEXT });
    expect(created.id).toBeTruthy();
    const list = await demoAi.listConversations();
    expect(list.length).toBeGreaterThan(0);
  });

  it('answers with synthetic, labelled demo content', async () => {
    demoConfig();
    const list = await onlyInDemo(mockAiService).listConversations();
    expect(list.some((c) => c.title.startsWith('[Demo]'))).toBe(true);
  });
});

describe('persistence: AI mock output cannot reach a clinical service', () => {
  it('create, list, update, delete and generate never touch fetch', async () => {
    demoConfig();
    const getSpy = vi.spyOn(apiClient, 'get');
    const postSpy = vi.spyOn(apiClient, 'post');
    const putSpy = vi.spyOn(apiClient, 'put');
    const patchSpy = vi.spyOn(apiClient, 'patch');
    const deleteSpy = vi.spyOn(apiClient, 'delete');

    const demoAi = onlyInDemo(mockAiService);
    const created = demoAi.createConversation({ context: GENERAL_CONTEXT });
    await demoAi.updateConversation(created.id, { title: 'renamed' });
    await demoAi.listConversations();
    await demoAi.generateReply(generateInput);
    await demoAi.deleteConversation(created.id);

    for (const spy of [getSpy, postSpy, putSpy, patchSpy, deleteSpy]) {
      expect(spy).not.toHaveBeenCalled();
    }
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe('transport isolation: a mock build sends nothing', () => {
  it('refuses every verb with a typed error, and fetch is never called', async () => {
    demoConfig();
    const client = new ApiClient('https://api.production.example/api/v1');
    const attempts = [
      () => client.get('/patients'),
      () => client.post('/medical-records', { note: 'x' }),
      () => client.put('/me/profile/photo', {}),
      () => client.patch('/me/profile', {}),
      () => client.delete('/patients/p-1'),
    ];
    for (const attempt of attempts) {
      await expect(attempt()).rejects.toBeInstanceOf(MockTransportRefusedError);
    }
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('refuses through the shared client and an http adapter call', async () => {
    demoConfig();
    await expect(fetchActiveHospital()).rejects.toMatchObject({
      code: 'MOCK_TRANSPORT_REFUSED',
    });
    await expect(apiClient.get('/auth/session')).rejects.toMatchObject({
      code: 'MOCK_TRANSPORT_REFUSED',
    });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('does not name the path in the error (it can carry a patient handle)', () => {
    demoConfig();
    try {
      assertMockTransportAllowed('GET');
      expect.unreachable();
    } catch (error) {
      expect(String((error as Error).message)).not.toContain('/');
    }
  });

  it('lets a real build through: mocks off sends the request', async () => {
    flags.enableMocks = false;
    vi.stubEnv('VITE_APP_ENV', 'production');
    vi.stubEnv('VITE_ENABLE_MOCKS', 'false');
    fetchSpy.mockResolvedValue(new Response('{}', { status: 200 }));
    await new ApiClient('https://api.example/v1').get('/x');
    expect(fetchSpy).toHaveBeenCalledOnce();
  });
});

describe('production and misconfiguration: the mock is never selectable', () => {
  const unavailable = async (): Promise<void> => {
    const guarded = onlyInDemo(mockAiService);
    await expect(guarded.generateReply(generateInput)).rejects.toMatchObject({
      code: AI_UNAVAILABLE,
    });
    await expect(guarded.listConversations()).rejects.toMatchObject({ code: AI_UNAVAILABLE });
    await expect(guarded.updateConversation('c', {})).rejects.toMatchObject({
      code: AI_UNAVAILABLE,
    });
    await expect(guarded.deleteConversation('c')).rejects.toMatchObject({ code: AI_UNAVAILABLE });
    expect(() => guarded.createConversation({ context: GENERAL_CONTEXT })).toThrow(AI_UNAVAILABLE);
    expect(isDemoAiMockAllowed()).toBe(false);
    expect(isAiAssistantAvailable()).toBe(false);
  };

  it('production config (APP_ENV=production, mocks off)', async () => {
    flags.enableMocks = false;
    vi.stubEnv('VITE_APP_ENV', 'production');
    vi.stubEnv('VITE_ENABLE_MOCKS', 'false');
    await unavailable();
  });

  it('production mode folds the build constant: no demo even with every flag set', async () => {
    demoConfig();
    // Vitest cannot define a boolean; the stripped build forces `env.enableMocks`
    // false and the guard reads the same constant. The real constant is proven
    // by `npm run build` and the dist scan.
    flags.enableMocks = false;
    await unavailable();
  });

  it('VITE_APP_ENV=production with mocks requested is not the demo', async () => {
    flags.enableMocks = true;
    vi.stubEnv('VITE_APP_ENV', 'production');
    vi.stubEnv('VITE_ENABLE_MOCKS', 'true');
    await unavailable();
  });

  it('VITE_APP_ENV missing is not the demo', async () => {
    demoConfig();
    vi.stubEnv('VITE_APP_ENV', undefined);
    await unavailable();
  });

  it('VITE_APP_ENV invalid is not the demo', async () => {
    demoConfig();
    vi.stubEnv('VITE_APP_ENV', 'demo');
    await unavailable();
  });

  it('VITE_ENABLE_MOCKS missing, empty, false or invalid is not the demo', async () => {
    for (const value of [undefined, '', 'false', 'TRUE', 'yes']) {
      demoConfig();
      vi.stubEnv('VITE_ENABLE_MOCKS', value);
      await unavailable();
    }
  });

  it('the unavailable service itself returns no text', async () => {
    await expect(unavailableAiService.generateReply(generateInput)).rejects.toMatchObject({
      code: AI_UNAVAILABLE,
    });
  });
});
