import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { fireEvent, render, screen, within } from '@testing-library/react';
import type * as ReactRouterDom from 'react-router-dom';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { routes } from '@/routes';

import { BottomTabBar } from './BottomTabBar';
import { adminNavigation, doctorNavigation, type NavigationConfig } from './navigation';

/**
 * The mobile shell's Medora AI sphere: the floating action button over the
 * bottom bar's glass frame. It is the below-md twin of the navbar launcher,
 * so it must answer to the same gate (doctor shell, `ai.use`, assistant
 * available) and go to the same place — and it must stay out of the tab
 * row, so it never takes a tab's click.
 */

const can = vi.fn();
const available = vi.fn(() => true);
const navigate = vi.fn();

vi.mock('@/app/providers', () => ({ useCan: () => can }));
vi.mock('@/configs/ai-availability', () => ({ isAiAssistantAvailable: () => available() }));
vi.mock('react-router-dom', async (importOriginal) => ({
  ...(await importOriginal<typeof ReactRouterDom>()),
  useNavigate: () => navigate,
}));

function renderBar(config: NavigationConfig = doctorNavigation) {
  return render(
    <MemoryRouter>
      <BottomTabBar config={config} onMore={() => undefined} />
    </MemoryRouter>,
  );
}

const sphere = () => screen.queryByTestId('medora-ai-sphere');

beforeEach(() => {
  can.mockReset();
  available.mockReturnValue(true);
  navigate.mockReset();
});

describe('the mobile Medora AI sphere', () => {
  it('floats over the glass frame for a doctor who holds ai.use', () => {
    can.mockImplementation(() => true);
    const { container } = renderBar();

    const button = screen.getByRole('button', { name: 'Open Medora AI' });
    expect(button).toBe(sphere());
    expect(button.querySelector('svg[data-brand="medora-ai"]')).not.toBeNull();
    const dock = container.querySelector('.medora-dock');
    expect(dock).toHaveAttribute('data-ai-sphere');
    expect(screen.getByRole('navigation')).toHaveClass('medora-glass-frame');
  });

  it('sits outside the tab row, which keeps its four tabs and More', () => {
    can.mockImplementation(() => true);
    renderBar();

    const nav = screen.getByRole('navigation');
    expect(within(nav).queryByTestId('medora-ai-sphere')).toBeNull();
    expect(within(nav).getAllByRole('link')).toHaveLength(4);
    expect(within(nav).getByRole('button', { name: 'More' })).toBeInTheDocument();
  });

  it('opens the assistant through the existing route', () => {
    can.mockImplementation(() => true);
    renderBar();

    fireEvent.click(screen.getByRole('button', { name: 'Open Medora AI' }));
    expect(navigate).toHaveBeenCalledWith(routes.doctor.assistant);
  });

  it('is withheld without ai.use, and the dock reserves no room for it', () => {
    can.mockImplementation((permission: string) => permission !== 'ai.use');
    const { container } = renderBar();

    expect(sphere()).toBeNull();
    expect(container.querySelector('.medora-dock')).not.toHaveAttribute('data-ai-sphere');
  });

  it('is withheld when the assistant is unavailable in this build', () => {
    can.mockImplementation(() => true);
    available.mockReturnValue(false);
    renderBar();

    expect(sphere()).toBeNull();
  });

  it('stays a doctor affordance — the admin bar never shows it', () => {
    can.mockImplementation(() => true);
    renderBar(adminNavigation);

    expect(sphere()).toBeNull();
    expect(screen.getByRole('navigation')).toHaveClass('medora-glass-frame');
  });
});

describe('the dock and sphere stylesheet', () => {
  // jsdom evaluates no CSS, so the rules that carry behaviour are pinned at
  // the source, the way palette.test.ts reads tokens.css.
  const css = readFileSync(join(__dirname, 'AiSphere.css'), 'utf8');

  it('stops the sphere’s float under both reduced-motion switches', () => {
    expect(css).toMatch(
      /@media \(prefers-reduced-motion: reduce\)\s*\{\s*button\.medora-ai-sphere\s*\{\s*animation: none;/,
    );
    expect(css).toMatch(/html\[data-reduce-motion='on'\] button\.medora-ai-sphere\s*\{\s*animation: none;/);
  });

  it('paints no strip of its own, and lets taps through everywhere but the frame and sphere', () => {
    const dock = /\.medora-dock \{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(dock).toContain('background: transparent;');
    expect(dock).toContain('pointer-events: none;');
    expect(css).toMatch(
      /\.medora-dock > \.medora-glass-frame,\s*\.medora-dock > \.medora-ai-sphere \{\s*pointer-events: auto;/,
    );
  });

  it('keeps the sphere at least the 44px minimum touch target', () => {
    const size = /--sphere-size: (\d+)px;/.exec(css)?.[1];
    expect(Number(size)).toBeGreaterThanOrEqual(44);
  });
});
