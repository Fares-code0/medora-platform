import type { ReactNode } from 'react';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { EntryKeyFor } from '@/api/entry-keys';

import { useAddAlertMutation } from './usePatientProfileQuery';

const addAlert = vi.hoisted(() => vi.fn());
vi.mock('../service', () => ({ patientProfileService: { addAlert } }));

const ALERT = { severity: 'warning', message: 'Falls risk' } as const;
const STORED = { id: 'alr-1', ...ALERT };

/** The key each request went out under, in order. */
const sent: string[] = [];
let lost = true;

beforeEach(() => {
  sent.length = 0;
  lost = true;
  addAlert.mockReset();
  addAlert.mockImplementation((_patientId: string, input: unknown, keyFor: EntryKeyFor) => {
    sent.push(keyFor(input));
    return lost ? Promise.reject(new Error('no answer')) : Promise.resolve(STORED);
  });
});

function openDialog(patientId = 'PT-1001') {
  const client = new QueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return renderHook(({ id }) => useAddAlertMutation(id), {
    wrapper,
    initialProps: { id: patientId },
  });
}

describe('the key of a chart entry lasts as long as its dialog', () => {
  it('is repeated for the same entry after a lost answer', async () => {
    const { result } = openDialog();
    act(() => result.current.mutate(ALERT));
    await waitFor(() => expect(result.current.isError).toBe(true));
    lost = false;
    act(() => result.current.mutate(ALERT));
    await waitFor(() => expect(result.current.isSuccess).toBe(true));

    expect(sent).toHaveLength(2);
    expect(sent[1]).toBe(sent[0]);
  });

  it('is a new one once the dialog has closed, or the entry is another patient’s', async () => {
    const { result, rerender } = openDialog();
    act(() => result.current.mutate(ALERT));
    await waitFor(() => expect(result.current.isError).toBe(true));
    // Closing resets the mutation. The alert may have been stored, and resolved
    // since: raising it again has to store it, not replay the first.
    act(() => result.current.reset());
    act(() => result.current.mutate(ALERT));
    await waitFor(() => expect(sent).toHaveLength(2));
    rerender({ id: 'PT-1002' });
    act(() => result.current.mutate(ALERT));
    await waitFor(() => expect(sent).toHaveLength(3));

    expect(new Set(sent).size).toBe(3);
  });
});
