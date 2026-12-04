import { AppointmentCard } from '@/features/appointments/components/AppointmentCard';
import type { Appointment } from '@/features/appointments/model/types';
import { DoctorCard } from '@/features/doctors/components/DoctorCard';
import type { PatientSafeDoctor } from '@/features/doctors/model/types';
import { renderWithProviders } from '@/test/render';

/**
 * Doctor names inside a translated accessibility label are bidi-isolated
 * (issue #47), the same way hospital names already are.
 *
 * A Latin doctor name inside an Arabic sentence — or an Arabic name
 * inside an English one — is a mixed-direction run. Without a first-strong
 * isolate the punctuation the catalogue puts after it ("، " / ", ") can be
 * pulled into the name's direction. `isolate` (FSI … PDI) is the helper
 * the hospital name on the same cards already uses.
 */

const FSI = '⁨';
const PDI = '⁩';

function doctor(overrides: Partial<PatientSafeDoctor> = {}): PatientSafeDoctor {
  return {
    id: 'DR-1',
    fullName: 'Layla Haddad',
    title: 'Dr',
    specialty: 'Cardiology',
    departmentName: 'Cardiology',
    photoUrl: null,
    yearsOfExperience: 9,
    languages: ['English'],
    biography: null,
    education: [],
    ratingAvg: null,
    hospital: null,
    officeLocation: null,
    ...overrides,
  };
}

function appointment(overrides: Partial<Appointment> = {}): Appointment {
  return {
    id: 'APT-1',
    startsAt: '2031-06-01T09:00:00.000Z',
    durationMin: 30,
    status: 'confirmed',
    priority: 'normal',
    doctor: {
      id: 'DR-1',
      fullName: 'Layla Haddad',
      title: 'Dr',
      specialty: 'Cardiology',
      photoUrl: null,
    },
    departmentName: 'Cardiology',
    visitType: 'Follow-up',
    reason: 'Review',
    notes: null,
    cancelledReason: null,
    clinicTimezone: 'Asia/Riyadh',
    hospital: null,
    availableActions: [],
    ...overrides,
  };
}

describe('doctor names in accessibility labels are isolated', () => {
  it('isolates the doctor name on a doctor card, in Arabic', () => {
    const view = renderWithProviders(
      <DoctorCard doctor={doctor()} onPress={jest.fn()} testID="card" />,
      { locale: 'ar' },
    );
    expect(view.getByTestId('card').props.accessibilityLabel).toBe(
      `${FSI}Dr Layla Haddad${PDI}، Cardiology`,
    );
  });

  it('isolates both the doctor and the hospital on a rated doctor card', () => {
    const view = renderWithProviders(
      <DoctorCard
        doctor={doctor({ ratingAvg: 4.5, hospital: { id: 'HOS-1', name: 'North Hospital' } })}
        onPress={jest.fn()}
        testID="card"
      />,
    );
    const label: string = view.getByTestId('card').props.accessibilityLabel;
    expect(label.startsWith(`${FSI}Dr Layla Haddad${PDI}, Cardiology, rated`)).toBe(true);
    expect(label.endsWith(`at ${FSI}North Hospital${PDI}`)).toBe(true);
  });

  it('isolates the doctor name on an appointment card, with and without a hospital', () => {
    const plain = renderWithProviders(
      <AppointmentCard appointment={appointment()} onPress={jest.fn()} testID="card" />,
      { locale: 'ar' },
    );
    expect(plain.getByTestId('card').props.accessibilityLabel).toContain(
      `${FSI}Dr Layla Haddad${PDI}، Cardiology`,
    );
    plain.unmount();

    const withHospital = renderWithProviders(
      <AppointmentCard
        appointment={appointment({
          hospital: { id: 'HOS-1', name: 'مستشفى الشمال', timezone: 'Asia/Riyadh' },
        })}
        onPress={jest.fn()}
        testID="card"
      />,
      { locale: 'ar' },
    );
    const label: string = withHospital.getByTestId('card').props.accessibilityLabel;
    expect(label).toContain(`${FSI}Dr Layla Haddad${PDI}`);
    expect(label).toContain(`${FSI}مستشفى الشمال${PDI}`);
  });
});
