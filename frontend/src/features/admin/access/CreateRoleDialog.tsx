import { useEffect, useState } from 'react';

import { Plus } from 'lucide-react';

import { Alert } from '@/components/feedback';
import { Button, Input, Modal, Select } from '@/components/ui';
import { useT } from '@/i18n';

import { PLATFORM_ROLE_LABEL_KEY, PLATFORM_ROLES, type PlatformRole } from '../permissions';

import { normalizeRoleCode, validateRoleDraft, type RoleDraftErrors } from './role-rules';

/**
 * A custom role from a base template (UX §3.9, API §15.4 — `POST /roles`).
 *
 * The base role has no default: picking whose permissions a new role starts
 * with is the decision, and a pre-selected one is a decision nobody made.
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
  onConfirm: (input: { code: string; label: string; baseRole: PlatformRole }) => void;
}) {
  const t = useT();
  const [code, setCode] = useState('');
  const [label, setLabel] = useState('');
  const [baseRole, setBaseRole] = useState('');
  const [errors, setErrors] = useState<RoleDraftErrors>({});

  useEffect(() => {
    if (open) {
      setCode('');
      setLabel('');
      setBaseRole('');
      setErrors({});
    }
  }, [open]);

  const submit = () => {
    const found = validateRoleDraft({ code, label, baseRole }, existingCodes);
    setErrors(found);
    if (Object.keys(found).length > 0) return;
    onConfirm({
      code: normalizeRoleCode(code),
      label: label.trim(),
      baseRole: baseRole as PlatformRole,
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
          options={PLATFORM_ROLES.map((role) => ({
            value: role,
            label: t(PLATFORM_ROLE_LABEL_KEY[role]),
          }))}
          value={baseRole === '' ? null : baseRole}
          onChange={setBaseRole}
          error={errors.baseRole}
        />

        <Alert variant="info" title={t('adminx.roles.create.notUsable')}>
          {t('adminx.roles.create.notUsableBody')}
        </Alert>
      </form>
    </Modal>
  );
}
