import { describe, expect, it } from 'vitest';

import { rebase } from './stale-write';

describe('rebase (#534)', () => {
  const opened = { title: 'Hand hygiene', category: 'Infection', summary: 'Wash hands.' };

  it('keeps what was typed and takes the new value of every other field', () => {
    const typed = { ...opened, title: 'Hand hygiene 2' };
    const latest = { ...opened, summary: 'Wash hands for 20 seconds.' };
    expect(rebase(typed, opened, latest)).toEqual({
      form: { ...latest, title: 'Hand hygiene 2' },
      both: [],
      saved: false,
    });
  });

  it('keeps the typed text of a field that both changed, and names it', () => {
    const typed = { ...opened, summary: 'Mine' };
    const latest = { ...opened, summary: 'Theirs' };
    expect(rebase(typed, opened, latest)).toEqual({ form: typed, both: ['summary'], saved: false });
  });

  it('knows an earlier save whose answer was lost: nothing is left to save', () => {
    const typed = { ...opened, summary: ' Mine ' };
    const latest = { ...opened, summary: 'Mine' };
    expect(rebase(typed, opened, latest)).toMatchObject({ both: [], saved: true });
  });
});
