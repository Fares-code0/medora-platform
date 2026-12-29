import AsyncStorage from '@react-native-async-storage/async-storage';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';

import { App } from '@/bootstrap/App';
import { tokenStorage } from '@/features/auth/storage';

import {
  assertLocalBackend,
  bookThroughApi,
  cancelThroughApi,
  confirmAsDoctor,
  DOCTOR,
  ensureWorkingHours,
  listAppointments,
  PATIENT,
  publishSlots,
  readAppointment,
  readRescheduleRequests,
  signInToApi,
  withdrawSlot,
  type Slot,
} from './backend';

/**
 * The core patient journeys (checklist U-08, PAT-03): the whole app, from
 * `App` down, driven through its screens against a running backend.
 *
 * Each journey reads the result back from the API as well as from the
 * screen. A screen that says "sent" over a request that never arrived is
 * exactly the failure a component test cannot see.
 */

const DOCTOR_NAME = 'Dr. Amelia Chen';
const WAIT = { timeout: 15_000 };

let doctorToken: string;
let patientToken: string;
let slots: readonly Slot[] = [];
const appointmentIds: string[] = [];

async function press(testID: string) {
  const target = await screen.findByTestId(testID, {}, WAIT);
  await waitFor(() => expect(target).toBeEnabled(), WAIT);
  await act(async () => {
    fireEvent.press(target);
  });
}

async function type(testID: string, value: string) {
  const field = await screen.findByTestId(testID, {}, WAIT);
  await act(async () => {
    fireEvent.changeText(field, value);
  });
}

/** The tab bar renders last, so its label is the last match on the screen. */
async function openTab(label: string, screenTestID: string) {
  const matches = await screen.findAllByText(label, {}, WAIT);
  await act(async () => {
    fireEvent.press(matches[matches.length - 1]);
  });
  await screen.findByTestId(screenTestID, {}, WAIT);
}

/** The phone reports its safe area once the first view is up; nothing draws before that. */
async function launch() {
  render(<App />);
  await act(async () => {
    fireEvent(screen.root, 'insetsChange', {
      nativeEvent: {
        frame: { x: 0, y: 0, width: 390, height: 844 },
        insets: { top: 47, left: 0, right: 0, bottom: 34 },
      },
    });
  });
}

async function launchToSignIn() {
  await launch();
  // Onboarding is shown once per install, and this file is one install.
  await screen.findByTestId(/^(onboarding|welcome)-screen$/, {}, WAIT);
  if (screen.queryByTestId('onboarding-screen')) await press('onboarding-skip');
  await press('welcome-sign-in');
}

async function signIn() {
  await launchToSignIn();
  await type('login-email', PATIENT.email);
  await type('login-password', PATIENT.password);
  await press('login-submit');
  await screen.findByTestId('home-screen', {}, WAIT);
}

async function openAppointment(id: string) {
  await openTab('Appointments', 'appointments-screen');
  await press(`appointment-card-${id}`);
  await screen.findByTestId('appointment-detail-status', {}, WAIT);
}

async function bookFixture(slot: Slot) {
  const appointment = await bookThroughApi(patientToken, slot.id);
  appointmentIds.push(appointment.id);
  return appointment;
}

beforeAll(async () => {
  assertLocalBackend();
  doctorToken = await signInToApi(DOCTOR);
  patientToken = await signInToApi(PATIENT);
  await ensureWorkingHours(doctorToken);
});

beforeEach(async () => {
  // A newly installed app: nothing in the keychain, nothing in storage.
  await AsyncStorage.clear();
  await tokenStorage.clear();
  slots = await publishSlots(doctorToken, 2);
});

afterEach(async () => {
  for (const id of appointmentIds.splice(0)) await cancelThroughApi(patientToken, id);
  for (const slot of slots) await withdrawSlot(doctorToken, slot.id);
});

describe('signing in', () => {
  it('refuses a wrong password in words, then lets the patient in', async () => {
    await launchToSignIn();
    await type('login-email', PATIENT.email);
    await type('login-password', 'Not-the-password-1!');
    await press('login-submit');
    await screen.findByTestId('login-error', {}, WAIT);

    await type('login-password', PATIENT.password);
    await press('login-submit');
    await screen.findByTestId('home-screen', {}, WAIT);
  });

  it('keeps the patient signed in after a restart, and signed out after signing out', async () => {
    await signIn();
    screen.unmount();

    await launch();
    await screen.findByTestId('home-screen', {}, WAIT);

    await openTab('Profile', 'profile-screen');
    await press('profile-logout');
    await press('profile-logout-confirm-confirm');
    await screen.findByTestId('welcome-screen', {}, WAIT);
    screen.unmount();

    await launch();
    await screen.findByTestId('welcome-screen', {}, WAIT);
  });
});

describe('an appointment', () => {
  it('is booked through the five steps and reaches the hospital', async () => {
    const [slot] = slots;
    await signIn();
    await openTab('Appointments', 'appointments-screen');
    await press('appointments-book');

    const flow = await screen.findByTestId('booking-flow', {}, WAIT);
    const doctor = await within(flow).findByText(DOCTOR_NAME, {}, WAIT);
    await act(async () => {
      fireEvent.press(doctor);
    });
    const days = Math.round(
      (Date.parse(slot!.startsAt.slice(0, 10)) -
        Date.parse(new Date().toISOString().slice(0, 10))) /
        86_400_000,
    );
    await press(`booking-day-${days}`);
    await press('booking-to-time');
    await press(`booking-slot-${slot!.id}`);
    await press('booking-to-reason');
    await press('booking-reason-option-followUp');
    await press('booking-to-confirm');
    await press('booking-submit');
    await screen.findByTestId('home-screen', {}, WAIT);

    const { items } = await listAppointments(patientToken);
    // An earlier run may have left a cancelled visit at the same time.
    const booked = items.find(
      (item) => item.startsAt === slot!.startsAt && item.status === 'pending',
    );
    expect(booked).toBeDefined();
    appointmentIds.push(booked!.id);

    await openAppointment(booked!.id);
    expect(screen.getByTestId('appointment-detail-status')).toHaveTextContent(/Awaiting hospital/);
  });

  it('is asked to be moved, and stays at its time until the hospital answers', async () => {
    const [slot, other] = slots;
    const { id } = await bookFixture(slot!);
    // The hospital has to confirm a visit before the patient can ask to move it.
    await confirmAsDoctor(doctorToken, id);
    await signIn();
    await openAppointment(id);

    await press('appointment-reschedule');
    await press(`reschedule-slot-${other!.id}`);
    await type('reschedule-note', 'I work that morning');
    await press('reschedule-submit');
    await screen.findByTestId('reschedule-pending', {}, WAIT);

    const requests = await readRescheduleRequests(patientToken, id);
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      status: 'pending',
      note: 'I work that morning',
      requestedSlot: { startsAt: other!.startsAt },
    });
    expect((await readAppointment(patientToken, id)).startsAt).toBe(slot!.startsAt);
  });

  it('is cancelled only after a reason is chosen', async () => {
    const { id } = await bookFixture(slots[0]!);
    await signIn();
    await openAppointment(id);

    await press('appointment-cancel');
    expect(await screen.findByTestId('appointment-cancel-confirm', {}, WAIT)).toBeDisabled();
    await press('cancel-reason-transport');
    await press('appointment-cancel-confirm');
    await waitFor(
      () => expect(screen.getByTestId('appointment-detail-status')).toHaveTextContent(/Cancelled/),
      WAIT,
    );

    const cancelled = await readAppointment(patientToken, id);
    expect(cancelled.status).toBe('cancelled');
    expect(cancelled.cancelledReason).toMatch(/^patient:transport/);
  });
});
