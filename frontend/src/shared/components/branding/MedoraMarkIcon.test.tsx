import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { doctorNavigation } from '@/layouts/navigation';

import { MEDORA_GLYPHS, MEDORA_MARK_VIEWBOX } from './medoraLogoPaths';
import { MedoraMarkIcon } from './MedoraMarkIcon';

describe('MedoraMarkIcon', () => {
  it('draws the approved d·o symbol only — no wordmark — in the item’s colour', () => {
    const { container } = render(<MedoraMarkIcon className="h-5 w-5" strokeWidth={2} />);
    const svg = container.querySelector('svg');

    expect(svg).toHaveAttribute('data-brand', 'medora-mark');
    expect(svg).toHaveAttribute('viewBox', MEDORA_MARK_VIEWBOX);
    expect(svg).toHaveAttribute('fill', 'currentColor');
    expect(svg).toHaveClass('h-5', 'w-5');
    // Lucide stroke knobs never reach a filled glyph.
    expect(svg).not.toHaveAttribute('stroke-width');
    const paths = container.querySelectorAll('path');
    expect(paths).toHaveLength(1);
    expect(paths[0]).toHaveAttribute('d', MEDORA_GLYPHS.ligature);
  });

  it('is decorative unless it is given a name', () => {
    const { container, rerender, getByRole } = render(<MedoraMarkIcon />);
    expect(container.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');

    rerender(<MedoraMarkIcon aria-label="Medora" />);
    expect(getByRole('img', { name: 'Medora' })).toBeInTheDocument();
  });

  it('is the icon of the sidebar’s AI Assistant item', () => {
    const assistant = doctorNavigation.sections
      .flatMap((section) => section.items)
      .find((item) => item.id === 'assistant');
    expect(assistant?.icon).toBe(MedoraMarkIcon);
  });
});
