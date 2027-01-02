import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { stubApi } from '@/test/api-stub';

import { HospitalScopeUnavailableSection } from './HospitalScopeUnavailableSection';

/**
 * A hospital function on the platform tier says it is unavailable and names
 * why, and never calls the endpoint (which would refuse, or, for the overview,
 * answer no figure).
 */

afterEach(() => vi.unstubAllGlobals());

describe('HospitalScopeUnavailableSection', () => {
  it.each([
    ['queue', 'Queue Management', /no platform-wide queue/],
    ['waiting-room', 'Waiting Room', /no platform-wide waiting room/],
    ['appointments', 'Appointment Oversight', /no platform-wide book/],
    ['clinic', 'Hospital Overview', /the API gives no figures across hospitals/],
  ] as const)('%s: header, explicit unavailable state, no request', (slug, heading, reason) => {
    const api = stubApi({});
    render(
      <MemoryRouter>
        <HospitalScopeUnavailableSection slug={slug} />
      </MemoryRouter>,
    );

    expect(screen.getByRole('heading', { level: 1, name: heading })).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: 'Not available at platform level' }),
    ).toBeInTheDocument();
    expect(screen.getByText(reason)).toBeInTheDocument();
    expect(screen.queryByText('Not connected yet')).not.toBeInTheDocument();
    expect(api.requests).toHaveLength(0);
  });
});
