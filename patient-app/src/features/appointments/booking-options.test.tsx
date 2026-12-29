import fs from 'node:fs';
import path from 'node:path';

import { NavigationContainer } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import type { QueryClient } from '@tanstack/react-query';
import { fireEvent, screen, waitFor, within } from '@testing-library/react-native';
import { ScrollView, StyleSheet, Text as RNText, type ViewStyle } from 'react-native';

import { doctorService } from '@/features/doctors/service';
import { ar } from '@/i18n/messages/ar';
import { en } from '@/i18n/messages/en';
import type { RootStackParamList } from '@/navigation/routes';
import { renderWithProviders } from '@/test/render';
import { formatDate, startOfDayIn } from '@/utils/datetime';

import { BookingFlow } from './booking/BookingFlow';
import { bookingReasonsFor, bookingReasonText, type BookingReasonCode } from './booking-reasons';
import { resetAppointmentFixtures } from './fixtures/appointment-fixtures';
import { appointmentService } from './service';

/**
 * The booking flow's two choose-one lists: times, one per row, and visit
 * reasons that follow the doctor's specialty instead of a mandatory essay.
 */

const Stack = createNativeStackNavigator<RootStackParamList>();
let queryClient: QueryClient | null = null;

function renderBooking(locale: 'en' | 'ar' = 'en') {
  const rendered = renderWithProviders(
    <NavigationContainer>
      <Stack.Navigator screenOptions={{ headerShown: false }}>
        <Stack.Screen name="Booking" component={BookingFlow} />
        <Stack.Screen name="Tabs" component={() => <RNText>tabs</RNText>} />
      </Stack.Navigator>
    </NavigationContainer>,
    { locale },
  );
  queryClient = rendered.queryClient;
}

beforeEach(() => resetAppointmentFixtures());
afterEach(() => {
  jest.restoreAllMocks();
  queryClient?.clear();
});

const t = ((key: keyof typeof en) => en[key]) as Parameters<typeof bookingReasonText>[2];

async function toTime(doctorId: string) {
  fireEvent.press(await screen.findByTestId(`booking-doctor-${doctorId}`));
  fireEvent.press(await screen.findByTestId('booking-to-time'));
  return screen.findAllByTestId(/^booking-slot-/);
}

async function toReason(doctorId: string) {
  const [slot] = await toTime(doctorId);
  fireEvent.press(slot);
  fireEvent.press(screen.getByTestId('booking-to-reason'));
  await screen.findByTestId('booking-reasons');
}

const offered = () =>
  screen
    .getAllByTestId(/^booking-reason-option-/)
    .map((row) => String(row.props.testID).replace('booking-reason-option-', ''));

const horizontalScrollers = () =>
  screen.UNSAFE_queryAllByType(ScrollView).filter((node) => node.props.horizontal === true);

describe('choosing a day', () => {
  it.each(['en', 'ar'] as const)('is a grid of three identical columns (%s)', async (locale) => {
    renderBooking(locale);
    fireEvent.press(await screen.findByTestId('booking-doctor-DR-1001'));
    const days = await screen.findAllByTestId(/^booking-day-/);
    expect(days).toHaveLength(14);

    // Every day has the same box: an equal share of the row and one height.
    const boxes = days.map((day) => {
      const { height, flexBasis, flexGrow, flexShrink, minWidth, borderRadius, borderWidth } =
        StyleSheet.flatten(day.props.style);
      return { height, flexBasis, flexGrow, flexShrink, minWidth, borderRadius, borderWidth };
    });
    expect(new Set(boxes.map((box) => JSON.stringify(box))).size).toBe(1);
    expect(boxes[0]).toMatchObject({ flexBasis: 0, flexGrow: 1, minWidth: 0 });
    expect(boxes[0]?.height).toBeGreaterThanOrEqual(44);

    // Three to a row; the short last row is filled so its two keep their width.
    const cells = screen
      .getAllByTestId('booking-days-row')
      .map((row) => within(row).getAllByTestId(/^booking-day(-|s-empty)/).length);
    expect(cells).toEqual([3, 3, 3, 3, 3]);
    // The filler takes the same share: padding and border are part of it.
    const share = (style: ViewStyle) => {
      const { flexBasis, flexGrow, flexShrink, minWidth, borderWidth, paddingHorizontal } = style;
      return { flexBasis, flexGrow, flexShrink, minWidth, borderWidth, paddingHorizontal };
    };
    const filler = screen.getByTestId('booking-days-empty');
    expect(share(StyleSheet.flatten(filler.props.style) as ViewStyle)).toEqual(
      share(StyleSheet.flatten(days[0].props.style)),
    );
  });

  it('keeps one day selected, says the whole date, and moves on a tap', async () => {
    renderBooking();
    fireEvent.press(await screen.findByTestId('booking-doctor-DR-1001'));
    const selected = () =>
      screen
        .getAllByTestId(/^booking-day-/)
        .filter((day) => day.props.accessibilityState.selected === true)
        .map((day) => String(day.props.testID));
    await screen.findByTestId('booking-day-1');
    expect(selected()).toEqual(['booking-day-1']);
    fireEvent.press(screen.getByTestId('booking-day-14'));
    expect(selected()).toEqual(['booking-day-14']);
    const { accessibilityLabel } = screen.getByTestId('booking-day-14').props;
    expect(accessibilityLabel).toBe(formatDate(startOfDayIn(14, null).toISOString(), 'en'));
  });
});

describe('choosing a time', () => {
  it('lists exactly the times the server returned, in order, one full-width row each', async () => {
    const listSlots = jest.spyOn(appointmentService, 'listSlots');
    renderBooking();
    const rows = await toTime('DR-1001');

    const answer = await listSlots.mock.results[listSlots.mock.results.length - 1]?.value;
    expect(rows.map((row) => row.props.testID)).toEqual(
      (answer as readonly { id: string }[]).map((slot) => `booking-slot-${slot.id}`),
    );

    const list = screen.getByTestId(/^booking-slots-/);
    const style = StyleSheet.flatten(list.props.style);
    expect(style.flexDirection ?? 'column').toBe('column');
    expect(style.flexWrap).toBeUndefined();
    for (const row of rows) {
      const rowStyle = StyleSheet.flatten(row.props.style);
      expect(rowStyle.minHeight).toBeGreaterThanOrEqual(44);
      // No fixed width: a row can never be wider than a narrow screen.
      expect(rowStyle.width).toBeUndefined();
    }
  });

  it('never scrolls sideways, on the day step or the time step', async () => {
    renderBooking();
    fireEvent.press(await screen.findByTestId('booking-doctor-DR-1001'));
    expect(await screen.findAllByTestId(/^booking-day-/)).toHaveLength(14);
    expect(horizontalScrollers()).toHaveLength(0);
    fireEvent.press(screen.getByTestId('booking-to-time'));
    await screen.findAllByTestId(/^booking-slot-/);
    expect(horizontalScrollers()).toHaveLength(0);
  });

  it('marks one time as selected and moves the mark on another tap', async () => {
    renderBooking();
    const rows = await toTime('DR-1001');
    const selected = () =>
      screen
        .getAllByTestId(/^booking-slot-/)
        .map((row) => row.props.accessibilityState.selected as boolean);
    expect(rows[0].props.accessibilityRole).toBe('radio');
    expect(selected()).not.toContain(true);

    fireEvent.press(rows[0]);
    expect(selected().filter(Boolean)).toHaveLength(1);
    fireEvent.press(screen.getAllByTestId(/^booking-slot-/)[1]);
    expect(selected()[1]).toBe(true);
    expect(selected().filter(Boolean)).toHaveLength(1);
  });
});

describe('the reasons on offer', () => {
  it.each([
    ['Cardiology', 'chestDiscomfort'],
    ['Dermatology', 'skinRash'],
    ['General Practice', 'fever'],
    ['General Medicine', 'fever'],
    ['Internal Medicine', 'fever'],
    ['Orthopaedics', 'jointPain'],
    ['orthopedics ', 'jointPain'],
    ['Paediatrics', 'childCheckUp'],
    ['Pediatrics', 'childCheckUp'],
    ['Ophthalmology', 'eyeExam'],
    ['Dentistry', 'toothache'],
    ['Endocrinology', 'bloodSugar'],
    ['Neurology', 'numbness'],
    ['Oncology', 'treatmentFollowUp'],
    ['Radiology', 'imaging'],
  ] as const)('%s offers %s, and always ends with Other', (specialty, reason) => {
    const reasons = bookingReasonsFor(specialty);
    expect(reasons).toContain(reason);
    expect(reasons[reasons.length - 1]).toBe('other');
    expect(new Set(reasons).size).toBe(reasons.length);
  });

  it.each([undefined, '', 'Paediatric Cardiology', 'Sports Medicine'])(
    'an unrecognised specialty (%s) gets the general list, never a guess',
    (specialty) => {
      expect(bookingReasonsFor(specialty)).toEqual([
        'newConcern',
        'checkUp',
        'results',
        'followUp',
        'other',
      ]);
    },
  );

  it('sends text the server accepts for every option, in both languages', () => {
    for (const catalogue of [en, ar]) {
      const labels = Object.entries(catalogue).filter(([key]) =>
        key.startsWith('booking.reason.option.'),
      );
      expect(labels.length).toBeGreaterThan(0);
      for (const [, label] of labels) {
        expect(label.trim().length).toBeGreaterThanOrEqual(3);
        expect(label.length).toBeLessThanOrEqual(300);
      }
    }
  });

  it('is worded in the review document exactly as in the app', () => {
    // What a reviewer signs has to be what patients read.
    const doc = fs
      .readFileSync(
        path.resolve(__dirname, '..', '..', '..', 'docs', 'BOOKING_REASONS_REVIEW.md'),
        'utf8',
      )
      .replace(/ +/g, ' ');
    const prefix = 'booking.reason.option.';
    for (const key of Object.keys(en).filter((k) => k.startsWith(prefix)) as (keyof typeof en)[]) {
      expect(doc).toContain(`| \`${key.slice(prefix.length)}\` | ${en[key]} | ${ar[key]} |`);
    }
  });

  it.each<[BookingReasonCode | null, string, string]>([
    [null, 'typed', ''],
    ['fever', 'typed earlier under Other', 'Fever'],
    ['other', '   ', 'Other reason'],
    ['other', ' Ear ache ', 'Ear ache'],
    ['other', 'ab', 'Other reason: ab'],
  ])('%s with "%s" is sent as "%s"', (code, text, sent) => {
    expect(bookingReasonText(code, text, t)).toBe(sent);
  });
});

describe('choosing a reason', () => {
  it("follows the chosen doctor's specialty", async () => {
    renderBooking();
    await toReason('DR-1001'); // Cardiology
    expect(offered()).toEqual([...bookingReasonsFor('Cardiology')]);
    expect(offered()).not.toContain('skinRash');
  });

  it('books with a predefined reason and nothing typed', async () => {
    const book = jest.spyOn(appointmentService, 'book');
    renderBooking();
    await toReason('DR-1001');
    expect(screen.getByTestId('booking-to-confirm').props.accessibilityState.disabled).toBe(true);
    expect(screen.queryByTestId('booking-reason')).toBeNull();

    fireEvent.press(screen.getByTestId('booking-reason-option-palpitations'));
    expect(screen.queryByTestId('booking-reason')).toBeNull();
    fireEvent.press(screen.getByTestId('booking-to-confirm'));

    expect(await screen.findByText('Fast or irregular heartbeat')).toBeTruthy();
    fireEvent.press(screen.getByTestId('booking-submit'));
    await waitFor(() => expect(book).toHaveBeenCalledTimes(1));
    expect(book.mock.calls[0]?.[0]).toMatchObject({
      doctorId: 'DR-1001',
      reason: 'Fast or irregular heartbeat',
    });
    expect(book.mock.calls[0]?.[0]).not.toHaveProperty('notes');
  });

  it('opens an optional text field for Other only', async () => {
    renderBooking();
    await toReason('DR-1001');
    fireEvent.press(screen.getByTestId('booking-reason-option-other'));
    expect(screen.getByTestId('booking-reason')).toBeTruthy();
    expect(screen.getByTestId('booking-to-confirm').props.accessibilityState.disabled).toBe(false);
    fireEvent.press(screen.getByTestId('booking-to-confirm'));
    expect(
      await within(screen.getByTestId('booking-flow')).findByText('Other reason'),
    ).toBeTruthy();
  });

  it("drops a reason the next doctor's specialty does not offer", async () => {
    renderBooking();
    await toReason('DR-1001');
    fireEvent.press(screen.getByTestId('booking-reason-option-palpitations'));
    for (let back = 0; back < 3; back += 1) fireEvent.press(screen.getByTestId('booking-back'));

    const other = (await doctorService.search({ page: 1 })).items.find(
      (doctor) => doctor.specialty === 'Dermatology',
    );
    await toReason(other?.id ?? '');
    expect(offered()).toEqual([...bookingReasonsFor('Dermatology')]);
    expect(screen.getByTestId('booking-to-confirm').props.accessibilityState.disabled).toBe(true);
  });
});
