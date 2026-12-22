import { useMemo } from 'react';

import { useCan } from '@/app/providers';
import { Alert } from '@/components/feedback';
import { ContentHeader, PageContainer, PageSections } from '@/components/layout';
import {
  CustomizeDashboardButton,
  CustomizeDashboardDrawer,
  DashboardEmptyState,
  DashboardWidgetGrid,
} from '@/components/patterns';
import { useDashboardEditor } from '@/hooks/useDashboardEditor';
import { useDashboardWidgetSelection } from '@/hooks/useDashboardWidgetSelection';
import { isolate, useT } from '@/i18n';

import { useScopedHospital } from '../api/queries';
import {
  DEFAULT_HOSPITAL_WIDGET_IDS,
  HOSPITAL_WIDGET_GROUPS,
  HOSPITAL_WIDGETS,
  getHospitalWidget,
  isHospitalWidgetId,
  type HospitalWidgetId,
} from '../model/widgets';

/**
 * The Hospital Admin landing page (#120) — a dashboard the administrator
 * composes, on the same widget system as the Doctor and Admin Overviews.
 *
 * It names the hospital this administrator is confined to — the session's
 * `adminScope.hospital`, which the server enforces — and says plainly that
 * nothing here reaches another hospital. The profile widget is read-only:
 * editing a hospital's name, legal name or status is platform-tier on the API.
 *
 * Every figure is the server's (`totalItems` of a one-row page), not a count
 * of rows the client happens to hold (`model/widgets.ts`). A widget whose
 * endpoint needs a capability the user lacks is neither offered nor shown;
 * with none left, the page explains the missing capability and asks nothing
 * of the API.
 */
function titleOf(id: HospitalWidgetId): string {
  return getHospitalWidget(id).title;
}

export function HospitalAdminHomePage() {
  const t = useT();
  const can = useCan();
  const hospital = useScopedHospital();
  const canManage = can('settings.manageSystem');

  const selection = useDashboardWidgetSelection(
    'hospitalAdminDashboardWidgets',
    isHospitalWidgetId,
    DEFAULT_HOSPITAL_WIDGET_IDS,
  );
  const editor = useDashboardEditor(selection, titleOf);

  const permitted = useMemo(
    () =>
      HOSPITAL_WIDGETS.filter(
        (widget) => widget.requiredPermission === undefined || can(widget.requiredPermission),
      ),
    [can],
  );
  const permittedIds = new Set(permitted.map((widget) => widget.id));
  const visibleIds = selection.activeIds.filter((id) => permittedIds.has(id));
  const isEmpty = visibleIds.length === 0;

  return (
    <PageContainer width="xl">
      <PageSections>
        <ContentHeader
          title={hospital === null ? t('hospitalAdmin.nav.overview') : hospital.name}
          caption={t('hospitalAdmin.home.caption')}
          showCaption
          actions={
            permitted.length === 0 || isEmpty ? undefined : (
              <CustomizeDashboardButton
                buttonRef={editor.headerCustomizeRef}
                onClick={editor.openCustomize}
                widgetCount={visibleIds.length}
              />
            )
          }
        />

        {hospital === null ? null : (
          <p className="text-body-sm text-text-secondary" data-testid="hospital-admin-scope">
            {t('hospitalAdmin.home.scope', { hospital: isolate(hospital.name) })}
          </p>
        )}

        {canManage ? null : (
          <Alert variant="info" title={t('hospitalAdmin.home.noCapabilityTitle')}>
            {t('hospitalAdmin.home.noCapability')}
          </Alert>
        )}

        {permitted.length === 0 ? null : isEmpty ? (
          <DashboardEmptyState
            title={t('dashboard.emptyTitle')}
            description={t('hospitalAdmin.home.emptyBody')}
            customizeRef={editor.emptyCustomizeRef}
            onCustomize={editor.openCustomize}
          />
        ) : (
          <DashboardWidgetGrid
            activeIds={visibleIds}
            getWidget={getHospitalWidget}
            onRemove={editor.removeFromMenu}
            widgetProps={{}}
          />
        )}
      </PageSections>

      <CustomizeDashboardDrawer
        open={editor.customizing}
        onClose={editor.cancelCustomize}
        onDone={editor.commitCustomize}
        widgets={permitted}
        groups={HOSPITAL_WIDGET_GROUPS}
        isActive={editor.isDraftActive}
        activeCount={editor.draftIds.filter((id) => permittedIds.has(id)).length}
        onToggle={editor.toggle}
        onClear={editor.clearDraft}
        order={editor.draftIds}
        onReorder={editor.reorderDraft}
        onReset={editor.resetDraft}
        isDefault={editor.draftIsDefault}
      />
    </PageContainer>
  );
}
