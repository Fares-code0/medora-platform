import { useEffect, useState } from 'react';

import { useQuery } from '@tanstack/react-query';
import { Plus } from 'lucide-react';

import { Alert, Skeleton } from '@/components/feedback';
import { Button, Input, Modal, Select } from '@/components/ui';
import { useT } from '@/i18n';

import { AsyncSection } from '../components/primitives';
import { hospitalsKeys, listHospitalOptions } from '../hospitals/hospitals';
import { PLATFORM_ROLE_LABEL_KEY, type PlatformRole } from '../permissions';

import type { CreateRoleInput } from './access-service';
import {
  BASE_ROLES,
  normalizeRoleCode,
  validateRoleDraft,
  type RoleDraftErrors,
} from './role-rules';
import { accessCapabilities } from './useAccessQueries';

/**
 * A custom role from a base template (UX §3.9, API §15.4 — `POST /roles`).
 *
 * The base role has no default: picking whose permissions a new role starts
 * with is the decision, and a pre-selected one is a decision nobody made.
 * Live, the role also belongs to a hospital, which a Platform Admin names
 * (multi-hospital §2.8); the demo has no hospitals and does not ask.
 * The dialog says what a custom role cannot do yet (DEC-013): its holders
 * keep the API's permissions, but the web client cannot open a workspace for
 * them, because the session names a role without its base.
 */
export function CreateRoleDialog({
  open,
  submitting,
  error,
  existingCodes,
  onClose,
  onConfirm,
}: {
  open: boolean;
  submitting: boolean;
  /** The refusal from the last attempt, already worded. */
  error: string | null;
  /** Codes already in use, so a duplicate is caught before the server's 409. */
  existingCodes: readonly string[];
  onClose: () => void;
  onConfirm: (input: CreateRoleInput) => void;
}) {
  const t = useT();
  const [code, setCode] = useState('');
  const [label, setLabel] = useState('');
  const [baseRole, setBaseRole] = useState('');
  const [hospitalId, setHospitalId] = useState('');
  const [errors, setErrors] = useState<RoleDraftErrors>({});
  const hospitals = useQuery({
    queryKey: hospitalsKeys.options,
    queryFn: listHospitalOptions,
    enabled: open && accessCapabilities.hospitalRoles,
  });

  useEffect(() => {
    if (open) {
      setCode('');
      setLabel('');
      setBaseRole('');
      setHospitalId('');
      setErrors({});
    }
  }, [open]);

  const submit = () => {
    const hospital = accessCapabilities.hospitalRoles ? { hospitalId } : {};
    const found = validateRoleDraft({ code, label, baseRole, ...hospital }, existingCodes);
    setErrors(found);
    if (Object.keys(found).length > 0) return;
    onConfirm({
      code: normalizeRoleCode(code),
      label: label.trim(),
      baseRole: baseRole as PlatformRole,
      ...hospital,
    });
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t('adminx.roles.new')}
      description={t('adminx.roles.create.body')}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={submitting}>
            {t('ui.cancel')}
          </Button>
          <Button leadingIcon={Plus} loading={submitting} onClick={submit}>
            {t('adminx.roles.create.submit')}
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
        {error ? (
          <Alert variant="error" title={t('adminx.roles.create.failed')}>
            {error}
          </Alert>
        ) : null}

        <Input
          label={t('adminx.roles.create.name')}
          placeholder={t('adminx.roles.create.namePlaceholder')}
          value={label}
          onChange={(event) => setLabel(event.target.value)}
          error={errors.label}
          autoComplete="off"
        />

        <Input
          label={t('adminx.roles.create.code')}
          placeholder="ward-clerk"
          helperText={t('adminx.roles.create.codeHelp')}
          value={code}
          onChange={(event) => setCode(event.target.value)}
          error={errors.code}
          autoComplete="off"
          spellCheck={false}
        />

        <Select
          label={t('adminx.roles.create.base')}
          placeholder={t('adminx.roles.create.chooseBase')}
          options={BASE_ROLES.map((role) => ({
            value: role,
            label: t(PLATFORM_ROLE_LABEL_KEY[role]),
          }))}
          value={baseRole === '' ? null : baseRole}
          onChange={setBaseRole}
          error={errors.baseRole}
        />

        {accessCapabilities.hospitalRoles ? (
          <AsyncSection
            isLoading={hospitals.isLoading}
            isError={hospitals.isError}
            error={hospitals.error}
            onRetry={() => void hospitals.refetch()}
            skeleton={<Skeleton className="h-11 w-full" />}
          >
            <Select
              label={t('admin.hospitals.column.name')}
              placeholder={t('adminx.roles.create.hospital')}
              options={(hospitals.data ?? [])
                // The server refuses a role for a hospital that is not active.
                .filter(({ active }) => active)
                .map(({ id, name }) => ({ value: id, label: name }))}
              value={hospitalId === '' ? null : hospitalId}
              onChange={setHospitalId}
              error={errors.hospitalId}
            />
          </AsyncSection>
        ) : null}

        <Alert variant="info" title={t('adminx.roles.create.notUsable')}>
          {t('adminx.roles.create.notUsableBody')}
        </Alert>
      </form>
    </Modal>
  );
}
