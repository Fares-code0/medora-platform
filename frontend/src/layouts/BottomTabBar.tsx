import { Menu } from 'lucide-react';
import { useLocation } from 'react-router-dom';

import { useCan } from '@/app/providers';
import { CountBadge } from '@/components/ui';
import { useT } from '@/i18n';
import { cn } from '@/utils/cn';

import { isItemActive } from './active-item';
import { useShowAiEntry } from './ai-entry';
import { AiSphereButton } from './AiSphereButton';
import { useShellBadges } from './badge-context';
import { bottomTabLabelKey, type NavigationConfig, type NavigationItem } from './navigation';

/**
 * BottomTabBar — <md navigation (UX §5.1): up to 4 role-configured slots
 * plus "More", which opens the overlay drawer with the full menu. Targets
 * are ≥44px (UX §5.3); active tab uses primary + aria-current.
 *
 * Drawn as a floating glass frame (`.medora-glass-frame`, AiSphere.css)
 * inside a dock that keeps it off the screen edges. In the doctor shell, when
 * the AI entry is offered (`useShowAiEntry`, the navbar launcher's own gate),
 * the Medora AI sphere floats over the frame's top edge at the inline-end
 * corner; the dock reserves the room it rises into, and the frame's top
 * padding the part it dips into, so it covers neither page content nor a tab.
 */
export interface BottomTabBarProps {
  config: NavigationConfig;
  onMore: () => void;
}

function tabClasses(active: boolean): string {
  return cn(
    // No inline padding: a fifth of a 360px bar is ~69px, and the label needs
    // all of it (French "d’ensemble" alone is ~65px at the 12px touch size).
    // min-w-[min-content]: never narrower than its longest word. The tabs are
    // equal while they all fit; large text first shares the room out by need,
    // then the bar takes a second row (`flex-wrap`) and no word is split.
    // min-h-12 keeps every target ≥44px tall. justify-start, not center: when
    // one label wraps to two lines the bar grows, and centred content would
    // lift that tab's icon above its neighbours'. Top-aligned, every icon sits
    // at the same py-1.5 offset and the labels hang below it.
    'relative flex min-h-12 min-w-[min-content] flex-1 flex-col items-center justify-start gap-0.5 rounded-surface px-0 py-1.5',
    'text-caption font-medium transition-colors duration-fast ease-out',
    active ? 'text-primary' : 'text-text-tertiary hover:text-text-primary',
  );
}

/** 20px, up to 28px as the text grows. */
const TAB_ICON_CLASSES = 'h-[min(1.25rem,28px)] w-[min(1.25rem,28px)]';

/**
 * A label wraps to a second line rather than truncating: "Vue d’ensemble",
 * "Sistem günlükleri" and «گزارش‌های سامانه» are two words that cannot share
 * one line in a fifth of a phone. A single word too long for the tab is
 * given a short label instead (`shortLabelKey`), so the clamp is a backstop,
 * not the layout.
 *
 * The clamp's box is exactly two line boxes tall, so the line box must hold
 * the tallest script it shows: caption's 1rem leading clips the descenders
 * and marks of an Arabic or Persian system font (ي in «المواعيد», ی in
 * «بیماران»). 1.25rem gives them room in every locale.
 */
const TAB_LABEL_CLASSES = 'line-clamp-2 max-w-full break-words text-center leading-[1.25rem]';

function Tab({
  item,
  label,
  active,
  badgeCount,
}: {
  item: NavigationItem;
  label: string;
  active: boolean;
  badgeCount: number;
}) {
  const t = useT();
  const Icon = item.icon;
  return (
    <a href={item.path} aria-current={active ? 'page' : undefined} className={tabClasses(active)}>
      <span className="relative">
        {/* The icon stops growing first: the room goes to the words. */}
        <Icon aria-hidden="true" className={TAB_ICON_CLASSES} strokeWidth={active ? 2 : 1.75} />
        {badgeCount > 0 ? (
          <CountBadge
            count={badgeCount}
            aria-label={t('shell.unreadCount', { count: badgeCount })}
            className="absolute -end-2.5 -top-1.5 scale-90"
          />
        ) : null}
      </span>
      <span className={TAB_LABEL_CLASSES}>{label}</span>
    </a>
  );
}

export function BottomTabBar({ config, onMore }: BottomTabBarProps) {
  const { pathname } = useLocation();
  const can = useCan();
  const t = useT();
  const badgeCounts = useShellBadges().counts;
  const showAiSphere = useShowAiEntry(config.role);

  // Matched against EVERY nav path, not just the four tabs, so a deeper
  // section still out-specifies the area index.
  const allPaths = config.sections.flatMap((section) => section.items.map((item) => item.path));

  const items = config.sections
    .flatMap((section) => section.items)
    .filter((item) => item.isAvailable?.() !== false)
    .filter((item) => !item.requiredPermission || can(item.requiredPermission))
    .filter((item) => config.bottomTabIds.includes(item.id))
    .slice(0, 4);

  return (
    <div
      className="medora-dock z-sticky"
      data-ai-sphere={showAiSphere ? '' : undefined}
    >
      <nav
        aria-label={t('shell.primary')}
        className={cn(
          'medora-glass-frame flex flex-wrap items-stretch gap-0.5 px-0 py-1',
          // 2px at normal text. Large text needs clear space between the words,
          // as far as the phone has it to give.
          'gap-x-[max(0.125rem,min((1rem-16px)*0.75,(100vw-330px)*0.4))]',
        )}
      >
        {items.map((item) => (
          <Tab
            key={item.id}
            item={item}
            label={t(bottomTabLabelKey(item))}
            active={isItemActive(pathname, item.path, allPaths, item.end)}
            badgeCount={item.badgeSource ? badgeCounts[item.badgeSource] : 0}
          />
        ))}
        <button type="button" onClick={onMore} className={tabClasses(false)}>
          <Menu aria-hidden="true" className={TAB_ICON_CLASSES} strokeWidth={1.75} />
          <span className={TAB_LABEL_CLASSES}>{t('shell.more')}</span>
        </button>
      </nav>
      {showAiSphere ? <AiSphereButton /> : null}
    </div>
  );
}
