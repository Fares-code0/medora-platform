import {
  CalendarClock,
  FlaskConical,
  LayoutDashboard,
  MessagesSquare,
  Save,
  Users,
} from 'lucide-react';

import { useToast } from '@/app/providers';
import { Select, Switch } from '@/components/ui';
import { useT } from '@/i18n';

import { useSaveWorkflowMutation } from '../api/useSettingsQueries';
import { OptionCards } from '../components/OptionCards';
import { SettingsCard } from '../components/SettingsCard';
import { SettingsRow } from '../components/SettingsRow';
import { StickySaveBar } from '../components/StickySaveBar';
import { useEditableSection } from '../hooks/useEditableSection';
import type {
  DateFormat,
  LandingPage,
  PatientTab,
  RecordsTab,
  SettingsDocument,
  TimeFormat,
  WorkflowPreferences,
} from '../model/types';

/**
 * Preferences section — workflow defaults (landing page, default tabs,
 * date/time formats, timezone, draft autosave) behind the sticky save bar.
 * The landing-page choice is honored by the app's root redirect so it's a
 * real preference, not decoration.
 */

const TIMEZONES: readonly string[] = [
  'America/New_York',
  'America/Chicago',
  'America/Denver',
  'America/Los_Angeles',
  'Europe/London',
  'Europe/Berlin',
  'Asia/Dubai',
  'Asia/Singapore',
  'Australia/Sydney',
  'UTC',
];

const DATE_FORMATS: readonly DateFormat[] = ['MM/DD/YYYY', 'DD/MM/YYYY', 'YYYY-MM-DD'];

export function PreferencesSection({ document }: { document: SettingsDocument }) {
  const t = useT();
  const { toast } = useToast();
  const saveWorkflow = useSaveWorkflowMutation();
  const { draft, patch, dirty, reset } = useEditableSection<WorkflowPreferences>(document.workflow);

  const save = () => {
    saveWorkflow.mutate(draft, {
      onSuccess: () => toast({ variant: 'success', title: t('settings.preferences.saved') }),
      onError: () =>
        toast({
          variant: 'error',
          title: t('settings.couldNotSave'),
          description: t('settings.tryAgain'),
        }),
    });
  };

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        save();
      }}
      className="flex flex-col gap-5"
    >
      <SettingsCard
        title={t('settings.preferences.landing')}
        description={t('settings.preferences.landingBody')}
        icon={LayoutDashboard}
      >
        <OptionCards
          label={t('settings.preferences.landing')}
          value={draft.landingPage}
          onChange={(landingPage: LandingPage) => patch({ landingPage })}
          options={[
            { value: 'overview', label: t('dashboard.label'), icon: LayoutDashboard },
            { value: 'patients', label: t('nav.patients'), icon: Users },
            { value: 'appointments', label: t('nav.appointments'), icon: CalendarClock },
            { value: 'labs', label: t('nav.labs'), icon: FlaskConical },
            { value: 'messages', label: t('nav.messages'), icon: MessagesSquare },
          ]}
        />
      </SettingsCard>

      <SettingsCard
        title={t('settings.preferences.defaults')}
        description={t('settings.preferences.defaultsBody')}
        icon={Save}
      >
        <div className="flex flex-col gap-4">
          <SettingsRow
            title={t('settings.preferences.patientTab')}
            description={t('settings.preferences.patientTabBody')}
            control={
              <Select
                aria-label={t('settings.preferences.patientTab')}
                containerClassName="w-52"
                value={draft.defaultPatientTab}
                onChange={(value) => patch({ defaultPatientTab: value as PatientTab })}
                options={[
                  { value: 'summary', label: t('admin.audit.col.summary') },
                  { value: 'records', label: t('settings.preferences.records') },
                  { value: 'labs', label: t('nav.labs') },
                  { value: 'prescriptions', label: t('nav.pharmacyAll') },
                ]}
              />
            }
          />
          <SettingsRow
            title={t('settings.preferences.recordsTab')}
            description={t('settings.preferences.recordsTabBody')}
            control={
              <Select
                aria-label={t('settings.preferences.recordsTab')}
                containerClassName="w-52"
                value={draft.defaultRecordsTab}
                onChange={(value) => patch({ defaultRecordsTab: value as RecordsTab })}
                options={[
                  { value: 'all', label: t('settings.preferences.allRecords') },
                  { value: 'recent', label: t('settings.preferences.recent') },
                  { value: 'critical', label: t('settings.preferences.critical') },
                ]}
              />
            }
          />
          <SettingsRow
            title={t('settings.preferences.autoSave')}
            description={t('settings.preferences.autoSaveBody')}
            control={
              <Switch
                aria-label={t('settings.preferences.autoSave')}
                checked={draft.autoSaveDrafts}
                onCheckedChange={(checked) => patch({ autoSaveDrafts: checked })}
              />
            }
          />
        </div>
      </SettingsCard>

      <SettingsCard
        title={t('settings.preferences.dateTime')}
        description={t('settings.preferences.dateTimeBody')}
        icon={CalendarClock}
      >
        <div className="flex flex-col gap-4">
          <SettingsRow
            title={t('settings.preferences.dateFormat')}
            control={
              <Select
                aria-label={t('settings.preferences.dateFormat')}
                containerClassName="w-52"
                value={draft.dateFormat}
                onChange={(value) => patch({ dateFormat: value as DateFormat })}
                options={DATE_FORMATS.map((format) => ({ value: format, label: format }))}
              />
            }
          />
          <SettingsRow
            title={t('settings.preferences.timeFormat')}
            control={
              <Select
                aria-label={t('settings.preferences.timeFormat')}
                containerClassName="w-52"
                value={draft.timeFormat}
                onChange={(value) => patch({ timeFormat: value as TimeFormat })}
                options={[
                  { value: '12h', label: t('settings.preferences.time12') },
                  { value: '24h', label: t('settings.preferences.time24') },
                ]}
              />
            }
          />
          <SettingsRow
            title={t('settings.preferences.timezone')}
            control={
              <Select
                aria-label={t('settings.preferences.timezone')}
                containerClassName="w-52"
                value={draft.timezone}
                onChange={(value) => patch({ timezone: value })}
                options={TIMEZONES.map((zone) => ({ value: zone, label: zone.replace('_', ' ') }))}
              />
            }
          />
        </div>
      </SettingsCard>

      <StickySaveBar
        visible={dirty}
        saving={saveWorkflow.isPending}
        onSave={save}
        onCancel={reset}
      />
    </form>
  );
}
