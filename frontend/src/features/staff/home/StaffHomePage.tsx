import {
  Armchair,
  CalendarCheck,
  CalendarClock,
  FlaskConical,
  LayoutDashboard,
  ListOrdered,
  Settings,
  Users,
  type LucideIcon,
} from 'lucide-react';

import { useAuth, useCan } from '@/app/providers';
import { ContentHeader, PageContainer, PageSections } from '@/components/layout';
import { Card, LinkButton } from '@/components/ui';
import { isolate, useT, type MessageKey } from '@/i18n';
import { routes } from '@/routes';
import type { Permission } from '@/types/auth';

/**
 * A staff workspace's home (DEC-006a): what this role can do here today, and
 * — said as plainly — what it cannot yet, because the server does not serve
 * it to the role. Nothing unavailable is drawn as a link or a button; it is a
 * sentence, so nobody presses something that was never going to work.
 *
 * The lists are data, one entry per role, so the three homes cannot drift
 * into three designs.
 */

export type StaffRole = 'reception' | 'laboratory' | 'pharmacy';

interface Destination {
  readonly titleKey: MessageKey;
  readonly descriptionKey: MessageKey;
  /** The card's button, one whole label per destination ("Open the test catalogue"). */
  readonly openKey: MessageKey;
  readonly href: string;
  readonly icon: LucideIcon;
  /** The capability the sidebar item for this destination requires; none for always-open ones. */
  readonly permission?: Permission;
}

interface StaffHome {
  readonly titleKey: MessageKey;
  readonly available: readonly Destination[];
  readonly unavailable: readonly {
    readonly titleKey: MessageKey;
    readonly descriptionKey: MessageKey;
  }[];
}

const SHARED_TAIL = (settings: string, patients: string): readonly Destination[] => [
  {
    titleKey: 'route.patientDirectory',
    descriptionKey: 'staffHome.directory.description',
    openKey: 'staffHome.directory.open',
    href: patients,
    icon: Users,
    permission: 'patients.view',
  },
  {
    titleKey: 'staffHome.account.title',
    descriptionKey: 'staffHome.account.description',
    openKey: 'staffHome.account.open',
    href: settings,
    icon: Settings,
  },
];

const HOMES: { readonly [R in StaffRole]: StaffHome } = {
  reception: {
    titleKey: 'staffHome.title.reception',
    available: [
      {
        titleKey: 'staffHome.oversight.title',
        descriptionKey: 'staffHome.oversight.description',
        openKey: 'staffHome.oversight.open',
        href: routes.reception.appointments,
        icon: CalendarCheck,
        permission: 'appointments.reassign',
      },
      {
        titleKey: 'route.rescheduleRequests',
        descriptionKey: 'staffHome.reschedule.description',
        openKey: 'staffHome.reschedule.open',
        href: routes.reception.rescheduleRequests,
        icon: CalendarClock,
        permission: 'appointments.manageOwn',
      },
      {
        titleKey: 'nav.queue',
        descriptionKey: 'staffHome.queue.description',
        openKey: 'staffHome.queue.open',
        href: routes.reception.queue,
        icon: ListOrdered,
      },
      {
        titleKey: 'nav.waitingRoom',
        descriptionKey: 'staffHome.waitingRoom.description',
        openKey: 'staffHome.waitingRoom.open',
        href: routes.reception.waitingRoom,
        icon: Armchair,
      },
      ...SHARED_TAIL(routes.reception.settings(), routes.reception.patients),
    ],
    unavailable: [
      {
        titleKey: 'staffHome.booking.title',
        descriptionKey: 'staffHome.booking.description',
      },
      {
        titleKey: 'staffHome.checkIn.title',
        descriptionKey: 'staffHome.checkIn.description',
      },
    ],
  },
  laboratory: {
    titleKey: 'staffHome.title.laboratory',
    available: [
      {
        titleKey: 'nav.testCatalogue',
        descriptionKey: 'staffHome.catalogue.description',
        openKey: 'staffHome.catalogue.open',
        href: routes.laboratory.catalogue,
        icon: FlaskConical,
        permission: 'labs.review',
      },
      ...SHARED_TAIL(routes.laboratory.settings(), routes.laboratory.patients),
    ],
    unavailable: [
      {
        titleKey: 'staffHome.labOrders.title',
        descriptionKey: 'staffHome.labOrders.description',
      },
    ],
  },
  pharmacy: {
    titleKey: 'staffHome.title.pharmacy',
    available: [...SHARED_TAIL(routes.pharmacy.settings(), routes.pharmacy.patients)],
    unavailable: [
      {
        titleKey: 'staffHome.prescriptions.title',
        descriptionKey: 'staffHome.prescriptions.description',
      },
    ],
  },
};

export function StaffHomePage({ role }: { role: StaffRole }) {
  const t = useT();
  const { user } = useAuth();
  const can = useCan();
  const home = HOMES[role];
  // The same capability filter as the sidebar: a revoked grant removes the card.
  const available = home.available.filter(
    (destination) => destination.permission === undefined || can(destination.permission),
  );

  return (
    <PageContainer width="xl">
      <PageSections>
        <ContentHeader
          title={t(home.titleKey)}
          caption={
            user === null ? undefined : t('staffHome.signedInAs', { name: isolate(user.name) })
          }
          icon={LayoutDashboard}
        />

        <section aria-labelledby="staff-available">
          <h2 id="staff-available" className="mb-3 text-h5 text-text-primary">
            {t('staffHome.availableHeading')}
          </h2>
          <ul className="grid grid-cols-1 gap-4 md:grid-cols-2">
            {available.map((destination) => {
              const Icon = destination.icon;
              return (
                <li key={destination.href}>
                  <Card padding="compact" className="h-full">
                    <div className="flex h-full flex-col gap-3">
                      <div className="flex items-center gap-2">
                        <Icon aria-hidden="true" className="h-4 w-4 text-text-secondary" />
                        <h3 className="text-body-sm font-semibold text-text-primary">
                          {t(destination.titleKey)}
                        </h3>
                      </div>
                      <p className="flex-1 text-body-sm text-text-secondary">
                        {t(destination.descriptionKey)}
                      </p>
                      <div>
                        <LinkButton href={destination.href} variant="secondary" size="sm">
                          {t(destination.openKey)}
                        </LinkButton>
                      </div>
                    </div>
                  </Card>
                </li>
              );
            })}
          </ul>
        </section>

        <section aria-labelledby="staff-unavailable">
          <h2 id="staff-unavailable" className="mb-3 text-h5 text-text-primary">
            {t('dashboard.notAvailableYet')}
          </h2>
          <Card padding="compact">
            <ul className="flex flex-col divide-y divide-border">
              {home.unavailable.map((item) => (
                <li key={item.titleKey} className="py-3 first:pt-0 last:pb-0">
                  <p className="text-body-sm font-medium text-text-primary">{t(item.titleKey)}</p>
                  <p className="mt-0.5 text-body-sm text-text-secondary">
                    {t(item.descriptionKey)}
                  </p>
                </li>
              ))}
            </ul>
          </Card>
        </section>
      </PageSections>
    </PageContainer>
  );
}
