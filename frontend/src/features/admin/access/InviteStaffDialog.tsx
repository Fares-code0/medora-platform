import { useEffect, useState } from 'react';

import { Send } from 'lucide-react';

import { failureTitle } from '@/api/write-refusal';
import { Alert } from '@/components/feedback';
import { Button, Input, Modal, Select } from '@/components/ui';
import { useT } from '@/i18n';

import { PLATFORM_ROLE_LABEL_KEY } from '../permissions';
import { adminRefusal } from '../refusal';

import { INVITABLE_ROLES, type InvitableRole } from './access-service';

/**
 * Invite a staff member (ADR-035 §5, FE-10.10) — `POST /auth/admin-invitations`.
 *
 * Email and role, nothing else. The invitation mints no password and sets
 * no second factor: the invitee receives a link in their own inbox, sets a
 * password, and — for an administrator — enrols an authenticator before
 * the account can sign in. Doctors are not invited here: they register
 * themselves and are verified from the Doctors screen.
 */
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function InviteStaffDialog({
  open,
  submitting,
  error,
  onClose,
  onConfirm,
}: {
  open: boolean;
  submitting: boolean;
  /** Why the last attempt failed; worded here, with whether anything was sent. */
  error: Error | null;
  onClose: () => void;
  onConfirm: (email: string, role: InvitableRole) => void;
}) {
  const t = useT();
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<InvitableRole>('reception');
  const [emailError, setEmailError] = useState<string | undefined>(undefined);

  useEffect(() => {
    if (open) {
      setEmail('');
      setRole('reception');
      setEmailError(undefined);
    }
  }, [open]);

  const submit = () => {
    // Enter reaches here even while Send is busy.
    if (submitting) return;
    const address = email.trim();
    if (address.length === 0) {
      setEmailError(t('adminx.invite.enterEmail'));
      return;
    }
    if (!EMAIL.test(address)) {
      setEmailError(t('adminx.invite.validEmail'));
      return;
    }
    setEmailError(undefined);
    onConfirm(address, role);
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t('adminx.invite.title')}
      description={t('adminx.invite.body')}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={submitting}>
            {t('ui.cancel')}
          </Button>
          <Button leadingIcon={Send} loading={submitting} onClick={submit}>
            {t('adminDoctors.invite.send')}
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
          <Alert variant="error" title={failureTitle(error, t('adminx.invite.nothingSent'))}>
            {adminRefusal(error)}
          </Alert>
        ) : null}

        <Input
          type="email"
          label={t('adminDoctors.invite.email')}
          placeholder="name@medora.health"
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          error={emailError}
          autoComplete="off"
        />

        <Select
          label={t('adminx.invite.role')}
          options={INVITABLE_ROLES.map((code) => ({
            value: code,
            label: t(PLATFORM_ROLE_LABEL_KEY[code]),
          }))}
          value={role}
          onChange={(value) => setRole(value as InvitableRole)}
        />

        <p className="text-caption text-text-secondary">
          {t(role === 'admin' ? 'adminx.invite.adminNote' : 'adminx.invite.roleNote')}{' '}
          {t('adminx.invite.doctorsNote')}
        </p>
      </form>
    </Modal>
  );
}
