import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { beforeAll, describe, expect, it, vi } from 'vitest';

import { NO_RELATED, type DoctorNotification } from '../model/types';

import { NotificationDetailDrawer } from './NotificationDetailDrawer';

beforeAll(() => {
  // jsdom has no <dialog> modal API; the Drawer opens through it.
  const proto = window.HTMLDialogElement.prototype as unknown as Record<string, unknown>;
  proto['showModal'] = function showModal(this: HTMLDialogElement) {
    this.open = true;
  };
  proto['close'] = function close(this: HTMLDialogElement) {
    this.open = false;
  };
});

const UUID = '3f2b8c1e-5a47-4d0e-9b61-0c2f7a9d1e54';

function notification(related: Partial<DoctorNotification['related']>): DoctorNotification {
  return {
    id: 'ntf-1',
    title: 'Critical result: Hemoglobin',
    body: 'A result was released.',
    category: 'laboratory',
    priority: 'critical',
    kind: 'alert',
    sender: 'Laboratory',
    createdAt: '2026-10-04T18:11:36.000Z',
    read: true,
    archived: false,
    favorite: false,
    pinned: false,
    related: { ...NO_RELATED, ...related },
  };
}

function Where() {
  const location = useLocation();
  return <output data-testid="where">{location.pathname}</output>;
}

function renderDrawer(value: DoctorNotification) {
  return render(
    <MemoryRouter initialEntries={['/doctor/notifications']}>
      <Routes>
        <Route
          path="*"
          element={
            <>
              <NotificationDetailDrawer
                notification={value}
                onClose={vi.fn()}
                onPatch={vi.fn()}
                onDelete={vi.fn()}
              />
              <Where />
            </>
          }
        />
      </Routes>
    </MemoryRouter>,
  );
}

describe('NotificationDetailDrawer related links', () => {
  it('opens the patient by its PT- public id', async () => {
    renderDrawer(notification({ patientId: 'PT-1004' }));
    await userEvent.click(screen.getByRole('button', { name: 'View patient' }));
    expect(screen.getByTestId('where').textContent).toBe('/doctor/patients/PT-1004');
  });

  it.each([
    ['appointmentId', 'APT-3001', 'Appointments', '/doctor/appointments/APT-3001'],
    ['labId', 'LAB-100001', 'Lab results', '/doctor/labs/LAB-100001'],
    ['prescriptionId', 'RX-200001', 'Prescriptions', '/doctor/pharmacy/RX-200001'],
    ['recordId', 'MR-10001', 'Medical record', '/doctor/medical-records/MR-10001'],
  ] as const)('opens %s %s', async (field, id, name, path) => {
    renderDrawer(notification({ [field]: id }));
    await userEvent.click(screen.getByRole('button', { name }));
    expect(screen.getByTestId('where').textContent).toBe(path);
  });

  it('shows the public id left-to-right', () => {
    renderDrawer(notification({ appointmentId: 'APT-3001' }));
    expect(screen.getByText('APT-3001').getAttribute('dir')).toBe('ltr');
  });

  it('offers no link for a uuid-shaped id and says it is not available', () => {
    renderDrawer(notification({ patientId: UUID, appointmentId: UUID }));
    expect(screen.queryByRole('button', { name: 'View patient' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Appointments' })).toBeNull();
    expect(screen.queryByText(UUID)).toBeNull();
    expect(screen.getAllByText('Not available')).toHaveLength(2);
  });

  it('offers no link for null ids', () => {
    renderDrawer(notification({}));
    expect(screen.queryByRole('button', { name: 'View patient' })).toBeNull();
    expect(screen.queryByText('Not available')).toBeNull();
  });
});
