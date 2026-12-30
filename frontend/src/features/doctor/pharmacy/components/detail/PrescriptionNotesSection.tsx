import { useState } from 'react';

import { MessageSquarePlus } from 'lucide-react';

import { failureTitle, writeFailure } from '@/api/write-refusal';
import { useDoctorProfile, useToast } from '@/app/providers';
import { Alert } from '@/components/feedback';
import { Button, Textarea } from '@/components/ui';
import { useT } from '@/i18n';
import { formatDate, formatTime } from '@/utils/dates';

import { useAddPrescriptionNoteMutation } from '../../api/usePrescriptionMutations';
import { PRESCRIPTION_NOTE_MAX } from '../../model/prescription-service';
import type { Prescription } from '../../model/types';

import { EmptySectionNote, PharmacySectionCard } from './PharmacySectionCard';

/**
 * Notes — prescriber and pharmacist notes attached to the prescription, and
 * the composer that appends one (API §7.10).
 *
 * Append-only by construction: the port has no edit or delete, so a note is
 * corrected by writing another one under your own name. The write is
 * pessimistic — the note joins the list from the server's answer, and a
 * failure keeps the text in the composer with the reason beside it.
 */
export function PrescriptionNotesSection({ prescription }: { prescription: Prescription }) {
  const t = useT();
  const { toast } = useToast();
  const { profile } = useDoctorProfile();
  const addNote = useAddPrescriptionNoteMutation();
  const [composing, setComposing] = useState(false);
  const [body, setBody] = useState('');

  const trimmed = body.trim();
  const close = () => {
    setComposing(false);
    setBody('');
    addNote.reset();
  };

  const save = () => {
    // Enter can submit again before the button shows it is busy, and a note
    // cannot be removed.
    if (trimmed === '' || addNote.isPending) return;
    addNote.mutate(
      { prescriptionId: prescription.id, body: trimmed, author: profile.fullName || 'Doctor' },
      {
        onSuccess: () => {
          close();
          toast({ variant: 'success', title: t('rx.timeline.noteAdded') });
        },
      },
    );
  };

  return (
    <PharmacySectionCard
      title={t('pharmacy.notes.title')}
      actions={
        composing ? null : (
          <Button
            variant="ghost"
            size="sm"
            leadingIcon={MessageSquarePlus}
            onClick={() => setComposing(true)}
          >
            {t('pharmacy.notes.add')}
          </Button>
        )
      }
    >
      {prescription.notes.length === 0 && !composing ? (
        <EmptySectionNote>{t('pharmacy.notes.empty')}</EmptySectionNote>
      ) : (
        <ul className="flex flex-col divide-y divide-border">
          {prescription.notes.map((note) => (
            <li key={note.id} className="py-3 first:pt-0 last:pb-0">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-body-sm font-medium text-text-primary">{note.author}</p>
                <p className="text-caption text-text-tertiary tabular-nums">
                  {formatDate(note.authoredAt)} · {formatTime(note.authoredAt)}
                </p>
              </div>
              <p className="mt-1 whitespace-pre-line text-body-sm text-text-secondary">
                {note.body}
              </p>
            </li>
          ))}
        </ul>
      )}

      {composing ? (
        <form
          className="mt-4 flex flex-col gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            save();
          }}
        >
          <Textarea
            label={t('pharmacy.notes.new')}
            rows={3}
            maxLength={PRESCRIPTION_NOTE_MAX}
            showCount
            autoFocus
            value={body}
            onChange={(event) => setBody(event.target.value)}
            helperText={t('pharmacy.notes.hint')}
            disabled={addNote.isPending}
          />
          {addNote.isError ? (
            <Alert variant="error" title={failureTitle(addNote.error, t('pharmacy.notes.failed'))}>
              {writeFailure(addNote.error, t('pharmacy.notes.failedBody'))}
            </Alert>
          ) : null}
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="ghost" onClick={close} disabled={addNote.isPending}>
              {t('ui.cancel')}
            </Button>
            <Button type="submit" disabled={trimmed === ''} loading={addNote.isPending}>
              {t('pharmacy.notes.save')}
            </Button>
          </div>
        </form>
      ) : null}
    </PharmacySectionCard>
  );
}
