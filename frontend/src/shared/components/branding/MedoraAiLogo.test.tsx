import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { Button } from '@/components/ui';

import { MedoraAiLogo } from './MedoraAiLogo';
import { MEDORA_GLYPHS, MEDORA_MARK_VIEWBOX } from './medoraLogoPaths';

describe('MedoraAiLogo', () => {
  it('draws the official Medora d·o symbol, theme-aware, not a generic AI glyph', () => {
    const { container } = render(<MedoraAiLogo className="h-5 w-5" />);
    const svg = container.querySelector('svg');

    expect(svg).toHaveAttribute('data-brand', 'medora-ai');
    expect(svg).toHaveAttribute('viewBox', MEDORA_MARK_VIEWBOX);
    expect(svg).toHaveAttribute('fill', 'currentColor');
    expect(svg).toHaveClass('h-5', 'w-5', 'shrink-0');
    const paths = container.querySelectorAll('path');
    expect(paths).toHaveLength(1);
    expect(paths[0]).toHaveAttribute('d', MEDORA_GLYPHS.ligature);
    // Not lucide's Sparkles, and no raster: nothing to download, nothing that ignores the theme.
    expect(svg).not.toHaveClass('lucide-sparkles');
    expect(container.querySelector('image, img')).toBeNull();
  });

  it('takes size like a lucide icon; stroke knobs never reach the filled glyph', () => {
    const { container } = render(<MedoraAiLogo size={16} strokeWidth={1.5} />);
    const svg = container.querySelector('svg');
    expect(svg).toHaveAttribute('width', '16');
    expect(svg).toHaveAttribute('height', '16');
    expect(svg).not.toHaveAttribute('stroke-width');
  });

  it('is decorative unless it is given a name', () => {
    const { container, rerender, getByRole } = render(<MedoraAiLogo />);
    expect(container.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');

    rerender(<MedoraAiLogo aria-label="Medora AI" />);
    const named = getByRole('img', { name: 'Medora AI' });
    expect(named).toBeInTheDocument();
    expect(named).not.toHaveAttribute('aria-hidden');
  });

  it('fills an icon slot the way a lucide icon does', () => {
    const { getByRole } = render(
      <Button variant="ai" leadingIcon={MedoraAiLogo}>
        Medora AI
      </Button>,
    );
    const button = getByRole('button', { name: 'Medora AI' });
    expect(button.querySelector('svg[data-brand="medora-ai"]')).toBeInTheDocument();
    expect(button.querySelector('svg[data-brand="medora-ai"]')).toHaveAttribute(
      'aria-hidden',
      'true',
    );
  });
});
