import { describe, expect, it } from 'vitest';

import {
  DEFAULT_HOSPITAL_WIDGET_IDS,
  HOSPITAL_WIDGET_GROUPS,
  HOSPITAL_WIDGET_IDS,
  HOSPITAL_WIDGETS,
  getHospitalWidget,
  isHospitalWidgetId,
} from './widgets';

/**
 * The Hospital Admin dashboard's catalogue integrity, as the Doctor and Admin
 * catalogues pin theirs. That the widgets render server figures, and that a
 * missing capability hides a widget, is `hospital-admin.test.tsx`'s.
 */
describe('hospital admin widget catalogue', () => {
  it('has exactly one entry per id, in id order', () => {
    expect(HOSPITAL_WIDGETS.map((widget) => widget.id)).toEqual([...HOSPITAL_WIDGET_IDS]);
  });

  it('puts every widget in a group the drawer renders, and leaves no group empty', () => {
    const groups = new Set<string>(HOSPITAL_WIDGET_GROUPS.map((group) => group.id));
    for (const widget of HOSPITAL_WIDGETS) expect(groups.has(widget.group)).toBe(true);
    for (const group of HOSPITAL_WIDGET_GROUPS) {
      expect(HOSPITAL_WIDGETS.some((widget) => widget.group === group.id)).toBe(true);
    }
  });

  it('has a unique title for every widget', () => {
    const titles = HOSPITAL_WIDGETS.map((widget) => widget.title);
    expect(new Set(titles).size).toBe(titles.length);
  });

  it('names the capability every widget’s endpoint requires', () => {
    for (const widget of HOSPITAL_WIDGETS) expect(widget.requiredPermission).toBeDefined();
  });

  it('defaults to exactly five distinct widgets it ships', () => {
    expect(DEFAULT_HOSPITAL_WIDGET_IDS).toHaveLength(5);
    expect(new Set(DEFAULT_HOSPITAL_WIDGET_IDS).size).toBe(5);
    for (const id of DEFAULT_HOSPITAL_WIDGET_IDS) expect(getHospitalWidget(id).id).toBe(id);
  });

  it('narrows only ids it ships', () => {
    expect(isHospitalWidgetId('total-clinics')).toBe(true);
    expect(isHospitalWidgetId('metric-total-doctors')).toBe(false);
    expect(isHospitalWidgetId(42)).toBe(false);
  });
});
