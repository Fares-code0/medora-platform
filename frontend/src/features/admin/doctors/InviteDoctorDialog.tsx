import { useEffect, useState } from 'react';

import { Send } from 'lucide-react';

import { Alert } from '@/components/feedback';
import { Button, Input, Modal, Select } from '@/components/ui';
import { useT, useTx } from '@/i18n';

import { ROLE_TEMPLATES } from './doctors';

/**
 * Invite a doctor (ADM-02 · UX §3.2).
 *
 * Email, specialty and a role template — the three things the onboarding
 * invite needs. The role template is chosen here rather than after the
 * doctor arrives so their first session already has the right capabilities;
 * it is the same list the administrative fields on the profile offer.
 */
export function InviteDoctorDialog({
  open,
  specialties,
  submitting,
  error,
  onClose,
  onConfirm,
}: {
  open: boolean;
  specialties: readonly string[];
  submitting: boolean;
  error: string | null;
  onClose: () => void;
  onConfirm: (email: string, specialty: string, roleTemplate: string) => void;
}) {
  const t = useT();
  const tx = useTx();
  const firstSpecialty = specialties[0] ?? 'General Medicine';
  const [email, setEmail] = useState('');
  const [specialty, setSpecialty] = useState(firstSpecialty);
  const [roleTemplate, setRoleTemplate] = useState(ROLE_TEMPLATES[0] ?? 'Consultant');
  const [emailError, setEmailError] = useState<string | undefined>(undefined);

  useEffect(() => {
    if (open) {
      setEmail('');
      setSpecialty(firstSpecialty);
      setRoleTemplate(ROLE_TEMPLATES[0] ?? 'Consultant');
      setEmailError(undefined);
    }
  }, [open, firstSpecialty]);

  const submit = () => {
    if (email.trim().length === 0) {
      setEmailError(t('adminDoctors.invite.emailRequired'));
      return;
    }
    setEmailError(undefined);
    onConfirm(email, specialty, roleTemplate);
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t('adminDoctors.invite.title')}
      description={t('adminDoctors.invite.description')}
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
          <Alert variant="error" title={t('adminDoctors.invite.nothingSent')}>
            {error}
          </Alert>
        ) : null}

        <Input
          type="email"
          label={t('adminDoctors.invite.email')}
          placeholder="name@medora.health"
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          error={emailError}
        />

        <Select
          label={t('adminDoctors.invite.specialty')}
          options={specialties.map((name) => ({ value: name, label: name }))}
          value={specialty}
          onChange={setSpecialty}
        />

        <Select
          label={t('adminDoctors.invite.roleTemplate')}
          helperText={t('adminDoctors.invite.roleTemplateHint')}
          options={ROLE_TEMPLATES.map((name) => ({ value: name, label: name }))}
          value={roleTemplate}
          onChange={setRoleTemplate}
        />

        <p className="text-caption text-text-secondary">
          {/* No default clinic is named: under Multi-Hospital there is no
              platform-wide first clinic to assume, and the invite sets none (#49). */}
          {tx('adminDoctors.invite.note', {
            status: (
              <strong className="font-semibold">{t('adminDoctors.invite.pendingStatus')}</strong>
            ),
          })}
        </p>
      </form>
    </Modal>
  );
}
