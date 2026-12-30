import { Eye, EyeOff, Lock } from 'lucide-react';

import { Tooltip } from '@/components/ui';
import { useT, type MessageKey } from '@/i18n';
import { cn } from '@/utils/cn';
import { maskPhi, type PhiFieldKind } from '@/utils/phi-mask';

import { formatExpiry } from './phi-access';
import { usePhiAccess } from './phi-context';

const FIELD_LABEL_KEY: Record<PhiFieldKind, MessageKey> = {
  name: 'adminx.phi.field.name',
  mrn: 'adminx.phi.field.mrn',
  email: 'adminx.phi.field.email',
  phone: 'adminx.phi.field.phone',
  dateOfBirth: 'adminx.phi.field.dateOfBirth',
};

/**
 * A patient identifier in the admin area (ADM-10 · UX §1.5.6).
 *
 * Masked is the default and the *only* state this component can reach on
 * its own: unmasking requires a live grant from `PhiAccessProvider`, which
 * requires the capability, a justification, and a successful audit write.
 * Passing the clear value in is therefore safe — it is never rendered
 * without all three.
 *
 * `subjectId` groups the fields of one record: justify once for a queue
 * entry and its name, MRN and phone all unmask together, rather than
 * demanding a separate reason per field for the same decision.
 */
export interface MaskedIdentifierProps {
  subjectId: string;
  /** Non-identifying label for the prompt and the log, e.g. "Queue ticket A-104". */
  subjectLabel: string;
  kind: PhiFieldKind;
  value: string;
  className?: string;
}

export function MaskedIdentifier({
  subjectId,
  subjectLabel,
  kind,
  value,
  className,
}: MaskedIdentifierProps) {
  const t = useT();
  const { canReveal, isRevealed, grantOf, requestReveal, hide } = usePhiAccess();
  const revealed = isRevealed(subjectId);
  const grant = grantOf(subjectId);
  const fieldLabel = t(FIELD_LABEL_KEY[kind]);

  const text = revealed ? value : maskPhi(kind, value);

  return (
    <span className={cn('inline-flex items-center gap-1.5', className)}>
      {/* The masked string is decorative noise to a screen reader, so the
          state is carried in text rather than left to the bullets. */}
      <span className={cn(!revealed && 'tabular-nums tracking-wide')}>
        {text}
        <span className="sr-only">
          {t(revealed ? 'adminx.phi.revealed' : 'adminx.phi.masked', { field: fieldLabel })}
        </span>
      </span>

      {!canReveal ? (
        <Tooltip content={t('adminx.phi.cannotReveal')}>
          <span className="inline-flex">
            <Lock aria-hidden="true" className="h-3.5 w-3.5 text-text-tertiary" strokeWidth={2} />
            <span className="sr-only">{t('adminx.phi.notPermitted')}</span>
          </span>
        </Tooltip>
      ) : revealed ? (
        <Tooltip
          content={
            grant
              ? t('adminx.phi.remasksAt', { time: formatExpiry(grant) })
              : t('adminx.phi.remaskNow')
          }
        >
          <button
            type="button"
            onClick={() => hide(subjectId)}
            aria-label={t('adminx.phi.hide', {
              field: fieldLabel.toLowerCase(),
              subject: subjectLabel,
            })}
            className="hit-target touch-target inline-flex rounded text-text-tertiary [--touch-x:15px] [--touch-y:15px] transition-colors duration-fast hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
          >
            <EyeOff aria-hidden="true" className="h-3.5 w-3.5" strokeWidth={2} />
          </button>
        </Tooltip>
      ) : (
        <Tooltip content={t('adminx.phi.revealHint')}>
          <button
            type="button"
            onClick={() => requestReveal(subjectId, subjectLabel)}
            aria-label={t('adminx.phi.reveal', {
              field: fieldLabel.toLowerCase(),
              subject: subjectLabel,
            })}
            className="hit-target touch-target inline-flex rounded text-text-tertiary [--touch-x:15px] [--touch-y:15px] transition-colors duration-fast hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
          >
            <Eye aria-hidden="true" className="h-3.5 w-3.5" strokeWidth={2} />
          </button>
        </Tooltip>
      )}
    </span>
  );
}
