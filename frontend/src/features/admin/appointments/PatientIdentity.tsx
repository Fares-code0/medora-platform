import { useT } from '@/i18n';
import type { PhiFieldKind } from '@/utils/phi-mask';

import { MaskedIdentifier } from '../phi';

/**
 * A patient identifier on an oversight surface (FE-10.10).
 *
 * The demo store holds the clear value and the ADM-10 gate decides whether
 * to show it. The live API never sends it — the oversight row carries the
 * patient's handle only — so there is no value to gate, and a masked string
 * would pretend there was. That case says plainly that the server withholds
 * it.
 */
export function PatientIdentity({
  subjectId,
  subjectLabel,
  kind,
  value,
}: {
  subjectId: string;
  subjectLabel: string;
  kind: PhiFieldKind;
  value: string | null;
}) {
  const t = useT();
  if (value === null) {
    return (
      <span className="text-text-secondary">
        {t('oversight.identity.withheld')}
        <span className="sr-only">{t('oversight.identity.withheldReason')}</span>
      </span>
    );
  }
  return (
    <MaskedIdentifier subjectId={subjectId} subjectLabel={subjectLabel} kind={kind} value={value} />
  );
}
