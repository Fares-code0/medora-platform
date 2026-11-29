import type { RouteObject } from 'react-router-dom';

import { RequirePermission } from '@/app/router/guards';
import type { RouteHandle } from '@/layouts';
import { routes } from '@/routes';

/**
 * Appointments feature routes — FRONTEND_ARCHITECTURE.md §3.4 / §5.3.
 * One lazy chunk for the book; /doctor/appointments/:appointmentId renders
 * the same page with the details drawer open (P3 deep link, UX §1.3). The
 * New Appointment page is a chunk of its own.
 */
const lazyPage = async () => {
  const { AppointmentsPage } = await import('./pages/AppointmentsPage');
  return { Component: AppointmentsPage };
};

export const appointmentsRoutes: readonly RouteObject[] = [
  {
    path: routes.doctor.appointments,
    handle: { titleKey: 'nav.appointments' } satisfies RouteHandle,
    lazy: lazyPage,
  },
  {
    /*
     * Declared before `:appointmentId` so the static segment wins the match —
     * react-router ranks static above dynamic, but the order is kept explicit
     * so a reader does not have to know that to be sure.
     */
    path: routes.doctor.bookAppointment(),
    handle: { titleKey: 'route.newAppointment' } satisfies RouteHandle,
    lazy: async () => {
      const { NewAppointmentPage } = await import('./pages/NewAppointmentPage');
      return { Component: NewAppointmentPage };
    },
  },
  {
    // Static segments, declared before `:appointmentId` for the same reason.
    path: routes.doctor.upcomingTimeOff,
    handle: { titleKey: 'route.upcomingTimeOff' } satisfies RouteHandle,
    lazy: async () => {
      const { UpcomingTimeOffPage } = await import('./pages/UpcomingTimeOffPage');
      return { Component: UpcomingTimeOffPage };
    },
  },
  {
    path: routes.doctor.blockTimeOff,
    handle: { titleKey: 'route.blockTimeOff' } satisfies RouteHandle,
    lazy: async () => {
      const { BlockTimeOffPage } = await import('./pages/BlockTimeOffPage');
      return { Component: BlockTimeOffPage };
    },
  },
  {
    /*
     * The reschedule-request queue needs `appointments.manageOwn` — the
     * capability `RescheduleRequestController` requires. The guard renders
     * 403 in place, so a direct link is refused, not merely hidden. A static
     * segment, declared before `:appointmentId` for the same reason as above.
     */
    element: <RequirePermission permission="appointments.manageOwn" />,
    children: [
      {
        path: routes.doctor.rescheduleRequests,
        handle: { titleKey: 'route.rescheduleRequests' } satisfies RouteHandle,
        lazy: async () => {
          const { RescheduleRequestsPage } = await import('./pages/RescheduleRequestsPage');
          return { Component: RescheduleRequestsPage };
        },
      },
      {
        // `PublishedSlotController` needs the same capability.
        path: routes.doctor.publishedSlots,
        handle: { titleKey: 'route.publishedSlots' } satisfies RouteHandle,
        lazy: async () => {
          const { PublishedSlotsPage } = await import('./pages/PublishedSlotsPage');
          return { Component: PublishedSlotsPage };
        },
      },
    ],
  },
  {
    path: `${routes.doctor.appointments}/:appointmentId`,
    handle: { titleKey: 'route.appointment' } satisfies RouteHandle,
    lazy: lazyPage,
  },
];
