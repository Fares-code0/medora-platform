import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { AppProviders } from '@/app/providers';

import type { CriticalAlert } from '../model/critical-alerts';
import type { DashboardOverview } from '../model/dashboard-service';
import { MOCK_KPIS, MOCK_NOTIFICATIONS, MOCK_SCHEDULE } from '../model/mock-data';
import {
  DASHBOARD_WIDGETS,
  DEFAULT_DASHBOARD_WIDGET_IDS,
  getDashboardWidget,
  type DashboardWidgetId,
} from '../model/widgets';
import { dashboardService } from '../service';

import { OverviewPage } from './OverviewPage';

/**
 * jsdom has no modal dialogs; the Drawer is a native <dialog>. Enough of one
 * to open and close it — the same stub the records suite uses.
 */
beforeAll(() => {
  const proto = window.HTMLDialogElement.prototype as unknown as Record<string, unknown>;
  proto['showModal'] = function showModal(this: HTMLDialogElement) {
    this.open = true;
  };
  proto['close'] = function close(this: HTMLDialogElement) {
    this.open = false;
  };
});

/*
 * A doctor who has never customized sees the five defaults (see "first
 * visit"). Every other suite here starts from a dashboard the doctor emptied
 * — a stored empty list, which stays empty — so it can build a selection
 * from nothing, the way these suites always have.
 */
const STORED_KEY = 'medora.anonymous.dashboardWidgets';

beforeEach(() => {
  window.localStorage.setItem(STORED_KEY, '[]');
});

afterEach(() => {
  vi.restoreAllMocks();
  window.localStorage.clear();
});

/**
 * MemoryRouter wraps AppProviders, not the other way round: AppProviders
 * composes AuthProvider and DoctorProfileProvider, and a provider reaching
 * for a router hook outside a Router throws.
 */
function renderPage() {
  return render(
    <MemoryRouter initialEntries={['/doctor/overview']}>
      <AppProviders>
        <OverviewPage />
      </AppProviders>
    </MemoryRouter>,
  );
}

function widgetList() {
  return screen.getByRole('list', { name: 'Dashboard widgets' });
}

/** Titles of the widgets on the dashboard, in the order they render. */
function dashboardTitles(): string[] {
  return within(widgetList())
    .getAllByRole('listitem')
    .filter((item) => item.hasAttribute('data-widget-id'))
    .map((item) => within(item).getAllByRole('heading')[0]?.textContent ?? '');
}

async function openCustomize(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getAllByRole('button', { name: 'Customize' })[0]!);
  return screen.getByRole('dialog', { name: 'Customize dashboard' });
}

async function setWidget(
  user: ReturnType<typeof userEvent.setup>,
  drawer: HTMLElement,
  title: string,
  on: boolean,
) {
  const control = within(drawer).getByRole('checkbox', { name: title });
  if ((control as HTMLInputElement).checked !== on) await user.click(control);
}

describe('OverviewPage · first visit', () => {
  beforeEach(() => {
    window.localStorage.removeItem(STORED_KEY);
  });

  it('opens on exactly the five default widgets, in their default order', () => {
    renderPage();

    expect(DEFAULT_DASHBOARD_WIDGET_IDS).toHaveLength(5);
    expect(dashboardTitles()).toEqual(
      DEFAULT_DASHBOARD_WIDGET_IDS.map((id) => getDashboardWidget(id).title),
    );
    // Shown, not saved: nothing is written until the doctor changes something.
    expect(window.localStorage.getItem(STORED_KEY)).toBeNull();
  });

  it('keeps one h1 — the greeting — above the default widgets', () => {
    renderPage();

    const h1s = screen.getAllByRole('heading', { level: 1 });
    expect(h1s).toHaveLength(1);
    expect(h1s[0]).toHaveTextContent(/^Good (morning|afternoon|evening), /);
  });
});

describe('OverviewPage · a dashboard the doctor emptied', () => {
  it('stays empty rather than refilling with the defaults, and invites the doctor to customize', () => {
    renderPage();

    expect(
      screen.getByRole('heading', { name: 'Your dashboard is ready to customize' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Customize' })).toBeInTheDocument();
    expect(screen.queryByRole('list', { name: 'Dashboard widgets' })).not.toBeInTheDocument();

    for (const widget of DASHBOARD_WIDGETS) {
      expect(screen.queryByRole('heading', { name: widget.title })).not.toBeInTheDocument();
    }
  });

  it('keeps one h1 — the greeting — above the empty state', () => {
    renderPage();

    const h1s = screen.getAllByRole('heading', { level: 1 });
    expect(h1s).toHaveLength(1);
    expect(h1s[0]).toHaveTextContent(/^Good (morning|afternoon|evening), /);
  });
});

describe('OverviewPage · customize control', () => {
  it('reads "Customize" with the widget-plus icon, in both places it appears', async () => {
    const user = userEvent.setup();
    renderPage();

    // Empty state first, then the header once a widget is on the dashboard.
    const emptyButton = screen.getByRole('button', { name: 'Customize' });
    expect(emptyButton).toHaveTextContent(/^Customize$/);
    expect(emptyButton.querySelector('svg.lucide-dashboard-widget-add')).toBeInTheDocument();

    const drawer = await openCustomize(user);
    await setWidget(user, drawer, 'Notifications', true);
    await user.click(within(drawer).getByRole('button', { name: 'Done' }));

    const headerButton = screen.getByRole('button', { name: 'Customize' });
    expect(headerButton).toHaveTextContent(/^Customize$/);
    expect(headerButton.querySelector('svg.lucide-dashboard-widget-add')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /customize dashboard/i })).not.toBeInTheDocument();
  });
});

/**
 * Shared with the Admin Overview: the control reads "Customize" while the
 * dashboard has no widgets — drawer open or not — and becomes a square icon
 * only once a widget has been added. Open appointments sits beside the
 * labelled button and nothing about it changes while the drawer is open.
 */
describe('OverviewPage · customize button follows the widgets on the dashboard', () => {
  const customize = () => screen.getByRole('button', { name: 'Customize' });
  const look = (button: HTMLElement) =>
    within(button).getByText('Customize').classList.contains('sr-only') ? 'icon-only' : 'labelled';

  it('keeps the label, and Open appointments beside it, while the drawer is open', async () => {
    const user = userEvent.setup();
    renderPage();
    const appointments = screen.getByRole('link', { name: 'Open appointments' });
    const row = appointments.parentElement;
    const before = row?.innerHTML;
    expect(look(customize())).toBe('labelled');
    expect(row).toContainElement(customize());

    const drawer = await openCustomize(user);
    await setWidget(user, drawer, 'Notifications', true);
    expect(look(customize())).toBe('labelled');
    // The row around both controls is exactly as it was: nothing reflows.
    expect(screen.getByRole('link', { name: 'Open appointments' }).parentElement?.innerHTML).toBe(
      before,
    );

    await user.click(within(drawer).getByRole('button', { name: 'Cancel' }));
    expect(look(customize())).toBe('labelled');
  });

  it('is a square icon once a widget is added, and labelled again when the last goes', async () => {
    const user = userEvent.setup();
    renderPage();
    const drawer = await openCustomize(user);
    await setWidget(user, drawer, 'Notifications', true);
    await user.click(within(drawer).getByRole('button', { name: 'Done' }));

    expect(look(customize())).toBe('icon-only');
    expect(customize()).toHaveClass('w-8', 'h-8', 'px-0');
    expect(customize()).toHaveAccessibleName('Customize');

    await user.click(screen.getByRole('button', { name: 'Notifications options' }));
    await user.click(screen.getByRole('menuitem', { name: 'Remove from dashboard' }));
    expect(look(customize())).toBe('labelled');
    expect(screen.getByRole('link', { name: 'Open appointments' })).toBeInTheDocument();
  });
});

describe('OverviewPage · customizing', () => {
  it('lists every catalogue widget in the drawer, each unchecked', async () => {
    const user = userEvent.setup();
    renderPage();

    const drawer = await openCustomize(user);
    const checkboxes = within(drawer).getAllByRole('checkbox');

    expect(checkboxes).toHaveLength(DASHBOARD_WIDGETS.length);
    checkboxes.forEach((control) => {
      expect(control).not.toBeChecked();
    });
    expect(
      within(drawer).getByText(`0 of ${String(DASHBOARD_WIDGETS.length)} widgets selected`),
    ).toBeInTheDocument();
  });

  it('adds what the doctor selects, in the order they select it', async () => {
    const user = userEvent.setup();
    renderPage();

    const drawer = await openCustomize(user);
    await setWidget(user, drawer, "Today's schedule", true);
    await setWidget(user, drawer, 'Practice pulse', true);
    await setWidget(user, drawer, 'Recent activity', true);
    await user.click(within(drawer).getByRole('button', { name: 'Done' }));

    expect(dashboardTitles()).toEqual(["Today's schedule", 'Practice pulse', 'Recent activity']);
    expect(
      screen.queryByRole('heading', { name: 'Your dashboard is ready to customize' }),
    ).not.toBeInTheDocument();
  });

  it('removes a widget from its own menu, closes the gap, and offers it again', async () => {
    const user = userEvent.setup();
    renderPage();

    let drawer = await openCustomize(user);
    await setWidget(user, drawer, "Today's schedule", true);
    await setWidget(user, drawer, 'Practice pulse', true);
    await setWidget(user, drawer, 'Recent activity', true);
    await user.click(within(drawer).getByRole('button', { name: 'Done' }));

    await user.click(screen.getByRole('button', { name: 'Practice pulse options' }));
    await user.click(screen.getByRole('menuitem', { name: 'Remove from dashboard' }));

    // Gone, and the survivors are the only items — nothing holds its place.
    expect(dashboardTitles()).toEqual(["Today's schedule", 'Recent activity']);
    expect(widgetList().children).toHaveLength(2);

    // Focus did not fall to <body> with the menu that was removed.
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Customize' })).toHaveFocus();
    });

    drawer = await openCustomize(user);
    expect(within(drawer).getByRole('checkbox', { name: 'Practice pulse' })).not.toBeChecked();
    await setWidget(user, drawer, 'Practice pulse', true);
    await user.click(within(drawer).getByRole('button', { name: 'Done' }));

    // Re-added widgets join the end; nothing else moves.
    expect(dashboardTitles()).toEqual(["Today's schedule", 'Recent activity', 'Practice pulse']);
  });

  it('puts a removed widget back where it was on Undo', async () => {
    const user = userEvent.setup();
    renderPage();

    const drawer = await openCustomize(user);
    await setWidget(user, drawer, 'Notifications', true);
    await setWidget(user, drawer, 'Pending requests', true);
    await setWidget(user, drawer, 'Quick actions', true);
    await user.click(within(drawer).getByRole('button', { name: 'Done' }));

    await user.click(screen.getByRole('button', { name: 'Pending requests options' }));
    await user.click(screen.getByRole('menuitem', { name: 'Remove from dashboard' }));
    expect(dashboardTitles()).toEqual(['Notifications', 'Quick actions']);

    await user.click(await screen.findByRole('button', { name: 'Undo' }));
    expect(dashboardTitles()).toEqual(['Notifications', 'Pending requests', 'Quick actions']);
  });

  it('returns to the empty state when the last widget goes', async () => {
    const user = userEvent.setup();
    renderPage();

    const drawer = await openCustomize(user);
    await setWidget(user, drawer, 'Medora AI', true);
    await user.click(within(drawer).getByRole('button', { name: 'Done' }));

    await user.click(screen.getByRole('button', { name: 'Medora AI options' }));
    await user.click(screen.getByRole('menuitem', { name: 'Remove from dashboard' }));

    expect(
      screen.getByRole('heading', { name: 'Your dashboard is ready to customize' }),
    ).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Customize' })).toHaveFocus();
    });
  });

  it('clears the whole dashboard from the drawer', async () => {
    const user = userEvent.setup();
    renderPage();

    const drawer = await openCustomize(user);
    await setWidget(user, drawer, 'Notifications', true);
    await setWidget(user, drawer, 'Appointments trend', true);
    await user.click(within(drawer).getByRole('button', { name: 'Remove all' }));

    within(drawer)
      .getAllByRole('checkbox')
      .forEach((control) => {
        expect(control).not.toBeChecked();
      });
    expect(within(drawer).getByRole('button', { name: 'Remove all' })).toBeDisabled();
  });
});

/**
 * The customize drawer edits a draft. The dashboard behind it — and what is
 * stored — changes only on Done; every other way out discards the draft.
 */
describe('OverviewPage · draft until Done', () => {
  const STORED_SUFFIX = '.dashboardWidgets';

  /** Every write of the doctor's widget selection to storage. */
  function selectionWrites(spy: { mock: { calls: unknown[][] } }): unknown[][] {
    return spy.mock.calls.filter((call) => String(call[0]).endsWith(STORED_SUFFIX));
  }

  /** Saves a starting selection through the UI, the way a doctor would. */
  async function commit(user: ReturnType<typeof userEvent.setup>, titles: string[]) {
    const drawer = await openCustomize(user);
    for (const title of titles) await setWidget(user, drawer, title, true);
    await user.click(within(drawer).getByRole('button', { name: 'Done' }));
  }

  it('opens with a draft copied from the saved selection, leaving the dashboard as it was', async () => {
    const user = userEvent.setup();
    renderPage();
    await commit(user, ['Notifications', 'Quick actions']);

    const drawer = await openCustomize(user);

    expect(within(drawer).getByRole('checkbox', { name: 'Notifications' })).toBeChecked();
    expect(within(drawer).getByRole('checkbox', { name: 'Quick actions' })).toBeChecked();
    expect(within(drawer).getByRole('checkbox', { name: 'Practice pulse' })).not.toBeChecked();
    expect(
      within(drawer).getByText(`2 of ${String(DASHBOARD_WIDGETS.length)} widgets selected`),
    ).toBeInTheDocument();
    expect(dashboardTitles()).toEqual(['Notifications', 'Quick actions']);
  });

  it('selecting a widget changes only the draft — not the dashboard, not storage', async () => {
    const user = userEvent.setup();
    renderPage();
    await commit(user, ['Notifications']);
    const setItem = vi.spyOn(Storage.prototype, 'setItem');

    const drawer = await openCustomize(user);
    await setWidget(user, drawer, 'Practice pulse', true);

    expect(within(drawer).getByRole('checkbox', { name: 'Practice pulse' })).toBeChecked();
    expect(dashboardTitles()).toEqual(['Notifications']);
    expect(screen.queryByRole('heading', { name: 'Practice pulse' })).not.toBeInTheDocument();
    expect(selectionWrites(setItem)).toHaveLength(0);
  });

  it('deselecting a widget changes only the draft — the dashboard still shows it', async () => {
    const user = userEvent.setup();
    renderPage();
    await commit(user, ['Notifications', 'Quick actions']);
    const setItem = vi.spyOn(Storage.prototype, 'setItem');

    const drawer = await openCustomize(user);
    await setWidget(user, drawer, 'Notifications', false);

    expect(within(drawer).getByRole('checkbox', { name: 'Notifications' })).not.toBeChecked();
    expect(dashboardTitles()).toEqual(['Notifications', 'Quick actions']);
    expect(selectionWrites(setItem)).toHaveLength(0);
  });

  it('keeps the empty state while the first widgets are only drafted', async () => {
    const user = userEvent.setup();
    renderPage();

    const drawer = await openCustomize(user);
    await setWidget(user, drawer, "Today's schedule", true);

    expect(
      screen.getByRole('heading', { name: 'Your dashboard is ready to customize' }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('list', { name: 'Dashboard widgets' })).not.toBeInTheDocument();
  });

  it('never updates the dashboard across a run of changes before Done', async () => {
    const user = userEvent.setup();
    renderPage();
    await commit(user, ['Notifications', 'Quick actions']);
    const setItem = vi.spyOn(Storage.prototype, 'setItem');

    const drawer = await openCustomize(user);
    const steps: [string, boolean][] = [
      ['Practice pulse', true],
      ['Notifications', false],
      ['Recent activity', true],
      ['Practice pulse', false],
      ['Quick actions', false],
      ['Notifications', true],
    ];
    for (const [title, on] of steps) {
      await setWidget(user, drawer, title, on);
      expect(dashboardTitles()).toEqual(['Notifications', 'Quick actions']);
    }
    expect(selectionWrites(setItem)).toHaveLength(0);
  });

  it('applies and persists the draft on Done, in the order it was built', async () => {
    const user = userEvent.setup();
    renderPage();
    await commit(user, ['Notifications', 'Quick actions']);
    const setItem = vi.spyOn(Storage.prototype, 'setItem');

    const drawer = await openCustomize(user);
    await setWidget(user, drawer, 'Notifications', false);
    await setWidget(user, drawer, 'Recent activity', true);
    await setWidget(user, drawer, 'Practice pulse', true);
    await user.click(within(drawer).getByRole('button', { name: 'Done' }));

    // The dashboard applies at once; the panel then plays its 700ms exit
    // before the dialog closes (useModalDialog), so its closing is awaited.
    expect(dashboardTitles()).toEqual(['Quick actions', 'Recent activity', 'Practice pulse']);
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'Customize dashboard' })).not.toBeInTheDocument();
    });
    const writes = selectionWrites(setItem);
    expect(writes).toHaveLength(1);
    expect(JSON.parse(String(writes[0]?.[1]))).toEqual([
      'quick-actions',
      'recent-activity',
      'practice-pulse',
    ]);
  });

  it.each([
    [
      'Cancel',
      async (user: ReturnType<typeof userEvent.setup>, drawer: HTMLElement) => {
        await user.click(within(drawer).getByRole('button', { name: 'Cancel' }));
      },
    ],
    [
      'the close button',
      async (user: ReturnType<typeof userEvent.setup>, drawer: HTMLElement) => {
        await user.click(within(drawer).getByRole('button', { name: 'Close panel' }));
      },
    ],
    [
      'Escape',
      async (_user: ReturnType<typeof userEvent.setup>, drawer: HTMLElement) => {
        // The native <dialog> turns Escape into a `cancel` event; jsdom does not.
        drawer.dispatchEvent(new Event('cancel'));
        await Promise.resolve();
      },
    ],
  ])('discards the draft on %s and reopens on the saved selection', async (_how, close) => {
    const user = userEvent.setup();
    renderPage();
    await commit(user, ['Notifications', 'Quick actions']);
    const setItem = vi.spyOn(Storage.prototype, 'setItem');

    let drawer = await openCustomize(user);
    await setWidget(user, drawer, 'Notifications', false);
    await setWidget(user, drawer, 'Practice pulse', true);
    await close(user, drawer);

    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'Customize dashboard' })).not.toBeInTheDocument();
    });
    expect(dashboardTitles()).toEqual(['Notifications', 'Quick actions']);
    expect(selectionWrites(setItem)).toHaveLength(0);

    drawer = await openCustomize(user);
    expect(within(drawer).getByRole('checkbox', { name: 'Notifications' })).toBeChecked();
    expect(within(drawer).getByRole('checkbox', { name: 'Quick actions' })).toBeChecked();
    expect(within(drawer).getByRole('checkbox', { name: 'Practice pulse' })).not.toBeChecked();
  });

  it('drops an unconfirmed draft when the page goes away mid-edit', async () => {
    const user = userEvent.setup();
    const first = renderPage();
    await commit(user, ['Notifications']);

    const drawer = await openCustomize(user);
    await setWidget(user, drawer, 'Notifications', false);
    await setWidget(user, drawer, 'Practice pulse', true);
    first.unmount();

    renderPage();
    expect(dashboardTitles()).toEqual(['Notifications']);
  });

  it('"Remove all" empties only the draft until Done', async () => {
    const user = userEvent.setup();
    renderPage();
    await commit(user, ['Notifications', 'Quick actions']);

    const drawer = await openCustomize(user);
    await user.click(within(drawer).getByRole('button', { name: 'Remove all' }));
    expect(dashboardTitles()).toEqual(['Notifications', 'Quick actions']);

    await user.click(within(drawer).getByRole('button', { name: 'Done' }));
    expect(
      screen.getByRole('heading', { name: 'Your dashboard is ready to customize' }),
    ).toBeInTheDocument();
  });

  it('says so when storage refuses the save, instead of passing it off as saved', async () => {
    const user = userEvent.setup();
    const first = renderPage();
    // Storage refuses the selection (quota, private mode); other keys are not under test.
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation((key: string) => {
      if (key.endsWith(STORED_SUFFIX)) {
        throw new DOMException('Quota exceeded', 'QuotaExceededError');
      }
    });

    await commit(user, ['Notifications']);

    // The choice shows for this visit…
    expect(dashboardTitles()).toEqual(['Notifications']);
    // …and the doctor is told it was not kept.
    expect(await screen.findByText('Your dashboard could not be saved')).toBeInTheDocument();

    // Nothing reached storage, so a reload is back to the empty dashboard.
    setItem.mockRestore();
    first.unmount();
    renderPage();
    expect(
      screen.getByRole('heading', { name: 'Your dashboard is ready to customize' }),
    ).toBeInTheDocument();
  });
});

describe('OverviewPage · persistence', () => {
  it('keeps the selection across a remount, as after a refresh or navigating back', async () => {
    const user = userEvent.setup();
    const first = renderPage();

    const drawer = await openCustomize(user);
    await setWidget(user, drawer, 'Completed this week', true);
    await setWidget(user, drawer, 'Patient satisfaction', true);
    await user.click(within(drawer).getByRole('button', { name: 'Done' }));
    first.unmount();

    renderPage();
    expect(dashboardTitles()).toEqual(['Completed this week', 'Patient satisfaction']);
  });
});

describe('OverviewPage · standing rules', () => {
  /**
   * FRONTEND_CHECKLIST §10.6: critical alerts must never live behind a closed
   * disclosure. The page no longer has disclosures at all; this keeps it that
   * way for the notifications widget wherever the doctor places it.
   */
  it('never puts the notifications widget behind a collapsible section', async () => {
    const user = userEvent.setup();
    const { container } = renderPage();

    const drawer = await openCustomize(user);
    for (const widget of DASHBOARD_WIDGETS) await setWidget(user, drawer, widget.title, true);
    await user.click(within(drawer).getByRole('button', { name: 'Done' }));

    // Widgets mount on Done and fade in (Reveal), so wait out the entrance.
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Notifications' })).toBeVisible();
    });
    expect(container.querySelectorAll('[data-collapsible-panel]')).toHaveLength(0);
  });
});

/**
 * FE-10.4 — the Overview as a live build sees it: the server answers the
 * KPIs, the schedule and the decision list, and has no source for the
 * analytics and activity widgets. Those must say so, not show figures, and
 * every widget reads the one document the page asked for — none of them the
 * fixture module.
 */
describe('OverviewPage · against a source with gaps', () => {
  const LOAD = { timeout: 5000 };

  /** What the API serves: real figures where it has them, null elsewhere. */
  const LIVE_SHAPED: DashboardOverview = {
    kpis: MOCK_KPIS,
    schedule: MOCK_SCHEDULE,
    pendingRequests: 1,
    alerts: MOCK_NOTIFICATIONS,
    moreAlerts: 0,
    statistics: null,
    trend: null,
    satisfaction: null,
    activity: null,
    failedSections: [],
  };

  async function addWidgets(user: ReturnType<typeof userEvent.setup>, titles: string[]) {
    const drawer = await openCustomize(user);
    for (const title of titles) await setWidget(user, drawer, title, true);
    await user.click(within(drawer).getByRole('button', { name: 'Done' }));
  }

  it('says a widget has no source instead of showing a number', async () => {
    vi.spyOn(dashboardService, 'getOverview').mockResolvedValue(LIVE_SHAPED);
    const user = userEvent.setup();
    renderPage();

    await addWidgets(user, [
      'Practice pulse',
      'Appointments trend',
      'Patient satisfaction',
      'Recent activity',
    ]);

    expect(
      await within(widgetList()).findAllByText('Not available yet', undefined, LOAD),
    ).toHaveLength(4);
    expect(screen.queryByText('Avg. consultation duration')).not.toBeInTheDocument();
  });

  it("shows a metric tile with the source's figure, not the fixture's", async () => {
    vi.spyOn(dashboardService, 'getOverview').mockResolvedValue({
      ...LIVE_SHAPED,
      kpis: MOCK_KPIS.map((kpi) => (kpi.id === 'pending-requests' ? { ...kpi, value: '42' } : kpi)),
    });
    const user = userEvent.setup();
    renderPage();

    await addWidgets(user, ['Pending requests']);

    expect(await within(widgetList()).findByText('42', undefined, LOAD)).toBeInTheDocument();
  });

  it('shows a failed load as a failure in the widgets, with Retry', async () => {
    const getOverview = vi
      .spyOn(dashboardService, 'getOverview')
      .mockRejectedValue(Object.assign(new Error('API error: server'), { kind: 'server' }));
    const user = userEvent.setup();
    renderPage();

    await addWidgets(user, [
      "Today's schedule",
      'Notifications',
      'Pending requests',
      'Practice pulse',
    ]);

    expect(
      await screen.findByText("Couldn't load today's schedule", undefined, LOAD),
    ).toBeInTheDocument();
    expect(screen.getByText("Couldn't load notifications")).toBeInTheDocument();
    expect(screen.getByText("Couldn't load pending requests")).toBeInTheDocument();
    // A failure is not "the server has no source" — it is a failure.
    expect(within(widgetList()).queryByText('Not available yet')).not.toBeInTheDocument();
    expect(screen.getByText("Couldn't load practice pulse")).toBeInTheDocument();
    // Nor is a failure a count of zero.
    expect(within(widgetList()).queryByText(/\b0 appointments\b/)).not.toBeInTheDocument();

    const before = getOverview.mock.calls.length;
    await user.click(screen.getAllByRole('button', { name: 'Retry' })[0] as HTMLElement);
    await waitFor(() => {
      expect(getOverview.mock.calls.length).toBeGreaterThan(before);
    });
  });

  it('fails only the widget whose section failed, and its Retry reloads', async () => {
    const getOverview = vi
      .spyOn(dashboardService, 'getOverview')
      .mockResolvedValue({ ...LIVE_SHAPED, failedSections: ['trend'] });
    const user = userEvent.setup();
    renderPage();

    await addWidgets(user, ['Appointments trend', 'Pending requests', "Today's schedule"]);

    expect(
      await screen.findByText("Couldn't load appointments trend", undefined, LOAD),
    ).toBeInTheDocument();
    expect(screen.queryByText("Couldn't load pending requests")).not.toBeInTheDocument();
    expect(screen.queryByText("Couldn't load today's schedule")).not.toBeInTheDocument();
    await waitFor(() => {
      expect(within(widgetList()).getByText(MOCK_SCHEDULE[0]?.patientName ?? '?')).toBeVisible();
    });

    const before = getOverview.mock.calls.length;
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => {
      expect(getOverview.mock.calls.length).toBeGreaterThan(before);
    });
  });

  it('fails practice pulse alone when its counts failed', async () => {
    vi.spyOn(dashboardService, 'getOverview').mockResolvedValue({
      ...LIVE_SHAPED,
      failedSections: ['pulse'],
    });
    const user = userEvent.setup();
    renderPage();

    await addWidgets(user, ['Practice pulse', 'Pending requests']);

    expect(
      await screen.findByText("Couldn't load practice pulse", undefined, LOAD),
    ).toBeInTheDocument();
    expect(screen.queryByText("Couldn't load pending requests")).not.toBeInTheDocument();
    // A failure is not "no source": the pulse offers Retry, not "Not available yet".
    expect(within(widgetList()).queryByText('Not available yet')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
  });

  it('shows the served no-show rate with its denominator, and no fixture metric', async () => {
    vi.spyOn(dashboardService, 'getOverview').mockResolvedValue({
      ...LIVE_SHAPED,
      statistics: [
        {
          id: 'no-show-rate',
          label: 'No-show rate (30d)',
          value: '4.2%',
          caption: '3 of 72 appointments',
        },
      ],
    });
    const user = userEvent.setup();
    renderPage();

    await addWidgets(user, ['Practice pulse']);

    expect(await within(widgetList()).findByText('4.2%', undefined, LOAD)).toBeInTheDocument();
    expect(within(widgetList()).getByText('3 of 72 appointments')).toBeInTheDocument();
    expect(screen.queryByText('Avg. consultation duration')).not.toBeInTheDocument();
    expect(screen.queryByText('Request response time')).not.toBeInTheDocument();
  });

  it('counts today and the waiting requests from the source, in the greeting', async () => {
    vi.spyOn(dashboardService, 'getOverview').mockResolvedValue({
      ...LIVE_SHAPED,
      schedule: MOCK_SCHEDULE.slice(0, 2),
      pendingRequests: 0,
      alerts: [],
      moreAlerts: 0,
    });
    const user = userEvent.setup();
    renderPage();

    expect(
      await screen.findByText(
        /2 appointments today · 0 requests need your decision/,
        undefined,
        LOAD,
      ),
    ).toBeInTheDocument();

    await addWidgets(user, ['Notifications']);
    expect(await screen.findByText('Nothing needs your attention.')).toBeInTheDocument();
  });
});

describe('OverviewPage · Row 0 critical alerts', () => {
  const LOAD = { timeout: 5000 };

  const ALERT: CriticalAlert = {
    id: 'lab-LAB-1',
    kind: 'unreviewed-critical-lab',
    patientName: 'Khaled Nassar',
    message: 'Potassium — critical value awaiting review',
    detail: 'Ordered 3 h ago',
    href: '/doctor/labs/LAB-1',
  };

  const serverFailure = () => Object.assign(new Error('API error: server'), { kind: 'server' });

  it('stands above an empty dashboard, which no widget choice can remove', async () => {
    vi.spyOn(dashboardService, 'getCriticalAlerts').mockResolvedValue({
      served: true,
      alerts: [ALERT],
    });
    renderPage();

    const banner = await screen.findByRole('alert', undefined, LOAD);
    expect(banner).toHaveTextContent('1 critical alert needs your attention');
    expect(
      within(banner).getByRole('link', { name: /^Review result — Khaled Nassar/ }),
    ).toHaveAttribute('href', '/doctor/labs/LAB-1');
    const emptyState = screen.getByText('Your dashboard is ready to customize');
    // Row 0: before everything the doctor composes.
    expect(
      banner.compareDocumentPosition(emptyState) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it('still shows the alerts when the rest of the overview fails to load', async () => {
    vi.spyOn(dashboardService, 'getOverview').mockRejectedValue(serverFailure());
    vi.spyOn(dashboardService, 'getCriticalAlerts').mockResolvedValue({
      served: true,
      alerts: [ALERT],
    });
    renderPage();

    expect(await screen.findByRole('alert', undefined, LOAD)).toHaveTextContent('Khaled Nassar');
  });

  it('says it could not check, and checks again on request, without taking the page down', async () => {
    const getCriticalAlerts = vi
      .spyOn(dashboardService, 'getCriticalAlerts')
      .mockRejectedValue(serverFailure());
    const user = userEvent.setup();
    renderPage();

    const banner = await screen.findByRole('alert', undefined, LOAD);
    expect(banner).toHaveTextContent("Couldn't check for critical alerts");
    expect(screen.getByText('Your dashboard is ready to customize')).toBeInTheDocument();

    getCriticalAlerts.mockResolvedValue({ served: true, alerts: [] });
    await user.click(within(banner).getByRole('button', { name: 'Check again' }));

    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
  });

  it('says nothing against an API that does not serve the route', async () => {
    const getCriticalAlerts = vi
      .spyOn(dashboardService, 'getCriticalAlerts')
      .mockResolvedValue({ served: false });
    renderPage();

    await waitFor(() => expect(getCriticalAlerts).toHaveBeenCalled());
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
  });
});

/**
 * The arrange list ("On your dashboard") and Reset, over the five defaults a
 * first visit shows. Every change edits the draft; Done applies and saves it.
 */
describe('OverviewPage · arrange and reset', () => {
  beforeEach(() => {
    window.localStorage.removeItem(STORED_KEY);
  });

  const DEFAULT_TITLES = () =>
    DEFAULT_DASHBOARD_WIDGET_IDS.map((id) => getDashboardWidget(id).title);

  function arrangedTitles(drawer: HTMLElement): string[] {
    const section = within(drawer).getByRole('region', { name: 'On your dashboard' });
    return within(section)
      .getAllByRole('listitem')
      .map((item) => item.getAttribute('data-arrange-id') ?? '')
      .map((id) => getDashboardWidget(id as DashboardWidgetId).title);
  }

  it('lists the dashboard in its order, moves a widget with the arrows, and saves the order on Done', async () => {
    const user = userEvent.setup();
    const { unmount } = renderPage();
    const drawer = await openCustomize(user);
    expect(arrangedTitles(drawer)).toEqual(DEFAULT_TITLES());

    const [first, second, third] = DEFAULT_TITLES();
    // The first widget cannot go further up; the last cannot go further down.
    expect(within(drawer).getByRole('button', { name: `Move ${first!} up` })).toBeDisabled();
    await user.click(within(drawer).getByRole('button', { name: `Move ${third!} up` }));

    const moved = [first!, third!, second!, ...DEFAULT_TITLES().slice(3)];
    expect(arrangedTitles(drawer)).toEqual(moved);
    // Focus stays on the moved widget, and the move is announced.
    expect(within(drawer).getByRole('button', { name: `Move ${third!} up` })).toHaveFocus();
    expect(within(drawer).getByText(`${third!} moved to position 2 of 5`)).toBeInTheDocument();
    // Only the draft changed.
    expect(dashboardTitles()).toEqual(DEFAULT_TITLES());

    await user.click(within(drawer).getByRole('button', { name: 'Done' }));
    expect(dashboardTitles()).toEqual(moved);

    // A reload (remount) opens on the saved order, not the defaults.
    unmount();
    renderPage();
    expect(dashboardTitles()).toEqual(moved);
  });

  /*
   * jsdom has no PointerEvent, and fireEvent falls back to a bare Event that
   * carries no button, pointer id or coordinates. A MouseEvent carries the
   * first and last; the id is added on top.
   */
  beforeAll(() => {
    if (typeof window.PointerEvent === 'function') return;
    class TestPointerEvent extends MouseEvent {
      readonly pointerId: number;
      constructor(type: string, init: PointerEventInit = {}) {
        super(type, init);
        this.pointerId = init.pointerId ?? 0;
      }
    }
    vi.stubGlobal('PointerEvent', TestPointerEvent);
  });

  afterAll(() => {
    vi.unstubAllGlobals();
  });

  it('drops a widget where the pointer releases it, dragged by its grip', async () => {
    const user = userEvent.setup();
    renderPage();
    const drawer = await openCustomize(user);
    const ids = [...DEFAULT_DASHBOARD_WIDGET_IDS];

    // jsdom lays nothing out: give each row a 40px slot, top to bottom.
    for (const [index, id] of ids.entries()) {
      const row = drawer.querySelector(`[data-arrange-id="${id}"]`)!;
      vi.spyOn(row, 'getBoundingClientRect').mockReturnValue({
        top: index * 40,
        height: 40,
        bottom: index * 40 + 40,
        left: 0,
        right: 300,
        width: 300,
        x: 0,
        y: index * 40,
        toJSON: () => ({}),
      });
    }

    const handle = within(drawer).getByTestId(`arrange-handle-${ids[0]!}`);
    fireEvent.pointerDown(handle, { pointerId: 1, button: 0, clientY: 20 });
    fireEvent.pointerMove(handle, { pointerId: 1, clientY: 150 });
    expect(within(drawer).getByTestId('arrange-drop-line')).toBeInTheDocument();
    fireEvent.pointerUp(handle, { pointerId: 1, clientY: 150 });

    // Past the midpoints of the next three rows: it lands fourth.
    const titles = DEFAULT_TITLES();
    expect(arrangedTitles(drawer)).toEqual([titles[1], titles[2], titles[3], titles[0], titles[4]]);
    expect(within(drawer).queryByTestId('arrange-drop-line')).not.toBeInTheDocument();
  });

  it('puts a dragged widget back when the pointer is cancelled', async () => {
    const user = userEvent.setup();
    renderPage();
    const drawer = await openCustomize(user);
    const handle = within(drawer).getByTestId(`arrange-handle-${DEFAULT_DASHBOARD_WIDGET_IDS[0]}`);

    fireEvent.pointerDown(handle, { pointerId: 1, button: 0, clientY: 0 });
    fireEvent.pointerMove(handle, { pointerId: 1, clientY: 500 });
    fireEvent.pointerCancel(handle, { pointerId: 1 });

    expect(arrangedTitles(drawer)).toEqual(DEFAULT_TITLES());
  });

  it('cancels a drag on Escape without closing the drawer', async () => {
    const user = userEvent.setup();
    renderPage();
    const drawer = await openCustomize(user);
    const handle = within(drawer).getByTestId(`arrange-handle-${DEFAULT_DASHBOARD_WIDGET_IDS[0]}`);

    fireEvent.pointerDown(handle, { pointerId: 1, button: 0, clientY: 0 });
    fireEvent.pointerMove(handle, { pointerId: 1, clientY: 500 });
    // Focus is not in the list during a pointer drag. A browser turns an
    // Escape keydown whose default is not prevented into the dialog's cancel;
    // jsdom does not, so assert the default was prevented.
    const notPrevented = fireEvent.keyDown(document.body, { key: 'Escape' });

    expect(notPrevented).toBe(false);
    expect(within(drawer).queryByTestId('arrange-drop-line')).not.toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: 'Customize dashboard' })).toBeInTheDocument();
    expect(arrangedTitles(drawer)).toEqual(DEFAULT_TITLES());

    // With no drag, Escape is left to the dialog as before.
    expect(fireEvent.keyDown(document.body, { key: 'Escape' })).toBe(true);
  });

  it('resets to the five defaults on Done, from a dashboard the doctor changed', async () => {
    const user = userEvent.setup();
    window.localStorage.setItem(STORED_KEY, JSON.stringify(['notifications', 'quick-actions']));
    renderPage();
    expect(dashboardTitles()).toEqual(['Notifications', 'Quick actions']);

    const drawer = await openCustomize(user);
    const reset = within(drawer).getByRole('button', { name: 'Reset to default' });
    await user.click(reset);

    expect(arrangedTitles(drawer)).toEqual(DEFAULT_TITLES());
    // Already the defaults: nothing more to reset.
    expect(reset).toBeDisabled();
    // The dashboard waits for Done.
    expect(dashboardTitles()).toEqual(['Notifications', 'Quick actions']);

    await user.click(within(drawer).getByRole('button', { name: 'Done' }));
    expect(dashboardTitles()).toEqual(DEFAULT_TITLES());
    expect(JSON.parse(window.localStorage.getItem(STORED_KEY) ?? 'null')).toEqual([
      ...DEFAULT_DASHBOARD_WIDGET_IDS,
    ]);
  });

  it('resets only the dashboard layout — other preferences are untouched', async () => {
    const user = userEvent.setup();
    window.localStorage.setItem('medora.anonymous.sidebarCollapsed', 'true');
    window.localStorage.setItem(STORED_KEY, '[]');
    renderPage();

    const drawer = await openCustomize(user);
    await user.click(within(drawer).getByRole('button', { name: 'Reset to default' }));
    await user.click(within(drawer).getByRole('button', { name: 'Done' }));

    expect(window.localStorage.getItem('medora.anonymous.sidebarCollapsed')).toBe('true');
  });

  it('adds a widget from the catalogue to the end of the arrange list, and never twice', async () => {
    const user = userEvent.setup();
    renderPage();
    const drawer = await openCustomize(user);

    await setWidget(user, drawer, 'Notifications', true);
    expect(arrangedTitles(drawer)).toEqual([...DEFAULT_TITLES(), 'Notifications']);
    // A widget has one checkbox: it is either on the dashboard or not.
    expect(within(drawer).getAllByRole('checkbox', { name: 'Notifications' })).toHaveLength(1);
  });
});
