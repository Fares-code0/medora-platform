import { Languages, LayoutGrid, Monitor, Moon, Palette, Sun, Type } from 'lucide-react';

import { useInterfaceSettings, useTheme } from '@/app/providers';
import { LocaleSwitcher, useT, type MessageKey } from '@/i18n';

import { OptionCards } from '../components/OptionCards';
import { SettingsCard } from '../components/SettingsCard';

/**
 * Appearance section — theme, primary-color preview, density, font size, and
 * language. Everything applies live (Stripe/Linear appearance UX): theme via
 * ThemeProvider, density + font size via InterfaceSettingsProvider (reflected
 * onto <html>), language via LocaleProvider (which sets <html lang>/dir for
 * RTL support). No save bar — the preview IS the confirmation.
 */

const FONT_SCALE_PRESET = { small: 90, default: 100, large: 115 } as const;

function fontPresetOf(scale: number): 'small' | 'default' | 'large' {
  if (scale <= 95) return 'small';
  if (scale >= 110) return 'large';
  return 'default';
}

const COLOR_SWATCHES: readonly { labelKey: MessageKey; className: string }[] = [
  { labelKey: 'settings.appearance.color.primary', className: 'bg-primary' },
  { labelKey: 'settings.appearance.color.secondary', className: 'bg-secondary' },
  { labelKey: 'settings.appearance.color.accent', className: 'bg-accent' },
  { labelKey: 'settings.appearance.color.success', className: 'bg-success' },
  { labelKey: 'settings.appearance.color.warning', className: 'bg-warning' },
  { labelKey: 'settings.appearance.color.error', className: 'bg-error' },
];

export function AppearanceSection() {
  const { theme, setTheme } = useTheme();
  const { settings, update } = useInterfaceSettings();
  const t = useT();

  return (
    <div className="flex flex-col gap-5">
      <SettingsCard
        title={t('settings.appearance.theme')}
        description={t('settings.appearance.themeBody')}
        icon={Palette}
      >
        <OptionCards
          label={t('settings.appearance.theme')}
          value={theme}
          onChange={setTheme}
          options={[
            {
              value: 'light',
              label: t('settings.appearance.light'),
              icon: Sun,
              description: t('settings.appearance.lightBody'),
            },
            {
              value: 'dark',
              label: t('settings.appearance.dark'),
              icon: Moon,
              description: t('settings.appearance.darkBody'),
            },
            {
              value: 'system',
              label: t('settings.appearance.system'),
              icon: Monitor,
              description: t('settings.appearance.systemBody'),
            },
          ]}
        />
      </SettingsCard>

      <SettingsCard
        title={t('settings.appearance.colors')}
        description={t('settings.appearance.colorsBody')}
        icon={Palette}
      >
        <div className="flex flex-wrap gap-4">
          {COLOR_SWATCHES.map((swatch) => (
            <div key={swatch.labelKey} className="flex flex-col items-center gap-1.5">
              <span
                aria-hidden="true"
                // Ring, not border: a border would paint over 1px of the
                // swatch on every side, and the swatch IS the content. The
                // hairline matters most on the palest swatches, which would
                // otherwise have no edge against the panel.
                className={`h-10 w-10 rounded-surface ring-1 ring-border ${swatch.className}`}
              />
              <span className="text-caption text-text-tertiary">{t(swatch.labelKey)}</span>
            </div>
          ))}
        </div>
      </SettingsCard>

      <SettingsCard
        title={t('settings.appearance.density')}
        description={t('settings.appearance.densityBody')}
        icon={LayoutGrid}
      >
        <OptionCards
          label={t('settings.appearance.density')}
          columns={2}
          value={settings.density}
          onChange={(density) => update({ density })}
          options={[
            {
              value: 'comfortable',
              label: t('settings.appearance.comfortable'),
              description: t('settings.appearance.comfortableBody'),
            },
            {
              value: 'compact',
              label: t('settings.appearance.compact'),
              description: t('settings.appearance.compactBody'),
            },
          ]}
        />
      </SettingsCard>

      <SettingsCard
        title={t('settings.appearance.fontSize')}
        description={t('settings.appearance.fontSizeBody')}
        icon={Type}
      >
        <OptionCards
          label={t('settings.appearance.fontSize')}
          value={fontPresetOf(settings.textScale)}
          onChange={(preset) => update({ textScale: FONT_SCALE_PRESET[preset] })}
          options={[
            {
              value: 'small',
              label: t('settings.appearance.small'),
              description: t('settings.appearance.smallBody'),
            },
            {
              value: 'default',
              label: t('settings.appearance.default'),
              description: t('settings.appearance.defaultBody'),
            },
            {
              value: 'large',
              label: t('settings.appearance.large'),
              description: t('settings.appearance.largeBody'),
            },
          ]}
        />
      </SettingsCard>

      <SettingsCard
        title={t('locale.label')}
        description={t('settings.appearance.languageBody')}
        icon={Languages}
      >
        {/*
          One switcher, shared with the login screen (F-19). The old copy
          here appended " (RTL)" to Arabic — a label a reader of Arabic does
          not need and cannot read as English. Direction is visible the
          instant it is chosen, which is the better disclosure.
        */}
        <LocaleSwitcher className="max-w-xs" />
      </SettingsCard>
    </div>
  );
}
