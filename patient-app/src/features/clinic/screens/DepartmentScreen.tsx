import type { NativeStackScreenProps } from '@react-navigation/native-stack';

import { headingA11y } from '@/accessibility/a11y';
import { isolate } from '@/accessibility/bidi';
import { Section, Text } from '@/components';
import { DoctorResults } from '@/features/doctors/components/DoctorResults';
import { useDoctorSearch } from '@/features/doctors/hooks';
import { useT } from '@/i18n';
import type { DiscoverStackParamList } from '@/navigation/routes';

type Props = NativeStackScreenProps<DiscoverStackParamList, 'Department'>;

/**
 * The doctors in one department — checklist H-05.
 *
 * ── Which department id (#300) ──────────────────────────────────────
 *
 * The list of doctors is `GET /patient/doctors`, paged by the server,
 * through the same `useDoctorSearch` Discover uses. A hospital's page
 * lists that hospital's OWN departments (`GET /patient/hospitals/{id}`),
 * so the search is `?hospitalDepartmentId=&hospitalId=` (#199) — never
 * `?departmentId=`, which is a catalogue id and would match nobody.
 *
 * ── Why the name travels in the route params ─────────────────────────
 *
 * The header says which department this is, and there is no
 * `GET /patient/departments/{id}` to ask. The name is passed by the
 * screen that already had it, which is honest — a patient can only
 * arrive here from a list that named the department — and it costs no
 * request. The id alone would leave the header either blank or
 * guessing.
 *
 * There is deliberately no deep link to this route (`linking.ts`). A
 * `medora://departments/DP-3` would arrive with an id and no name, and
 * a screen that has to be reachable cold is a screen that needs the
 * endpoint this one does not have.
 */
export function DepartmentScreen({ route, navigation }: Props) {
  const t = useT();
  const params = route.params;
  const { departmentName } = params;
  // Route params are untrusted input: a hospital filter is applied only
  // when it is a non-empty string, and then it is the server-given id
  // passed straight through as a discovery filter (as Discover does). Keep
  // `nonEmpty` even though the type requires `hospitalId`: there is no deep
  // link today, but params are not proof of anything. A department id that
  // is not a uuid answers 422 and shows the error state; only the screens
  // above push this route, with ids the server sent.
  const hospitalId = nonEmpty(params.hospitalId);
  const hospitalName = hospitalId === undefined ? undefined : nonEmpty(params.hospitalName);
  const doctors = useDoctorSearch({
    hospitalDepartmentId: params.hospitalDepartmentId,
    ...(hospitalId === undefined ? {} : { hospitalId }),
  });
  const heading =
    hospitalName === undefined
      ? departmentName
      : t('department.heading.atHospital', {
          department: isolate(departmentName),
          hospital: isolate(hospitalName),
        });

  return (
    <DoctorResults
      query={doctors}
      screenTestID="department-screen"
      testIDPrefix="department"
      onOpen={(doctorId) => navigation.navigate('DoctorProfile', { doctorId })}
      // Not "try a different search": nothing was searched for. A
      // department with nobody in it is an answer, and the body says
      // where to look instead rather than implying a mistake.
      emptyTitleKey="department.empty.title"
      emptyBodyKey="department.empty.body"
      header={
        <>
          <Text variant="h1" {...headingA11y(heading)}>
            {departmentName}
          </Text>
          {hospitalName === undefined ? null : (
            <Text
              variant="bodyStrong"
              color="textSecondary"
              testID="department-hospital"
              // Spoken once, as part of the heading above.
              accessibilityElementsHidden
              importantForAccessibility="no"
            >
              {isolate(hospitalName)}
            </Text>
          )}

          <Section
            title={t('department.doctors')}
            subtitle={
              doctors.data === undefined
                ? undefined
                : t('discover.doctors.count', { count: doctors.data.totalItems })
            }
          >
            {null}
          </Section>
        </>
      }
    />
  );
}

function nonEmpty(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value : undefined;
}
