import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { Drawer, Modal } from '@/components/ui';
import { LocaleProvider } from '@/i18n';
import { loadCatalogue } from '@/i18n/messages';
import { setPreference } from '@/services/preferences';

import { IdleWarning } from './IdleWarning';

const auth = { lockingSoon: false, keepWorking: vi.fn() };
vi.mock('@/app/providers', () => ({ useAuth: () => auth }));

beforeAll(() => {
  // jsdom has neither method.
  Object.assign(window.HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) {
      this.open = true;
    },
    close(this: HTMLDialogElement) {
      this.open = false;
    },
  });
});

beforeEach(() => {
  auth.lockingSoon = true;
  auth.keepWorking.mockReset();
});

afterEach(() => {
  setPreference('locale', 'en');
});

const onClose = vi.fn();

function Screen({ drawer = false, modal }: { drawer?: boolean; modal?: boolean }) {
  return (
    <LocaleProvider>
      {/* The later dialog in the page is not always the one on top. */}
      {modal === undefined ? null : (
        <Modal open={modal} onClose={onClose} title="Raise alert">
          <input aria-label="Alert" />
        </Modal>
      )}
      <Drawer open={drawer} onClose={onClose} title="Details">
        <p>Drawer body</p>
      </Drawer>
      <IdleWarning />
    </LocaleProvider>
  );
}

/** jsdom has no `PointerEvent`, so `fireEvent.pointerDown` would lose the button. */
const pointerDown = (button: number) =>
  fireEvent(
    screen.getByRole('alert'),
    new MouseEvent('pointerdown', { bubbles: true, button }),
  );

const dialog = (name: string) => screen.getByRole('dialog', { name });

describe('IdleWarning', () => {
  it('shows nothing while the session is in use', () => {
    auth.lockingSoon = false;
    render(<Screen />);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('says that the session is about to lock, and how to keep it', async () => {
    render(<Screen />);
    expect(screen.getByRole('alert')).toHaveTextContent(
      /This session is about to lock.*Select “Keep working” to continue/,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Keep working' }));
    expect(auth.keepWorking).toHaveBeenCalled();
  });

  it('says it in Arabic', async () => {
    await loadCatalogue('ar');
    setPreference('locale', 'ar');
    render(<Screen />);
    expect(await screen.findByText('ستُقفل هذه الجلسة بعد قليل')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'متابعة العمل' })).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('اختر «متابعة العمل»');
  });

  // Nothing outside an open modal dialog can be seen, read out or pressed.
  // jsdom does not show that, so these check where the warning is.
  describe('with a dialog', () => {
    it('is inside a dialog that was open before', () => {
      render(<Screen modal />);
      expect(within(dialog('Raise alert')).getByRole('alert')).toBeInTheDocument();
    });

    it('follows dialogs that open and close while it shows', () => {
      const { rerender } = render(<Screen modal={false} />);
      expect(screen.getByRole('alert').closest('dialog')).toBeNull();

      rerender(<Screen modal={false} drawer />);
      expect(within(dialog('Details')).getByRole('alert')).toBeInTheDocument();

      // Opened from the drawer, so on top of it, though earlier in the page.
      rerender(<Screen modal drawer />);
      expect(within(dialog('Raise alert')).getByRole('alert')).toBeInTheDocument();

      rerender(<Screen modal={false} drawer />);
      expect(within(dialog('Details')).getByRole('alert')).toBeInTheDocument();

      rerender(<Screen modal={false} />);
      expect(screen.getByRole('alert').closest('dialog')).toBeNull();
    });

    it('leaves a dialog that is removed while it is open', () => {
      const { rerender } = render(<Screen modal />);
      rerender(<Screen />);
      expect(screen.getByRole('alert').closest('dialog')).toBeNull();
    });

    it('leaves a dialog that the browser closed itself', () => {
      render(<Screen modal />);
      const element = dialog('Raise alert') as HTMLDialogElement;
      act(() => {
        element.open = false;
        element.dispatchEvent(new Event('close'));
      });
      expect(screen.getByRole('alert').closest('dialog')).toBeNull();
    });

    it('stays in a dialog that was opened again before the event came', () => {
      render(<Screen modal />);
      act(() => {
        dialog('Raise alert').dispatchEvent(new Event('close'));
      });
      expect(within(dialog('Raise alert')).getByRole('alert')).toBeInTheDocument();
    });

    // A screen reader focuses a button before it presses it.
    it('gives the focus back to the field after a press by a screen reader', () => {
      render(<Screen modal />);
      const field = screen.getByRole('textbox', { name: 'Alert' });
      const button = screen.getByRole('button', { name: 'Keep working' });
      act(() => field.focus());
      act(() => button.focus());
      fireEvent.click(button);
      expect(field).toHaveFocus();
    });

    it('does not close the dialog or lose what was typed', async () => {
      render(<Screen modal />);
      const field = screen.getByRole('textbox', { name: 'Alert' });
      await userEvent.type(field, 'Typed text');
      await userEvent.click(screen.getByRole('button', { name: 'Keep working' }));
      expect(onClose).not.toHaveBeenCalled();
      expect(field).toHaveValue('Typed text');
      expect(field).toHaveFocus();
    });
  });

  it('stays until the press that takes it away is over, so nothing beneath gets the click', async () => {
    const { rerender } = render(<Screen />);
    pointerDown(0);
    // `AuthProvider` counts the press itself, before the click.
    auth.lockingSoon = false;
    rerender(<Screen />);
    expect(screen.getByRole('alert')).toBeInTheDocument();

    act(() => {
      window.dispatchEvent(new Event('pointerup'));
    });
    expect(screen.getByRole('alert')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  });

  it.each(['contextmenu', 'blur'])('ends a press whose release is lost: %s', async (name) => {
    const { rerender } = render(<Screen />);
    pointerDown(0);
    auth.lockingSoon = false;
    rerender(<Screen />);
    act(() => {
      window.dispatchEvent(new Event(name));
    });
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  });

  // It opens a menu, which can keep the release to itself, and no click follows.
  it('does not wait for the end of a right click', () => {
    const { rerender } = render(<Screen />);
    pointerDown(2);
    auth.lockingSoon = false;
    rerender(<Screen />);
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
