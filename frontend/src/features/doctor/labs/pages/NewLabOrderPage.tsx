import { useCallback, useMemo, useRef, useState } from 'react';

import { FlaskConical } from 'lucide-react';
import { useNavigate, useSearchParams } from 'react-router-dom';

import { useDoctorProfile, useToast } from '@/app/providers';
import { Alert, ErrorState, Skeleton } from '@/components/feedback';
import { ContentHeader, PageContainer, PageSections, Stack } from '@/components/layout';
import { FlowStepper } from '@/components/patterns';
import { Breadcrumb, Button, Card, Checkbox, Select, Textarea } from '@/components/ui';
import { usePatientsQuery } from '@/features/doctor/patients/api/usePatientsQuery';
import {
  LAB_DEPARTMENTS,
  LAB_PRIORITY_META,
  type LabPriority,
  type TestSpec,
} from '@/features/shared-domain/lab-studies';
import type { Patient } from '@/features/shared-domain/patient-identity';
import { useT } from '@/i18n';
import { routes } from '@/routes';

import { useOrderLabsMutation } from '../api/useLabOrderMutation';
import { useLabCatalogueQuery } from '../api/useLabTestsQuery';
import {
  EMPTY_LAB_ORDER,
  ORDER_BLOCKED_META,
  ORDER_STEPS,
  ORDER_STEP_IDS,
  assessOrder,
  isOrderStepReachable,
  isOrderStepValid,
  orderStepIndex,
  orderVersion,
  specsFor,
  type LabOrderDraft,
  type OrderStepId,
} from '../model/ordering';
import {
  mayBePlaced,
  orderFailureOf,
  orderNotice,
  type LabOrderAttempt,
} from '../model/refusal';
import { LAB_CATEGORY_KEYS, LAB_SPECIMEN_TYPE_KEYS } from '../model/types';

/**
 * Order a lab (DX-23) — the flow §0 named as missing: "a doctor still cannot
 * order a lab". D-10…D-14 built the review half and left this unbuilt, so
 * the dashboard's "Order lab" action had nothing to link to.
 *
 * Three steps rather than the prescription flow's four, because there is no
 * safety screen to run: ordering a test carries none of signing's
 * irreversibility. The stepper is the shared `FlowStepper`, promoted out of
 * the pharmacy and record flows when this became the third consumer.
 *
 * `?patient=` pre-selects and opens on Tests, the same deep-link contract
 * the prescription and record flows use, so "order a lab for this patient"
 * from a profile lands one step in rather than at the top.
 */
const NO_TESTS: readonly TestSpec[] = [];

export function NewLabOrderPage() {
  const t = useT();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { toast } = useToast();
  const { profile } = useDoctorProfile();
  const orderedBy = profile.fullName || 'Doctor';

  const patientsQuery = usePatientsQuery();
  const patients = useMemo(() => patientsQuery.data ?? [], [patientsQuery.data]);

  const presetId = searchParams.get('patient');
  const preset = presetId === null ? null : (patients.find((p) => p.id === presetId) ?? null);

  const [draft, setDraft] = useState<LabOrderDraft>(EMPTY_LAB_ORDER);
  const [step, setStep] = useState<OrderStepId>('patient');
  const [furthest, setFurthest] = useState<OrderStepId>('patient');
  /* How this form's failed attempts ended, one entry per version of the order. */
  const [attempts, setAttempts] = useState<readonly LabOrderAttempt[]>([]);

  const orderLabs = useOrderLabsMutation();
  /* Synchronous guard: a second press before `isPending` re-renders is ignored. */
  const submitting = useRef(false);
  const catalogueQuery = useLabCatalogueQuery();
  const catalogue = catalogueQuery.data ?? NO_TESTS;

  // Applies the deep link once the roster has loaded, without making the
  // preset a second source of truth for the draft.
  // The doctor's department likewise: a live profile answers after first render.
  // Not once an attempt has been sent: its retry has to be the same order.
  const effectiveDraft: LabOrderDraft = {
    ...draft,
    patient: draft.patient ?? preset,
    department:
      draft.department === '' && attempts.length === 0 ? profile.department : draft.department,
  };
  const departments =
    profile.department === '' || LAB_DEPARTMENTS.includes(profile.department)
      ? LAB_DEPARTMENTS
      : [profile.department, ...LAB_DEPARTMENTS];
  const effectiveStep: OrderStepId =
    step === 'patient' && effectiveDraft.patient !== null && preset !== null ? 'tests' : step;

  const update = useCallback((patch: Partial<LabOrderDraft>) => {
    setDraft((previous) => ({ ...previous, ...patch }));
    // What an attempt has, or may have, placed stays on screen: an edited order
    // is a new one, and would order the same tests again.
    setAttempts((previous) => previous.filter(({ failure }) => mayBePlaced(failure)));
  }, []);

  const goTo = useCallback((next: OrderStepId) => {
    setStep(next);
    setFurthest((previous) =>
      orderStepIndex(next) > orderStepIndex(previous) ? next : previous,
    );
  }, []);

  const { orderable, blockedBy } = assessOrder({ draft: effectiveDraft, orderedBy, catalogue });

  const submit = () => {
    if (orderable === null || submitting.current) return;
    submitting.current = true;
    setDraft((previous) => ({ ...previous, department: orderable.department }));
    const version = orderVersion(orderable);
    orderLabs.mutate(orderable, {
      onSuccess: () => {
        // It resolves only when every test asked for is placed.
        const count = orderable.specs.length;
        toast({
          variant: 'success',
          title: t('labs.order.placed', { count }),
        });
        // Straight to the worklist, filtered to this patient: the thing a
        // doctor wants next is confirmation it is queued, not the form again.
        navigate(`${routes.doctor.labs}?patient=${effectiveDraft.patient?.id ?? ''}`);
      },
      onError: (error) => {
        submitting.current = false;
        setAttempts((previous) => [
          ...previous.filter((attempt) => attempt.version !== version),
          {
            version,
            patient: orderable.patient.name,
            failure: orderFailureOf(
              error,
              orderable.specs.map(({ name }) => name),
              previous.find((attempt) => attempt.version === version)?.failure,
            ),
          },
        ]);
      },
    });
  };

  const notice = orderLabs.isPending ? null : orderNotice(attempts, orderVersion(effectiveDraft));
  const selected = specsFor(effectiveDraft.testCodes, catalogue);
  const currentIndex = orderStepIndex(effectiveStep);
  const nextStep = ORDER_STEP_IDS[currentIndex + 1];
  const previousStep = ORDER_STEP_IDS[currentIndex - 1];

  return (
    <PageContainer width="xl">
      <PageSections>
        <Breadcrumb
          items={[
            { label: t('nav.overview'), href: routes.doctor.overview },
            { label: t('nav.labs'), href: routes.doctor.labs },
            { label: t('route.newLabOrder') },
          ]}
        />

        <ContentHeader
          title={t('labs.order.title')}
          caption={t('labs.order.caption')}
        />

        <FlowStepper
          steps={ORDER_STEPS.map(({ id, labelKey, captionKey }) => ({
            id,
            label: t(labelKey),
            caption: t(captionKey),
          }))}
          current={effectiveStep}
          furthestReached={furthest}
          isStepValid={(s) => isOrderStepValid(effectiveDraft, s)}
          isStepReachable={(s) => isOrderStepReachable(effectiveDraft, s)}
          onSelect={goTo}
          ariaLabel={t('labs.order.steps')}
        />

        <Card>
          <Stack gap={4}>
            {notice !== null ? (
              <Alert variant="error" title={notice.title}>
                {notice.message}
              </Alert>
            ) : null}

            {effectiveStep === 'patient' ? (
              <Stack gap={3}>
                <Select
                  label={t('labs.field.patient')}
                  value={effectiveDraft.patient?.id ?? ''}
                  onChange={(value) => {
                    update({
                      patient: patients.find((p: Patient) => p.id === value) ?? null,
                    });
                  }}
                  options={[
                    { value: '', label: t('labs.order.selectPatient') },
                    ...patients.map((p: Patient) => ({
                      value: p.id,
                      label: t('labs.order.patientOption', { patient: p.name, mrn: p.mrn }),
                    })),
                  ]}
                />
                {patientsQuery.isPending ? (
                  <p className="text-body-sm text-text-secondary">{t('labs.order.loadingRoster')}</p>
                ) : null}
              </Stack>
            ) : null}

            {effectiveStep === 'tests' ? (
              <Stack gap={3}>
                <p className="text-body-sm text-text-secondary">
                  {t('labs.order.testsHint')}
                </p>
                {catalogueQuery.isPending ? (
                  <Stack gap={2} aria-busy="true" aria-label={t('labs.order.loadingCatalogue')}>
                    <Skeleton className="h-10 w-full" />
                    <Skeleton className="h-10 w-full" />
                  </Stack>
                ) : null}
                {catalogueQuery.isError ? (
                  <ErrorState
                    title={t('labs.catalogue.loadError')}
                    error={catalogueQuery.error}
                    onRetry={() => void catalogueQuery.refetch()}
                  />
                ) : null}
                <ul className="flex flex-col divide-y divide-border">
                  {catalogue.map((spec) => {
                    const checked = effectiveDraft.testCodes.includes(spec.code);
                    return (
                      <li key={spec.code} className="py-2.5 first:pt-0 last:pb-0">
                        <Checkbox
                          label={`${spec.name} (${spec.code})`}
                          checked={checked}
                          onChange={() => {
                            update({
                              testCodes: checked
                                ? effectiveDraft.testCodes.filter((c) => c !== spec.code)
                                : [...effectiveDraft.testCodes, spec.code],
                            });
                          }}
                        />
                        <p className="ms-7 text-caption text-text-tertiary">
                          {t(LAB_CATEGORY_KEYS[spec.category])} · {t(LAB_SPECIMEN_TYPE_KEYS[spec.specimen])} ·{' '}
                          {t('labs.order.analytes', { count: spec.analytes.length })}
                        </p>
                      </li>
                    );
                  })}
                </ul>
              </Stack>
            ) : null}

            {effectiveStep === 'details' ? (
              <Stack gap={3}>
                <Select
                  label={t('labs.field.priority')}
                  value={effectiveDraft.priority}
                  onChange={(value) => {
                    update({ priority: value as LabPriority });
                  }}
                  options={Object.entries(LAB_PRIORITY_META).map(([value, meta]) => ({
                    value,
                    label: t(meta.labelKey),
                  }))}
                />
                <Select
                  label={t('labs.order.department')}
                  placeholder={t('records.new.visit.departmentPlaceholder')}
                  value={effectiveDraft.department === '' ? null : effectiveDraft.department}
                  onChange={(value) => {
                    update({ department: value });
                  }}
                  options={departments.map((d) => ({ value: d, label: d }))}
                />
                <Textarea
                  label={t('labs.field.clinicalIndication')}
                  value={effectiveDraft.clinicalIndication}
                  onChange={(event) => {
                    update({ clinicalIndication: event.target.value });
                  }}
                  rows={3}
                  placeholder={t('labs.order.indicationPlaceholder')}
                  helperText={t('labs.order.indicationHelp')}
                />

                <div className="rounded-surface border border-border bg-surface-sunken p-3">
                  <p className="text-body-sm font-medium text-text-primary">
                    {effectiveDraft.patient?.name ?? '—'} ·{' '}
                    {t('labs.order.testCount', { count: selected.length })}
                  </p>
                  <p className="text-caption text-text-secondary">
                    {selected.map((s) => s.name).join(' · ')}
                  </p>
                </div>
              </Stack>
            ) : null}

            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
              <div>
                {blockedBy !== null && effectiveStep === 'details' ? (
                  <p className="text-body-sm text-error">{t(ORDER_BLOCKED_META[blockedBy])}</p>
                ) : null}
              </div>
              <div className="flex flex-wrap gap-2">
                <Button
                  variant="ghost"
                  onClick={() => {
                    navigate(routes.doctor.labs);
                  }}
                >
                  {t('ui.cancel')}
                </Button>
                {previousStep !== undefined ? (
                  <Button
                    variant="secondary"
                    onClick={() => {
                      goTo(previousStep);
                    }}
                  >
                    {t('labs.order.back')}
                  </Button>
                ) : null}
                {nextStep === undefined ? (
                  <Button
                    leadingIcon={FlaskConical}
                    disabled={orderable === null || orderLabs.isPending}
                    onClick={submit}
                  >
                    {t(orderLabs.isPending ? 'labs.order.placing' : 'labs.order.place')}
                  </Button>
                ) : (
                  <Button
                    disabled={!isOrderStepValid(effectiveDraft, effectiveStep)}
                    onClick={() => {
                      goTo(nextStep);
                    }}
                  >
                    {t('labs.order.continue')}
                  </Button>
                )}
              </div>
            </div>
          </Stack>
        </Card>
      </PageSections>
    </PageContainer>
  );
}
