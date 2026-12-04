import { useQuery, type QueryClient } from '@tanstack/react-query';
import { act, screen, waitFor } from '@testing-library/react-native';
import { Text } from 'react-native';

import { PHI_QUERY_DOMAINS } from '@/api/query-keys';
import { renderWithProviders } from '@/test/render';

import { PatientLinkProbe } from './components/PatientLinkProbe';
import type { PatientLinkState } from './model/types';
import { patientLinkService } from './service';

/**
 * A desk unlink or relink while the patient stays signed in.
 *
 * The sign-out sweep (`clearPhiCache`) never runs for it — the session
 * goes on — so the previous record's appointments, test status,
 * insurance and AI conversations stayed cached and on screen. The probe
 * now clears the same PHI domains, except the link state itself, when
 * `patient.id` changes (null when unlinked).
 */

const LINKED_A: PatientLinkState = { linked: true, patient: { id: 'PAT-A', fullName: 'Sara' } };
const LINKED_B: PatientLinkState = { linked: true, patient: { id: 'PAT-B', fullName: 'Omar' } };
const UNLINKED: PatientLinkState = { linked: false, patient: null };

const PHI_SEEDS = [
  ['appointments', 'list', { scope: 'upcoming' }],
  ['health-records', 'list'],
  ['lab-results', 'list'],
  ['profile', 'insurance'],
  ['ai-conversations', 'list', { mode: 'personal' }],
] as const;

function seed(client: QueryClient) {
  // The harness's `gcTime: 0` would collect an unobserved seed on its own
  // and make "cleared" pass for the wrong reason.
  for (const domain of ['doctors', ...PHI_SEEDS.map(([d]) => d)]) {
    client.setQueryDefaults([domain], { gcTime: Infinity });
  }
  for (const key of PHI_SEEDS) client.setQueryData(key, 'old record');
  client.setQueryData(['doctors', 'list'], 'directory');
}

function phiLeft(client: QueryClient): unknown[] {
  return PHI_SEEDS.map((key) => client.getQueryData(key)).filter((v) => v !== undefined);
}

/** A screen showing the appointments list while the link changes. */
function OpenList({ fresh }: { fresh: () => Promise<string> }) {
  const { data } = useQuery({ queryKey: ['appointments', 'list', 'open'], queryFn: fresh });
  return <Text testID="open-list">{data ?? 'loading'}</Text>;
}

async function mountProbe(first: PatientLinkState, fresh = jest.fn(async () => 'fresh')) {
  jest.spyOn(patientLinkService, 'getState').mockResolvedValue(first);
  const view = renderWithProviders(
    <>
      <PatientLinkProbe />
      <OpenList fresh={fresh} />
    </>,
  );
  await waitFor(() => expect(view.queryClient.getQueryData(['patient-link'])).toEqual(first));
  return view;
}

afterEach(() => jest.restoreAllMocks());

it('keeps patient-link out of what it clears, and clears every other PHI domain', () => {
  expect(PHI_QUERY_DOMAINS).toContain('patient-link');
  for (const [domain] of PHI_SEEDS) expect(PHI_QUERY_DOMAINS).toContain(domain);
});

it('clears nothing on the first answer of a session', async () => {
  const view = await mountProbe(LINKED_A);
  act(() => seed(view.queryClient));
  // A first answer arriving after the cache was filled is still a first answer.
  expect(phiLeft(view.queryClient)).toHaveLength(PHI_SEEDS.length);
});

it('clears nothing when a re-read reports the same record', async () => {
  const view = await mountProbe(LINKED_A);
  act(() => seed(view.queryClient));
  act(() => {
    view.queryClient.setQueryData(['patient-link'], { ...LINKED_A });
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
  expect(phiLeft(view.queryClient)).toHaveLength(PHI_SEEDS.length);
  expect(view.queryClient.getQueryData(['doctors', 'list'])).toBe('directory');
});

it('clears the PHI when the desk unlinks the account', async () => {
  const view = await mountProbe(LINKED_A);
  act(() => seed(view.queryClient));
  act(() => {
    view.queryClient.setQueryData(['patient-link'], UNLINKED);
  });
  await waitFor(() => expect(phiLeft(view.queryClient)).toEqual([]));
  // The link state that reported the change stays; reference data stays.
  expect(view.queryClient.getQueryData(['patient-link'])).toEqual(UNLINKED);
  expect(view.queryClient.getQueryData(['doctors', 'list'])).toBe('directory');
});

it('clears the PHI on a relink to a different record, and an open screen re-reads', async () => {
  const fresh = jest.fn<Promise<string>, []>().mockResolvedValueOnce('record A');
  const view = await mountProbe(LINKED_A, fresh);
  expect(await screen.findByText('record A')).toBeTruthy();
  act(() => seed(view.queryClient));

  fresh.mockResolvedValueOnce('record B');
  act(() => {
    view.queryClient.setQueryData(['patient-link'], LINKED_B);
  });

  await waitFor(() => expect(phiLeft(view.queryClient)).toEqual([]));
  // The mounted list was reset and asked again — not left showing A.
  expect(await screen.findByText('record B')).toBeTruthy();
  expect(screen.queryByText('record A')).toBeNull();
});

it('clears again on unlink → link', async () => {
  const view = await mountProbe(UNLINKED);
  act(() => seed(view.queryClient));
  act(() => {
    view.queryClient.setQueryData(['patient-link'], LINKED_B);
  });
  await waitFor(() => expect(phiLeft(view.queryClient)).toEqual([]));
});
