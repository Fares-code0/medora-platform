import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { notConnected } from '@/api/http';
import type { ApiError } from '@/types/api';

import { ErrorState } from './ErrorState';

describe('ErrorState', () => {
  it('offers Retry for an ordinary failure', () => {
    render(<ErrorState error={new Error('boom')} onRetry={vi.fn()} />);

    expect(screen.getByRole('alert')).toHaveTextContent("Couldn't load this section");
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
  });

  it('says a not-connected feature is not connected, and offers no Retry that cannot help', () => {
    render(<ErrorState error={notConnected('messaging')} onRetry={vi.fn()} />);

    expect(screen.getByRole('alert')).toHaveTextContent('Not connected yet');
    expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
  });

  describe('hospital and clinical-context refusals (#37, #33)', () => {
    const forbidden = (code?: string): ApiError =>
      code === undefined ? { kind: 'forbidden' } : { kind: 'forbidden', code };

    it('names a 403 hospital_scope_required instead of a generic load failure', () => {
      render(<ErrorState error={forbidden('hospital_scope_required')} onRetry={vi.fn()} />);

      const alert = screen.getByRole('alert');
      expect(alert).toHaveTextContent('This needs a hospital workspace');
      expect(alert).toHaveTextContent('belongs to a single hospital');
      expect(alert).not.toHaveTextContent("Couldn't load this section");
      // The session's context can change, so Retry stays.
      expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
    });

    it('names a 403 clinical_standing_required without claiming why', () => {
      render(<ErrorState error={forbidden('clinical_standing_required')} onRetry={vi.fn()} />);

      const alert = screen.getByRole('alert');
      expect(alert).toHaveTextContent('Clinical access is not available');
      expect(alert).toHaveTextContent('does not currently have clinical access');
    });

    it('keeps the default wording for an unknown code, a bare 403, and the same code on another kind', () => {
      const { rerender } = render(<ErrorState error={forbidden('some_future_code')} />);
      expect(screen.getByRole('alert')).toHaveTextContent("Couldn't load this section");

      rerender(<ErrorState error={forbidden()} />);
      expect(screen.getByRole('alert')).toHaveTextContent("Couldn't load this section");

      rerender(<ErrorState error={{ kind: 'conflict', code: 'hospital_scope_required' }} />);
      expect(screen.getByRole('alert')).toHaveTextContent("Couldn't load this section");

      // An inherited property name is not a known code.
      rerender(<ErrorState error={forbidden('toString')} />);
      expect(screen.getByRole('alert')).toHaveTextContent("Couldn't load this section");
    });

    it("keeps the caller's own title and description where it gave them", () => {
      render(
        <ErrorState
          error={forbidden('hospital_scope_required')}
          title="Couldn't load the queue"
          description="Only this desk's hospital is shown here."
        />,
      );
      const alert = screen.getByRole('alert');
      expect(alert).toHaveTextContent("Couldn't load the queue");
      expect(alert).toHaveTextContent("Only this desk's hospital is shown here.");
      expect(alert).not.toHaveTextContent('belongs to a single hospital');
    });

    it('fills only the description when the caller gave just a title', () => {
      render(
        <ErrorState error={forbidden('clinical_standing_required')} title="Couldn't load records" />,
      );
      const alert = screen.getByRole('alert');
      expect(alert).toHaveTextContent("Couldn't load records");
      expect(alert).toHaveTextContent('does not currently have clinical access');
    });
  });

  it('gives a rate limit’s wait as the server did, and no figure when it gave none', () => {
    const limited = (retryAfterSeconds: number) => ({ kind: 'rate_limited', retryAfterSeconds });
    const { rerender } = render(<ErrorState error={limited(30)} />);
    expect(screen.getByRole('alert')).toHaveTextContent('Try again in 30 seconds');

    rerender(<ErrorState error={limited(0)} />);
    expect(screen.getByRole('alert')).toHaveTextContent('Try again shortly');
    expect(screen.getByRole('alert')).not.toHaveTextContent(/\d/);

    rerender(<ErrorState error={limited(30)} description="The queue is busy." />);
    expect(screen.getByRole('alert')).not.toHaveTextContent('30');
  });
});
