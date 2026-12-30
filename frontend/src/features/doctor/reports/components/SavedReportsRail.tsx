import { useState } from 'react';

import { BookmarkPlus, EllipsisVertical, Star } from 'lucide-react';

import { writeRefusal } from '@/api/write-refusal';
import { useToast } from '@/app/providers';
import { Button, Dropdown, IconButton, Input, Modal, type MenuEntry } from '@/components/ui';
import { useT, type MessageKey } from '@/i18n';

import {
  useCreateSavedReportMutation,
  useDeleteSavedReportMutation,
  useDuplicateSavedReportMutation,
  useRenameSavedReportMutation,
  useToggleFavoriteMutation,
} from '../api/useReportsQueries';
import { REPORT_CATEGORIES, type ReportFilters, type SavedReport } from '../model/types';
import { reportsService } from '../service';

/**
 * Saved reports rail — favorite/recent lists with full CRUD: save the
 * current view, rename, duplicate, favorite, and delete. Applying a saved
 * report restores its exact filters (the page owns navigation). Bounded to a
 * small demo-friendly count by the service.
 *
 * Over the API there is no rename or favourite route, so neither is offered
 * (`reportsService.capabilities`); every write that fails says so, rather
 * than leaving the rail looking as if it had worked.
 */

export interface SavedReportsRailProps {
  saved: readonly SavedReport[];
  currentFilters: ReportFilters;
  onApply: (report: SavedReport) => void;
}

export function SavedReportsRail({ saved, currentFilters, onApply }: SavedReportsRailProps) {
  const { toast } = useToast();
  const t = useT();
  const categoryLabel = (report: SavedReport): string => {
    const meta = REPORT_CATEGORIES.find((c) => c.id === report.category);
    return meta ? t(meta.labelKey) : report.category;
  };
  const createMutation = useCreateSavedReportMutation();
  const renameMutation = useRenameSavedReportMutation();
  const duplicateMutation = useDuplicateSavedReportMutation();
  const deleteMutation = useDeleteSavedReportMutation();
  const favoriteMutation = useToggleFavoriteMutation();

  const [dialog, setDialog] = useState<{ mode: 'create' | 'rename'; id?: string } | null>(null);
  const [name, setName] = useState('');

  const openCreate = () => {
    setName('');
    setDialog({ mode: 'create' });
  };
  const openRename = (report: SavedReport) => {
    setName(report.name);
    setDialog({ mode: 'rename', id: report.id });
  };

  const failed = (title: MessageKey) => (error: Error) =>
    toast({
      variant: 'error',
      title: t(title),
      description: writeRefusal(error) ?? t('reports.nothingChanged'),
    });

  const submit = () => {
    const trimmed = name.trim();
    if (!trimmed) return;
    if (dialog?.mode === 'create') {
      createMutation.mutate(
        { name: trimmed, filters: currentFilters },
        {
          onSuccess: () => toast({ variant: 'success', title: t('reports.saved.saved') }),
          onError: failed('reports.saved.saveFailed'),
        },
      );
    } else if (dialog?.mode === 'rename' && dialog.id) {
      renameMutation.mutate(
        { id: dialog.id, name: trimmed },
        { onError: failed('reports.saved.renameFailed') },
      );
    }
    setDialog(null);
  };

  const { favorites: canFavorite, renameSaved: canRename } = reportsService.capabilities;

  const favorites = saved.filter((report) => report.favorite);
  const recent = [...saved].sort((a, b) => b.lastViewedAt.localeCompare(a.lastViewedAt));

  const menuFor = (report: SavedReport): readonly MenuEntry[] => [
    ...(canFavorite
      ? [
          {
            id: 'fav',
            label: report.favorite ? t('reports.saved.removeFavorite') : t('reports.saved.addFavorite'),
            icon: Star,
            onSelect: () =>
              favoriteMutation.mutate(report.id, {
                onError: failed('reports.saved.favoriteFailed'),
              }),
          },
        ]
      : []),
    ...(canRename ? [{ id: 'rename', label: t('reports.saved.rename'), onSelect: () => openRename(report) }] : []),
    {
      id: 'duplicate',
      label: t('reports.saved.duplicate'),
      onSelect: () =>
        duplicateMutation.mutate(report.id, {
          onSuccess: () => toast({ variant: 'success', title: t('reports.saved.duplicated') }),
          onError: failed('reports.saved.duplicateFailed'),
        }),
    },
    { id: 'sep', type: 'separator' },
    {
      id: 'delete',
      label: t('ui.delete'),
      destructive: true,
      onSelect: () =>
        deleteMutation.mutate(report.id, {
          onSuccess: () => toast({ variant: 'success', title: t('reports.saved.deleted') }),
          onError: failed('reports.saved.deleteFailed'),
        }),
    },
  ];

  const Row = ({ report }: { report: SavedReport }) => (
    <li className="flex items-center gap-1">
      <button
        type="button"
        onClick={() => onApply(report)}
        className="min-w-0 flex-1 rounded-surface px-2 py-1.5 text-start transition-colors duration-fast hover:bg-surface-sunken"
      >
        <span className="flex items-center gap-1.5">
          {report.favorite ? (
            <Star className="h-3 w-3 shrink-0 fill-warning text-warning" aria-hidden="true" />
          ) : null}
          <span className="truncate text-body-sm font-medium text-text-primary">{report.name}</span>
        </span>
        <span className="block truncate text-caption text-text-tertiary">
          {categoryLabel(report)}
        </span>
      </button>
      <Dropdown
        trigger={
          <IconButton icon={EllipsisVertical} aria-label={t('reports.saved.optionsFor', { name: report.name })} size="sm" />
        }
        entries={menuFor(report)}
        menuLabel={t('reports.saved.optionsFor', { name: report.name })}
      />
    </li>
  );

  return (
    <div className="rounded-surface border border-border bg-surface p-4">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-h5 font-semibold text-text-primary">
          {t('reports.saved.title')}
        </h3>
        <Button variant="ghost" size="sm" leadingIcon={BookmarkPlus} onClick={openCreate}>
          {t('reports.saved.saveView')}
        </Button>
      </div>

      {saved.length === 0 ? (
        <p className="text-body-sm text-text-secondary">
          {t('reports.saved.empty')}
        </p>
      ) : (
        <div className="flex flex-col gap-4">
          {favorites.length > 0 ? (
            <div>
              <p className="mb-1 px-2 text-caption font-semibold uppercase tracking-wider text-text-tertiary">
                {t('reports.saved.favorites')}
              </p>
              <ul className="flex flex-col">
                {favorites.map((report) => (
                  <Row key={report.id} report={report} />
                ))}
              </ul>
            </div>
          ) : null}
          <div>
            <p className="mb-1 px-2 text-caption font-semibold uppercase tracking-wider text-text-tertiary">
              {t('reports.saved.recent')}
            </p>
            <ul className="flex flex-col">
              {recent.map((report) => (
                <Row key={report.id} report={report} />
              ))}
            </ul>
          </div>
        </div>
      )}

      <Modal
        open={dialog !== null}
        onClose={() => setDialog(null)}
        title={dialog?.mode === 'rename' ? t('reports.saved.renameTitle') : t('reports.saved.saveTitle')}
        size="sm"
        footer={
          <>
            <Button variant="secondary" onClick={() => setDialog(null)}>
              {t('ui.cancel')}
            </Button>
            <Button onClick={submit} disabled={name.trim() === ''}>
              {dialog?.mode === 'rename' ? t('reports.saved.rename') : t('ui.save')}
            </Button>
          </>
        }
      >
        <Input
          label={t('reports.saved.name')}
          value={name}
          onChange={(event) => setName(event.target.value)}
          placeholder={t('reports.saved.namePlaceholder')}
          autoFocus
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              submit();
            }
          }}
        />
      </Modal>
    </div>
  );
}
