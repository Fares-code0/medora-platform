import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';

import { MEDORA_GLYPHS } from '@/shared/components/branding';

import { AiDashboard } from './AiDashboard';

/**
 * The Medora AI welcome card names the assistant with the brand's own `d·o`
 * symbol — it used to show lucide's Sparkles in the same circular badge.
 */
function renderDashboard() {
  return render(
    <MemoryRouter>
      <AiDashboard
        userName="Dr. Amelia Chen"
        conversations={[]}
        prompts={[]}
        favoritePromptIds={[]}
        onOpenConversation={() => undefined}
        onUsePrompt={() => undefined}
        onTogglePromptFavorite={() => undefined}
        onNewChat={() => undefined}
      />
    </MemoryRouter>,
  );
}

describe('the Medora AI welcome card', () => {
  it('carries the official Medora symbol in its circular badge, not Sparkles', () => {
    renderDashboard();

    const heading = screen.getByRole('heading', { name: 'Good to see you, Dr. Amelia Chen' });
    const badge = heading.closest('.min-w-0')?.previousElementSibling;
    expect(badge).toHaveClass('rounded-pill', 'h-10', 'w-10');
    const mark = badge?.querySelector('svg[data-brand="medora-ai"]');
    expect(mark).not.toBeNull();
    expect(mark?.querySelector('path')).toHaveAttribute('d', MEDORA_GLYPHS.ligature);
    expect(document.querySelector('.lucide-sparkles')).toBeNull();
  });
});
