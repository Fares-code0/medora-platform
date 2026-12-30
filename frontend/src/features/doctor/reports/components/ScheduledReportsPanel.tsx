import { useState } from 'react';

import { CalendarClock, CheckCircle2, Pause, Play, Plus, Trash2, XCircle } from 'lucide-react';

import { writeRefusal } from '@/api/write-refusal';
import { useAuth, useToast } from '@/app/providers';
import { Stack } from '@/components/layout';
import { Badge, Button, IconButton, Input, Modal, Select, Textarea } from '@/components/ui';
import { useT, type MessageKey } from '@/i18n';

import {
  useCreateScheduleMutation,
  useDeleteScheduleMutation,
  useToggleScheduleStatusMutation,
} from '../api/useReportsQueries';
import { formatDateTime } from '../model/format';
import type { ScheduleInput } from '../model/reports-service';
import {
  EXPORT_FORMATS,
  REPORT_CATEGORIES,
  type ReportCategory,
  type ScheduleFrequency,
  type ScheduledReport,
} from '../model/types';
import { reportsService } from '../service';

/**
 * Scheduled reports — automated delivery (daily/weekly/monthly) to a list of
 * recipients, with status, next-run, and a short send history. Create,
 * pause/resume, and delete are wired to the mock service. All frontend-only;
 * no email is actually sent.
 */

const FREQUENCY_LABEL_KEY: Record<ScheduleFrequency, MessageKey> = {
  daily: 'reports.schedule.daily',
  weekly: 'reports.schedule.weekly',
  monthly: 'reports.schedule.monthly',
};

export function ScheduledReportsPanel({ scheduled }: { scheduled: readonly ScheduledReport[] }) {
  const { toast } = useToast();
  const t = useT();
  const toggleStatus = useToggleScheduleStatusMutation();
  const deleteSchedule = useDeleteScheduleMutation();
  const [dialogOpen, setDialogOpen] = useState(false);
  const delivered = reportsService.capabilities.scheduleDelivery;
  const failed = (title: MessageKey) => (error: Error) =>
    toast({
      variant: 'error',
      title: t(title),
      description: writeRefusal(error) ?? t('reports.nothingChanged'),
    });

  return (
    <div className="rounded-surface border border-border bg-surface p-4">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span
            aria-hidden="true"
            className="flex h-7 w-7 items-center justify-center rounded-surface bg-info-subtle text-info"
          >
            <CalendarClock className="h-4 w-4" strokeWidth={1.75} />
          </span>
          <h3 className="text-h5 font-semibold text-text-primary">
            {t('reports.schedule.title')}
          </h3>
        </div>
        <Button
          variant="secondary"
          size="sm"
          leadingIcon={Plus}
          onClick={() => setDialogOpen(true)}
        >
          {t('reports.schedule.new')}
        </Button>
      </div>

      {delivered ? null : (
        <p className="mb-3 rounded-surface bg-surface-sunken p-3 text-body-sm text-text-secondary">
          {t('reports.schedule.notDelivered')}
        </p>
      )}

      {scheduled.length === 0 ? (
        <p className="text-body-sm text-text-secondary">
          {delivered
            ? t('reports.schedule.emptyDelivered')
            : t('reports.schedule.empty')}
        </p>
      ) : (
        <ul className="flex flex-col divide-y divide-border">
          {scheduled.map((schedule) => {
            const format = EXPORT_FORMATS.find((f) => f.id === schedule.format);
            const lastRun = schedule.history[0];
            return (
              <li key={schedule.id} className="flex items-start gap-3 py-3 first:pt-0 last:pb-0">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-body-sm font-medium text-text-primary">
                      {schedule.name}
                    </span>
                    <Badge variant={schedule.status === 'active' ? 'success' : 'neutral'} dot>
                      {t(
                        schedule.status === 'active'
                          ? 'reports.schedule.active'
                          : 'reports.schedule.paused',
                      )}
                    </Badge>
                  </div>
                  <p className="mt-0.5 text-caption text-text-tertiary">
                    {[
                      t(FREQUENCY_LABEL_KEY[schedule.frequency]),
                      format ? t(format.labelKey) : schedule.format,
                      t('reports.schedule.recipientCount', { count: schedule.recipients.length }),
                    ].join(' · ')}
                  </p>
                  <p className="mt-0.5 text-caption text-text-tertiary">
                    {t(delivered ? 'reports.schedule.nextRun' : 'reports.schedule.dueNotSent', {
                      when: formatDateTime(schedule.nextRunAt),
                    })}
                  </p>
                  {lastRun ? (
                    <p className="mt-1 flex items-center gap-1 text-caption text-text-tertiary">
                      {lastRun.status === 'sent' ? (
                        <CheckCircle2
                          className="h-3 w-3 text-success"
                          strokeWidth={2}
                          aria-hidden="true"
                        />
                      ) : (
                        <XCircle
                          className="h-3 w-3 text-error"
                          strokeWidth={2}
                          aria-hidden="true"
                        />
                      )}
                      {t(
                        lastRun.status === 'sent'
                          ? 'reports.schedule.lastSent'
                          : 'reports.schedule.lastFailed',
                        { when: formatDateTime(lastRun.at) },
                      )}
                    </p>
                  ) : null}
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <IconButton
                    icon={schedule.status === 'active' ? Pause : Play}
                    aria-label={t(
                      schedule.status === 'active'
                        ? 'reports.schedule.pause'
                        : 'reports.schedule.resume',
                    )}
                    size="sm"
                    onClick={() =>
                      toggleStatus.mutate(schedule.id, {
                        onError: failed('reports.schedule.changeFailed'),
                      })
                    }
                  />
                  <IconButton
                    icon={Trash2}
                    aria-label={t('reports.schedule.delete')}
                    size="sm"
                    onClick={() =>
                      deleteSchedule.mutate(schedule.id, {
                        onSuccess: () =>
                          toast({ variant: 'success', title: t('reports.schedule.deleted') }),
                        onError: failed('reports.schedule.deleteFailed'),
                      })
                    }
                  />
                </div>
              </li>
            );
          })}
        </ul>
      )}

      <ScheduleDialog
        open={dialogOpen}
        onClose={() => setDialogOpen(false)}
        onCreated={() => {
          setDialogOpen(false);
          toast({ variant: 'success', title: t('reports.schedule.created') });
        }}
      />
    </div>
  );
}

function ScheduleDialog({
  open,
  onClose,
  onCreated,
}: {
  open: boolean;
  onClose: () => void;
  onCreated: () => void;
}) {
  const createMutation = useCreateScheduleMutation();
  const { toast } = useToast();
  const t = useT();
  const { user } = useAuth();
  // The signed-in doctor's own address — never a seeded one.
  const ownEmail = user?.email ?? '';
  const delivered = reportsService.capabilities.scheduleDelivery;
  const [name, setName] = useState('');
  const [category, setCategory] = useState<ReportCategory>('overview');
  const [frequency, setFrequency] = useState<ScheduleFrequency>('weekly');
  const [format, setFormat] = useState<ScheduleInput['format']>('pdf');
  const [recipients, setRecipients] = useState(ownEmail);

  const emails = recipients
    .split(/[\n,]/)
    .map((value) => value.trim())
    .filter((value) => value.length > 0);
  const valid = name.trim().length > 0 && emails.length > 0;

  const submit = () => {
    if (!valid) return;
    createMutation.mutate(
      { name: name.trim(), category, frequency, format, recipients: emails },
      {
        onSuccess: () => {
          setName('');
          setRecipients(ownEmail);
          onCreated();
        },
        onError: () =>
          toast({
            variant: 'error',
            title: t('reports.schedule.createFailed'),
            description: t('reports.schedule.createFailedBody'),
          }),
      },
    );
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t('reports.schedule.dialogTitle')}
      description={
        delivered
          ? t('reports.schedule.dialogDelivered')
          : t('reports.schedule.dialogStored')
      }
      size="md"
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={createMutation.isPending}>
            {t('ui.cancel')}
          </Button>
          <Button onClick={submit} disabled={!valid} loading={createMutation.isPending}>
            {t('reports.schedule.create')}
          </Button>
        </>
      }
    >
      <Stack gap={4}>
        <Input
          label={t('reports.saved.name')}
          value={name}
          onChange={(event) => setName(event.target.value)}
          placeholder={t('reports.schedule.namePlaceholder')}
        />
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Select
            label={t('reports.schedule.category')}
            value={category}
            onChange={(value) => setCategory(value as ReportCategory)}
            options={REPORT_CATEGORIES.map((c) => ({ value: c.id, label: t(c.labelKey) }))}
          />
          <Select
            label={t('reports.schedule.frequency')}
            value={frequency}
            onChange={(value) => setFrequency(value as ScheduleFrequency)}
            options={[
              { value: 'daily', label: t('reports.schedule.daily') },
              { value: 'weekly', label: t('reports.schedule.weekly') },
              { value: 'monthly', label: t('reports.schedule.monthly') },
            ]}
          />
        </div>
        <Select
          label={t('reports.schedule.format')}
          value={format}
          onChange={(value) => setFormat(value as ScheduleInput['format'])}
          options={EXPORT_FORMATS.filter((f) => f.id !== 'print').map((f) => ({
            value: f.id,
            label: t(f.labelKey),
          }))}
        />
        <Textarea
          label={t('reports.schedule.recipients')}
          value={recipients}
          onChange={(event) => setRecipients(event.target.value)}
          rows={2}
          helperText={t('reports.schedule.recipientsHelp')}
        />
      </Stack>
    </Modal>
  );
}
