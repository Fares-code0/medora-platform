import { useEffect, useRef, useState, type ReactNode } from 'react';

import { UserPlus } from 'lucide-react';

import { useCan, useToast } from '@/app/providers';
import { Alert, Skeleton } from '@/components/feedback';
import { Badge, Button, Card, useTopDialog } from '@/components/ui';
import { formatDateTime, isolate, useT } from '@/i18n';

import { useTreatingDoctorMutations, useTreatingDoctors } from '../api/treating-doctor-queries';
import { isRetryable } from '../model/errors';
import type { TreatingDoctor } from '../model/treating-doctors';

import { AssignDoctorDialog } from './AssignDoctorDialog';
import { EndAccessDialog } from './EndAccessDialog';
import { RefusalAlert, WriteFailure } from './RefusalAlert';

/**
 * The doctors who treat one patient at this hospital, and the Hospital Admin's
 * two decisions about them: assign another one, and end that (ADR-065,
 * D-065-05). What it shows is what the server answered last; nothing is
 * assumed to have changed until it says so. Both dialogs name the doctor or the
 * patient (`subject`, as the caller shows them): the decision is about a person.
 */
export function TreatingDoctorsPanel({
  patientId,
  subject,
}: {
  patientId: string;
  subject?: ReactNode;
}) {
  const t = useT();
  const { toast } = useToast();
  // The doctors to choose from are the hospital's staffing roster.
  const canChoose = useCan()('doctors.manage');
  const doctors = useTreatingDoctors(patientId);
  const { assign, end } = useTreatingDoctorMutations(patientId);
  // How often the dialog was opened: each time it starts empty.
  const [assignments, setAssignments] = useState(0);
  const [assigning, setAssigning] = useState(false);
  // The doctor stays when the dialog closes, so that it does not change while it fades.
  const [endingOpen, setEndingOpen] = useState(false);
  const [ending, setEnding] = useState<TreatingDoctor | null>(null);

  // The button that was pressed goes with its row: once the dialog has closed,
  // the focus moves to the heading instead of getting lost.
  const heading = useRef<HTMLHeadingElement>(null);
  const ended = useRef(false);
  const dialog = useTopDialog();
  useEffect(() => {
    if (!ended.current || endingOpen || dialog?.contains(heading.current) === false) return;
    ended.current = false;
    heading.current?.focus();
  }, [dialog, endingOpen]);

  const rows = doctors.data;
  const nobody = rows !== undefined && !rows.some(({ availability }) => availability === 'available');

  return (
    <Card>
      <section aria-labelledby="treating-doctors-heading" className="flex flex-col gap-4">
        <div>
          <h2
            ref={heading}
            tabIndex={-1}
            id="treating-doctors-heading"
            className="text-body font-semibold text-text-primary"
          >
            {t('hospitalAdmin.treating.title')}
          </h2>
          <p className="mt-1 text-body-sm text-text-secondary">
            {t('hospitalAdmin.treating.description')}
          </p>
        </div>

        {doctors.isError ? (
          <div className="flex flex-col items-start gap-3">
            <RefusalAlert titleKey="hospitalAdmin.treating.loadFailed" error={doctors.error} />
            {isRetryable(doctors.error) ? (
              <Button variant="secondary" onClick={() => void doctors.refetch()}>
                {t('state.retry')}
              </Button>
            ) : null}
          </div>
        ) : null}
        {doctors.isPending && doctors.fetchStatus !== 'idle' ? <Skeleton className="h-16 w-full" /> : null}
        {nobody && !doctors.isError ? (
          <Alert variant="warning" title={t('hospitalAdmin.treating.nobody.title')}>
            {t('hospitalAdmin.treating.nobody.body')}
          </Alert>
        ) : null}

        {rows === undefined || rows.length === 0 ? null : (
          <ul className="flex flex-col gap-3">
            {rows.map((doctor) => (
              <li key={doctor.id} className="flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0">
                  <p className="font-medium text-text-primary">{isolate(doctor.fullName)}</p>
                  <p className="text-caption text-text-secondary">
                    {isolate(doctor.specialty)} ·{' '}
                    {t('hospitalAdmin.treating.since', { time: formatDateTime(doctor.assignedAt) })}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {doctor.role === 'primary' ? (
                    <Badge variant="neutral">{t('hospitalAdmin.treating.primary')}</Badge>
                  ) : null}
                  {doctor.availability === 'available' ? null : (
                    <Badge variant="warning">
                      {t(
                        doctor.availability === 'on_vacation'
                          ? 'hospitalAdmin.treating.onVacation'
                          : 'hospitalAdmin.treating.unavailable',
                      )}
                    </Badge>
                  )}
                  {doctor.role === 'primary' ? null : (
                    <Button
                      variant="secondary"
                      size="sm"
                      aria-label={t('hospitalAdmin.treating.end.label', {
                        name: isolate(doctor.fullName),
                      })}
                      onClick={() => {
                        end.reset();
                        setEnding(doctor);
                        setEndingOpen(true);
                      }}
                    >
                      {t('hospitalAdmin.treating.end.open')}
                    </Button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}

        {rows === undefined ? null : !canChoose ? (
          <p className="text-body-sm text-text-secondary">
            {t('hospitalAdmin.treating.assign.needsStaffing')}
          </p>
        ) : (
          <div>
            <Button
              leadingIcon={UserPlus}
              onClick={() => {
                assign.reset();
                setAssignments((count) => count + 1);
                setAssigning(true);
              }}
            >
              {t('hospitalAdmin.treating.assign.open')}
            </Button>
          </div>
        )}
      </section>

      {assignments > 0 && rows !== undefined ? (
        <AssignDoctorDialog
          key={assignments}
          open={assigning}
          subject={subject}
          treating={new Set(rows.map(({ doctorId }) => doctorId))}
          submitting={assign.isPending}
          error={assign.error}
          onClose={() => setAssigning(false)}
          onSubmit={(input) =>
            assign.mutate(input, {
              onSuccess: () => {
                setAssigning(false);
                toast({ variant: 'success', title: t('hospitalAdmin.treating.assign.done') });
              },
            })
          }
        />
      ) : null}
      <EndAccessDialog
        open={endingOpen}
        titleKey="hospitalAdmin.treating.end.title"
        bodyKey="hospitalAdmin.treating.end.body"
        confirmKey="hospitalAdmin.treating.end.confirm"
        subject={
          <>
            <p className="font-medium text-text-primary">{isolate(ending?.fullName ?? '')}</p>
            {subject}
          </>
        }
        submitting={end.isPending}
        error={end.error}
        failure={<WriteFailure titleKey="hospitalAdmin.treating.end.failed" error={end.error} />}
        onClose={() => setEndingOpen(false)}
        onConfirm={(reason) => {
          if (ending === null) return;
          end.mutate(
            { assignmentId: ending.id, reason },
            {
              onSuccess: () => {
                ended.current = true;
                setEndingOpen(false);
                toast({ variant: 'success', title: t('hospitalAdmin.treating.end.done') });
              },
            },
          );
        }}
      />
    </Card>
  );
}
