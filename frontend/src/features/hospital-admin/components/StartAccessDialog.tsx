import { useEffect, useState } from 'react';

import { useCan } from '@/app/providers';
import { Button, Input, Modal, Select, Textarea } from '@/components/ui';
import { useT, type MessageKey } from '@/i18n';

import { useDepartmentOptions } from '../api/staffing-queries';
import { serverFieldNames } from '../model/errors';
import { EMPTY_START_DRAFT, REASON_MAX, validateStart, type StartDraft } from '../model/staffing';

import { RefusalAlert } from './RefusalAlert';

const NO_DEPARTMENT = '';

const COPY: {
  readonly [S in 'doctor' | 'staff']: {
    readonly title: MessageKey;
    readonly idLabel: MessageKey;
    readonly idHelp: MessageKey;
    readonly submit: MessageKey;
  };
} = {
  doctor: {
    title: 'hospitalAdmin.staffing.employ.title',
    idLabel: 'hospitalAdmin.staffing.doctorId',
    idHelp: 'hospitalAdmin.staffing.doctorIdHelp',
    submit: 'hospitalAdmin.staffing.employ.submit',
  },
  staff: {
    title: 'hospitalAdmin.staffing.affiliate.title',
    idLabel: 'hospitalAdmin.staffing.staffId',
    idHelp: 'hospitalAdmin.staffing.staffIdHelp',
    submit: 'hospitalAdmin.staffing.affiliate.submit',
  },
};

/**
 * Start a doctor's employment or a staff member's affiliation at this
 * hospital (#120 Part B) — who, optionally which department, and why.
 *
 * The subject is asked for by id because the API offers a Hospital Admin no
 * directory to pick from: there is no hospital-tier list of doctors or staff
 * to search (backend #200). The id is checked for shape here and by the
 * server for existence; a 404, a 409 (already employed or affiliated) or a
 * 422 is shown above the fields and the draft is kept.
 *
 * The department list is this hospital's own active departments; it needs
 * `settings.manageSystem`, and without it the field is left out (it is
 * optional on the API).
 */
export function StartAccessDialog({
  open,
  subject,
  initialSubjectId = '',
  submitting,
  error,
  onClose,
  onSubmit,
}: {
  open: boolean;
  subject: 'doctor' | 'staff';
  initialSubjectId?: string;
  submitting: boolean;
  error: unknown;
  onClose: () => void;
  onSubmit: (draft: StartDraft) => void;
}) {
  const t = useT();
  const can = useCan();
  const canListDepartments = can('settings.manageSystem');
  const departments = useDepartmentOptions(open && canListDepartments);
  const [draft, setDraft] = useState<StartDraft>(EMPTY_START_DRAFT);
  const [errors, setErrors] = useState<Readonly<Record<string, MessageKey>>>({});

  useEffect(() => {
    if (open) {
      setDraft({ ...EMPTY_START_DRAFT, subjectId: initialSubjectId });
      setErrors({});
    }
    // A new opening starts afresh; edits while open must not reset it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const serverFields = serverFieldNames(error);
  const serverSubjectField = subject === 'doctor' ? 'doctorId' : 'staffId';
  const fieldError = (field: keyof StartDraft): string | undefined => {
    const own = errors[field];
    if (own !== undefined) return t(own);
    const serverName = field === 'subjectId' ? serverSubjectField : field;
    return serverFields.includes(serverName) ? t('hospitalAdmin.form.serverInvalid') : undefined;
  };

  const submit = () => {
    const found = validateStart(draft);
    setErrors(found);
    if (Object.keys(found).length === 0) onSubmit(draft);
  };

  const copy = COPY[subject];

  const departmentOptions = [
    { value: NO_DEPARTMENT, label: t('hospitalAdmin.staffing.noDepartment') },
    ...(departments.data?.items ?? []).map((department) => ({
      value: department.id,
      label: department.name,
    })),
  ];

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t(copy.title)}
      size="md"
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={submitting}>
            {t('hospitalAdmin.action.cancel')}
          </Button>
          <Button loading={submitting} onClick={submit}>
            {t(copy.submit)}
          </Button>
        </>
      }
    >
      <form
        noValidate
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        {error === null || error === undefined ? null : (
          <RefusalAlert titleKey="hospitalAdmin.form.notSaved" error={error} />
        )}
        <Input
          name="subjectId"
          label={t(copy.idLabel)}
          helperText={t(copy.idHelp)}
          value={draft.subjectId}
          onChange={(event) => setDraft((d) => ({ ...d, subjectId: event.target.value }))}
          error={fieldError('subjectId')}
          autoComplete="off"
          spellCheck={false}
        />
        {canListDepartments ? (
          <Select
            name="departmentId"
            label={t('hospitalAdmin.staffing.department')}
            value={draft.departmentId}
            onChange={(value) => setDraft((d) => ({ ...d, departmentId: value }))}
            options={departmentOptions}
            error={fieldError('departmentId')}
            disabled={departments.isPending && departments.fetchStatus !== 'idle'}
          />
        ) : null}
        <Textarea
          name="reason"
          label={t('hospitalAdmin.staffing.reason')}
          helperText={t('hospitalAdmin.staffing.reasonHelp')}
          value={draft.reason}
          onChange={(event) => setDraft((d) => ({ ...d, reason: event.target.value }))}
          error={fieldError('reason')}
          maxLength={REASON_MAX}
          showCount
          rows={3}
        />
        <button type="submit" hidden aria-hidden="true" tabIndex={-1} />
      </form>
    </Modal>
  );
}
