import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { RouteObject } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { apiClient } from '@/api/client';
import { selectService } from '@/api/seam';
import { appRoutes } from '@/app/router';
import { RequirePermission } from '@/app/router/guards';
import { isAiAssistantAvailable } from '@/configs/ai-availability';
import { AiAssistantWidget } from '@/features/doctor/dashboard/components/AiAssistantWidget';
import { LocaleProvider } from '@/i18n';
import { loadAllCatalogues } from '@/i18n/messages';
import { doctorNavigation } from '@/layouts/navigation';
import { routes } from '@/routes';

import { unavailableAiService } from './http/unavailable-ai-service';
import { mockAiService } from './mock/mock-ai-service';
import { AI_UNAVAILABLE } from './model/ai-service';
import { DEFAULT_AI_SETTINGS, GENERAL_CONTEXT } from './model/types';
import { AiUnavailablePage } from './pages/AiUnavailablePage';
import { aiService } from './service';

/**
 * D-09: the assistant's only adapter is a mock that fabricates clinical
 * prose, so a production build must answer "unavailable", never the mock.
 */

// The build defines MEDORA_MOCKS_STRIPPED as the boolean `true` (a `define`),
// which vitest cannot reproduce — its `import.meta.env` stringifies values.
// So "production" is simulated through the other half of the same rule,
// `env.enableMocks === false`, which the stripped constant forces; the real
// constant is proven by the build and the dist scan (see the report).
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
const PRODUCTION = (): void => {
  flags.enableMocks = false;
};
afterEach(() => {
  flags.enableMocks = true;
});

const input = (prompt: string) =>
  ({
    prompt,
    promptId: null,
    context: { mode: 'patient', patientId: 'p-1', patientName: 'Zed Realpatient', refId: 'REC-9' },
    settings: DEFAULT_AI_SETTINGS,
    attempt: 2,
  }) as const;

describe('production build (mocks stripped)', () => {
  it('selects the unavailable service, never the mock', () => {
    PRODUCTION();
    const selected = selectService({ mock: mockAiService, http: unavailableAiService });
    expect(selected).toBe(unavailableAiService);
    expect(isAiAssistantAvailable()).toBe(false);
  });

  it('fails every call with the typed AI_UNAVAILABLE state and returns no text', async () => {
    await expect(unavailableAiService.generateReply(input('summarise'))).rejects.toMatchObject({
      code: AI_UNAVAILABLE,
    });
    await expect(unavailableAiService.listConversations()).rejects.toMatchObject({
      code: AI_UNAVAILABLE,
    });
    await expect(unavailableAiService.updateConversation('c', {})).rejects.toMatchObject({
      code: AI_UNAVAILABLE,
    });
    await expect(unavailableAiService.deleteConversation('c')).rejects.toMatchObject({
      code: AI_UNAVAILABLE,
    });
    expect(() => unavailableAiService.createConversation({ context: GENERAL_CONTEXT })).toThrow(
      AI_UNAVAILABLE,
    );
  });

  it('hides the assistant from navigation', () => {
    const item = doctorNavigation.sections
      .flatMap((section) => section.items)
      .find((candidate) => candidate.id === 'assistant');
    expect(item?.isAvailable?.()).toBe(true);
    PRODUCTION();
    expect(item?.isAvailable?.()).toBe(false);
  });

  it('shows the dashboard widget as unavailable, with no way in', () => {
    PRODUCTION();
    render(
      <MemoryRouter>
        <LocaleProvider>
          <AiAssistantWidget />
        </LocaleProvider>
      </MemoryRouter>,
    );
    expect(screen.getByText(/not available/i)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /open medora ai/i })).toBeNull();
  });
});

describe('the unavailable page and its copy', () => {
  it('renders the unavailable state', () => {
    render(
      <MemoryRouter>
        <LocaleProvider>
          <AiUnavailablePage />
        </LocaleProvider>
      </MemoryRouter>,
    );
    expect(screen.getByText('Medora AI is not available')).toBeTruthy();
  });

  it('is translated in every locale', async () => {
    const catalogues = await loadAllCatalogues();
    const keys = [
      'ai.unavailable.title',
      'ai.unavailable.body',
      'ai.unavailable.back',
      'doctorDashboard.ai.unavailable',
    ] as const;
    for (const [locale, catalogue] of Object.entries(catalogues)) {
      for (const key of keys) {
        const text = (catalogue as Record<string, string | undefined>)[key];
        expect(text, `${locale} ${key}`).toBeTruthy();
        if (locale !== 'en') expect(text, `${locale} ${key}`).not.toBe(catalogues.en[key]);
      }
    }
  });
});

describe('the route', () => {
  function find(routeObjects: readonly RouteObject[]): RouteObject | null {
    for (const route of routeObjects) {
      const child = route.children?.find((c) => c.path === routes.doctor.assistant);
      if (child) return route;
      const nested = find(route.children ?? []);
      if (nested) return nested;
    }
    return null;
  }

  it('sits behind RequirePermission("ai.use")', () => {
    const guard = find(appRoutes);
    expect(guard).not.toBeNull();
    const element = guard?.element as { type: unknown; props: { permission: string } };
    expect(element.type).toBe(RequirePermission);
    expect(element.props.permission).toBe('ai.use');
  });
});

describe('development / test (mocks enabled)', () => {
  it('still answers with the mock, without echoing the real patient or record id', async () => {
    expect(isAiAssistantAvailable()).toBe(true);
    const reply = await aiService.generateReply(input('Summarise this patient'));
    expect(reply).toMatch(/mock response/i);
    expect(reply).not.toContain('Zed Realpatient');
    expect(reply).not.toContain('REC-9');
    const greeting = aiService.createConversation({
      context: input('x').context,
      seedGreeting: true,
    });
    expect(JSON.stringify(greeting.messages)).not.toContain('Zed Realpatient');
    expect(JSON.stringify(greeting.messages)).not.toContain('REC-9');
  });

  it('labels the seeded conversations as demo', async () => {
    const list = await aiService.listConversations();
    const seeded = list.filter((c) => c.id.startsWith('conv-seed'));
    expect(seeded.length).toBeGreaterThan(0);
    for (const c of seeded) expect(c.title).toMatch(/^\[Demo\]/);
  });
});

describe('AI text never reaches persistence', () => {
  it('makes no HTTP call while generating, creating or updating', async () => {
    const spies = (['get', 'post', 'put', 'patch', 'delete'] as const).map((method) =>
      vi.spyOn(apiClient, method).mockRejectedValue(new Error('unexpected request')),
    );
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const reply = await mockAiService.generateReply(input('Summarise this patient'));
    const conversation = mockAiService.createConversation({ context: GENERAL_CONTEXT });
    await mockAiService.updateConversation(conversation.id, {
      messages: [
        {
          id: 'm',
          role: 'assistant',
          content: reply,
          createdAt: '',
          status: 'complete',
          error: null,
        },
      ],
    });
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });

  it('has no write path in the feature source (no api client, no record/note services)', () => {
    const files: string[] = [];
    const walk = (dir: string): void => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) walk(path);
        else if (/\.tsx?$/.test(name) && !/\.test\./.test(name)) files.push(path);
      }
    };
    walk(__dirname);
    const offenders = files.filter((file) =>
      /from '@\/api\/(client|http)'|recordService|labService|notificationService|messagingService/.test(
        readFileSync(file, 'utf8'),
      ),
    );
    expect(offenders).toStrictEqual([]);
  });
});
