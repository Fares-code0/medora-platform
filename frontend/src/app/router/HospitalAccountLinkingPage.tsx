import { useState } from 'react';

import { Alert } from '@/components/feedback';
import { Fact, FactGrid } from '@/components/patterns';
import { Drawer } from '@/components/ui';
import { AccountLinkPanel } from '@/features/admin/patients/account-link/AccountLinkPanel';
import { TreatingDoctorsPanel } from '@/features/hospital-admin';
import { MaskedDirectoryPage, type MaskedPatient } from '@/features/staff';
import { useT } from '@/i18n';

/**
 * Patient account linking for a Hospital Admin (#125, ADR-048).
 *
 * Composed here because it joins features (§3.4): the masked patient
 * directory (staff) to find the record, the account-link panel (admin) to
 * link it with the code the patient shows at the desk, and the patient's
 * treating doctors at this hospital (hospital-admin, ADR-065).
 *
 * - Both endpoints are hospital-tier on the API: `GET /patients` lists only
 *   this administrator's hospital, and `POST /patients/:id/account-link`
 *   answers 404 for a record the hospital does not hold. The client sends no
 *   hospital; the server derives it.
 * - Identifiers stay masked. The desk identifies the person from the
 *   document they present, not from this screen, and the selected record is
 *   named (masked) in the final link and unlink confirmations so the wrong
 *   row cannot be linked by a slip.
 * - The selection is component state only: no patient id in the URL, and
 *   the linking code never leaves the panel's own state.
 */
export function HospitalAccountLinkingPage() {
  const t = useT();
  const [selected, setSelected] = useState<MaskedPatient | null>(null);

  return (
    <>
      <MaskedDirectoryPage
        title={t('hospitalAdmin.accountLinking.title')}
        caption={t('hospitalAdmin.accountLinking.caption')}
        onSelect={setSelected}
        selectHint={t('hospitalAdmin.accountLinking.selectHint')}
      />

      <Drawer
        open={selected !== null}
        onClose={() => setSelected(null)}
        title={t('hospitalAdmin.accountLinking.drawerTitle')}
        size="md"
      >
        {selected === null ? null : (
          <div className="flex flex-col gap-4">
            <Alert variant="info" title={t('hospitalAdmin.accountLinking.checkTitle')}>
              {t('hospitalAdmin.accountLinking.checkBody')}
            </Alert>
            <MaskedIdentity patient={selected} />
            {/* Keyed by record: nothing typed for one patient carries over to the next. */}
            <AccountLinkPanel
              key={selected.patientId}
              patientId={selected.patientId}
              subject={<MaskedIdentity patient={selected} compact />}
            />
            <TreatingDoctorsPanel
              key={`doctors-${selected.patientId}`}
              patientId={selected.patientId}
              subject={<MaskedIdentity patient={selected} compact />}
            />
          </div>
        )}
      </Drawer>
    </>
  );
}

function MaskedIdentity({ patient, compact = false }: { patient: MaskedPatient; compact?: boolean }) {
  const t = useT();
  const ltr = (value: string) => (
    <span className="font-mono" dir="ltr">
      {value}
    </span>
  );
  return (
    <div data-testid={compact ? 'account-link-subject' : 'account-link-patient'}>
      <FactGrid columns={compact ? 1 : 2}>
        <Fact label={t('hospitalAdmin.accountLinking.patientId')}>{ltr(patient.patientId)}</Fact>
        <Fact label={t('hospitalAdmin.accountLinking.name')}>{patient.name}</Fact>
        <Fact label={t('hospitalAdmin.accountLinking.mrn')}>{ltr(patient.mrn)}</Fact>
        {compact ? null : (
          <Fact label={t('hospitalAdmin.accountLinking.dateOfBirth')}>
            {ltr(patient.dateOfBirth ?? '—')}
          </Fact>
        )}
      </FactGrid>
    </div>
  );
}
