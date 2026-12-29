import { randomUUID } from 'node:crypto';

/**
 * The backend as the journeys' second witness, and as the demo doctor who
 * publishes the times a patient books. It calls the API directly, never
 * through the app's own client, so a fault in that client cannot hide itself.
 */

const BASE_URL = process.env.EXPO_PUBLIC_API_BASE_URL ?? '';

/** Accounts from `npm --prefix backend run db:seed` with APP_ENV=development. */
const PASSWORD = process.env.E2E_PASSWORD ?? 'Medora123!';
export const PATIENT = { email: 'patient@medora.health', password: PASSWORD };
export const DOCTOR = { email: 'doctor@medora.health', password: PASSWORD };

const DAY_MS = 86_400_000;
const SLOT_MINUTES = 30;

export interface Slot {
  readonly id: string;
  readonly startsAt: string;
}

export interface ServerAppointment {
  readonly id: string;
  readonly status: string;
  readonly startsAt: string;
  readonly doctor: { readonly id: string };
  readonly cancelledReason: string | null;
}

export interface RescheduleRequest {
  readonly status: string;
  readonly note: string | null;
  readonly requestedSlot: { readonly startsAt: string };
}

interface Answer {
  readonly status: number;
  readonly body: { data?: unknown; code?: string; detail?: string };
}

async function send(
  method: string,
  path: string,
  token: string | null,
  body?: unknown,
): Promise<Answer> {
  const response = await fetch(`${BASE_URL}${path}`, {
    method,
    headers: {
      Accept: 'application/json',
      'X-Client-Type': 'mobile',
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...(method === 'POST' ? { 'Idempotency-Key': randomUUID() } : {}),
      ...(token === null ? {} : { Authorization: `Bearer ${token}` }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: response.status, body: (await response.json()) as Answer['body'] };
}

async function call<T>(method: string, path: string, token: string | null, body?: unknown) {
  const answer = await send(method, path, token, body);
  if (answer.status >= 300) {
    throw new Error(
      `${method} ${path}: ${answer.status} ${answer.body.code ?? ''} ${answer.body.detail ?? ''}`,
    );
  }
  return answer.body.data as T;
}

/** The suite writes: it books, cancels and publishes. Only ever to this machine. */
export function assertLocalBackend(): void {
  const { hostname } = new URL(BASE_URL);
  if (!['localhost', '127.0.0.1', '[::1]'].includes(hostname)) {
    throw new Error(`The end-to-end journeys only run against a local backend, not ${hostname}.`);
  }
}

export async function signInToApi(account: { email: string; password: string }): Promise<string> {
  const { accessToken } = await call<{ accessToken: string }>('POST', '/auth/login', null, {
    ...account,
    rememberMe: false,
  });
  return accessToken;
}

interface Availability {
  readonly week: readonly { weekday: string; open: boolean }[];
  readonly defaultDurationMin: number;
  readonly bufferMin: number;
}

/** A freshly seeded doctor has no working hours, and publishing needs them. */
export async function ensureWorkingHours(doctorToken: string): Promise<void> {
  const current = await call<Availability>('GET', '/me/availability', doctorToken);
  if (current.week.some((day) => day.open)) return;
  await call('PUT', '/me/availability', doctorToken, {
    week: current.week.map(({ weekday }) => ({
      weekday,
      open: true,
      windows: [{ start: '08:00', end: '18:00' }],
      breaks: [],
    })),
    defaultDurationMin: current.defaultDurationMin,
    bufferMin: current.bufferMin,
  });
}

/**
 * Publishes `count` free times between 2 and 12 days ahead, inside the
 * fortnight the app offers. A time an earlier run used is passed over.
 */
export async function publishSlots(doctorToken: string, count: number): Promise<readonly Slot[]> {
  const published: Slot[] = [];
  for (let days = 2; days <= 12; days += 1) {
    for (let hour = 9; hour < 17; hour += 1) {
      if (published.length === count) return published;
      const date = new Date(Date.now() + days * DAY_MS).toISOString().slice(0, 10);
      const startsAt = `${date}T${String(hour).padStart(2, '0')}:00:00.000Z`;
      const answer = await send('POST', '/me/published-slots', doctorToken, {
        startsAt,
        durationMin: SLOT_MINUTES,
      });
      if (answer.status === 201) published.push(...(answer.body.data as Slot[]));
      else if (answer.body.code !== 'slot_conflict') {
        throw new Error(`Publishing ${startsAt}: ${answer.status} ${answer.body.detail ?? ''}`);
      }
    }
  }
  throw new Error('The demo doctor has no free time left in the next 12 days.');
}

/** Takes back a time nobody booked. A booked one answers 409 and is left alone. */
export async function withdrawSlot(doctorToken: string, slotId: string): Promise<void> {
  await send('DELETE', `/me/published-slots/${slotId}`, doctorToken);
}

export function bookThroughApi(patientToken: string, slotId: string): Promise<ServerAppointment> {
  return call('POST', '/me/appointments', patientToken, { slotId, reason: 'E2E fixture visit' });
}

export async function confirmAsDoctor(doctorToken: string, id: string): Promise<void> {
  await call('POST', `/appointments/${id}/approve`, doctorToken, {});
}

export function readAppointment(patientToken: string, id: string): Promise<ServerAppointment> {
  return call('GET', `/me/appointments/${id}`, patientToken);
}

export function readRescheduleRequests(
  patientToken: string,
  id: string,
): Promise<readonly RescheduleRequest[]> {
  return call('GET', `/me/appointments/${id}/reschedule-requests`, patientToken);
}

export function listAppointments(patientToken: string): Promise<{ items: ServerAppointment[] }> {
  return call('GET', '/me/appointments?upcoming=true&pageSize=50', patientToken);
}

/** Clean-up only: an appointment the journey already cancelled answers 409. */
export async function cancelThroughApi(patientToken: string, id: string): Promise<void> {
  await send('POST', `/me/appointments/${id}/cancel`, patientToken, { reasonCode: 'other' });
}
