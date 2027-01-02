import { describe, expect, it } from 'vitest';

import { editRefusal, rebase } from './stale-write';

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

describe('editRefusal', () => {
  it('says in its own words that a row changed since it was opened (#534)', () => {
    for (const code of ['precondition_failed', 'stale_write']) {
      expect(editRefusal({ kind: 'conflict', code, detail: 'Server English' })).toBe(
        'This was changed after you opened it, so your change was not saved. Check the latest version, then try again.',
      );
    }
  });

  it('leaves every other refusal in the words the server gave', () => {
    expect(editRefusal({ kind: 'conflict', code: 'conflict', detail: 'Already archived' })).toBe(
      'Already archived.',
    );
  });
});
