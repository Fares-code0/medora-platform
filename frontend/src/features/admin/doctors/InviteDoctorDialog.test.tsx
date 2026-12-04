import { render, screen } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { LocaleProvider, loadCatalogue, setFormatLocale } from '@/i18n';
import { setPreference } from '@/services/preferences';

import { InviteDoctorDialog } from './InviteDoctorDialog';

/**
 * #49: the invite dialog's copy is in the catalogues, and it no longer names
 * a platform-wide default clinic ("Medora Central by default"), which is not
 * true under Multi-Hospital.
 */

beforeAll(() => {
  const proto = window.HTMLDialogElement.prototype as unknown as Record<string, unknown>;
  proto['showModal'] = function showModal(this: HTMLDialogElement) {
    this.setAttribute('open', '');
  };
  proto['close'] = function close(this: HTMLDialogElement) {
    this.removeAttribute('open');
  };
});

afterEach(() => {
  window.localStorage.clear();
  setFormatLocale('en');
});

function renderDialog() {
  return render(
    <LocaleProvider>
      <InviteDoctorDialog
        open
        specialties={['Cardiology']}
        submitting={false}
        error={null}
        onClose={vi.fn()}
        onConfirm={vi.fn()}
      />
    </LocaleProvider>,
  );
}

describe('InviteDoctorDialog', () => {
  it('names no default clinic', () => {
    renderDialog();
    expect(screen.getByText(/can be set on their profile/)).toBeInTheDocument();
    expect(screen.queryByText(/Medora Central|by default/)).not.toBeInTheDocument();
  });

  it('is translated for an Arabic reader', async () => {
    await loadCatalogue('ar');
    setPreference('locale', 'ar');
    renderDialog();

    expect(screen.getByText('دعوة طبيب')).toBeInTheDocument();
    expect(screen.getByText('بانتظار التحقق')).toBeInTheDocument();
    expect(screen.queryByText(/Invite a doctor|Pending verification/)).not.toBeInTheDocument();
  });
});
