import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { Button } from './Button';

/**
 * A loading button stays focusable, so it is `aria-disabled` rather than
 * `disabled` — and a browser still submits a form from it unless told not to.
 */
describe('Button while loading', () => {
  function form(loading: boolean) {
    const onSubmit = vi.fn((event: { preventDefault: () => void }) => event.preventDefault());
    const onClick = vi.fn();
    render(
      <form onSubmit={onSubmit}>
        <input aria-label="Note" />
        <Button type="submit" loading={loading} onClick={onClick}>
          Save
        </Button>
      </form>,
    );
    return { onSubmit, onClick };
  }

  it('submits neither on a press nor on Enter', async () => {
    const user = userEvent.setup();
    const { onSubmit, onClick } = form(true);
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await user.type(screen.getByLabelText('Note'), 'x{Enter}');
    expect(onSubmit).not.toHaveBeenCalled();
    expect(onClick).not.toHaveBeenCalled();
  });

  it('submits once it is no longer loading', async () => {
    const user = userEvent.setup();
    const { onSubmit, onClick } = form(false);
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onClick).toHaveBeenCalledTimes(1);
  });
});
