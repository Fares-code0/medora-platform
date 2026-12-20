import {
  CustomizeDashboardDrawer as Drawer,
  type CustomizeDashboardDrawerProps as SharedProps,
} from '@/components/patterns';

import {
  DASHBOARD_WIDGET_GROUPS,
  DASHBOARD_WIDGETS,
  type DashboardWidgetGroup,
  type DashboardWidgetId,
} from '../model/widgets';

/**
 * Customize, over the doctor's catalogue. The drawer itself — arrange,
 * add and remove over a draft, applied only on Done — is the shared one
 * (`components/patterns/dashboard/CustomizeDashboardDrawer`), which records
 * why it is built that way.
 */
type CustomizeDashboardDrawerProps = Omit<
  SharedProps<DashboardWidgetId, DashboardWidgetGroup>,
  'widgets' | 'groups'
>;

export function CustomizeDashboardDrawer(props: CustomizeDashboardDrawerProps) {
  return <Drawer {...props} widgets={DASHBOARD_WIDGETS} groups={DASHBOARD_WIDGET_GROUPS} />;
}
