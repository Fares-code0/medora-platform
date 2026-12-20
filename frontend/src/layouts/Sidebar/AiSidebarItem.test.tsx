import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { DEFAULT_DOCTOR_PROFILE } from '@/app/providers/DoctorProfileProvider';
import { ThemeProvider } from '@/app/providers/ThemeProvider';
import { routes } from '@/routes';

import { doctorNavigation } from '../navigation';

import { AppSidebar } from './AppSidebar';

/**
 * The sidebar's Medora AI entry wears the AI button's glass — and nothing
 * else about it changes: same link, same route, same permission and
 * availability gates, and no other row restyled.
 */

const state = vi.hoisted(() => ({ denied: [] as string[], available: true }));

vi.mock('@/app/providers', () => ({
  useAuth: () => ({ user: { id: 'doctor-1', name: 'Amelia Chen', role: 'doctor' } }),
  useCan: () => (permission: string) => !state.denied.includes(permission),
  useDoctorProfile: () => ({ profile: { ...DEFAULT_DOCTOR_PROFILE, fullName: 'Dr. Amelia Chen' } }),
}));

vi.mock('@/configs/ai-availability', () => ({
  isAiAssistantAvailable: () => state.available,
}));

vi.mock('./useActiveHospital', () => ({ useActiveHospital: () => null }));

afterEach(() => {
  state.denied = [];
  state.available = true;
});

function renderSidebar(collapsed = false, path = '/doctor/overview') {
  render(
    <ThemeProvider>
      <MemoryRouter initialEntries={[path]}>
        <AppSidebar config={doctorNavigation} collapsed={collapsed} />
      </MemoryRouter>
    </ThemeProvider>,
  );
  return screen.getByRole('navigation', { name: 'Main' });
}

describe('AppSidebar — Medora AI entry', () => {
  it('is the same link to the assistant, styled as the AI button with its sphere', () => {
    const nav = renderSidebar();
    const link = within(nav).getByRole('link', { name: 'Medora AI' });

    expect(link).toHaveAttribute('href', routes.doctor.assistant);
    expect(link).toHaveClass('medora-ai-nav');
    expect(within(link).getByTestId('medora-ai-orb')).toBeInTheDocument();
    // The sphere is decoration: the link is named by its label alone.
    expect(within(link).getByTestId('medora-ai-orb')).toHaveAttribute('aria-hidden', 'true');
  });

  it('restyles no other row', () => {
    const nav = renderSidebar();
    const styled = nav.querySelectorAll('.medora-ai-nav');

    expect(styled).toHaveLength(1);
    expect(within(nav).getByRole('link', { name: 'Overview' })).not.toHaveClass('medora-ai-nav');
  });

  it('keeps the active state when the assistant is the current page', () => {
    const nav = renderSidebar(false, routes.doctor.assistant);

    expect(within(nav).getByRole('link', { name: 'Medora AI' })).toHaveAttribute(
      'aria-current',
      'page',
    );
  });

  it('is still the circular button on the collapsed rail, named for assistive technology', () => {
    const nav = renderSidebar(true);
    const link = within(nav).getByRole('link', { name: 'Medora AI' });

    expect(link).toHaveClass('medora-ai-nav');
    expect(link).toHaveAttribute('aria-label', 'Medora AI');
  });

  it('still disappears without ai.use, or when the assistant is unavailable in this build', () => {
    state.denied = ['ai.use'];
    let nav = renderSidebar();
    expect(within(nav).queryByRole('link', { name: 'Medora AI' })).not.toBeInTheDocument();
    document.body.innerHTML = '';

    state.denied = [];
    state.available = false;
    nav = renderSidebar();
    expect(within(nav).queryByRole('link', { name: 'Medora AI' })).not.toBeInTheDocument();
  });
});
