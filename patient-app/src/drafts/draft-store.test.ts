import { readFileSync } from 'fs';
import { join } from 'path';

import { act, renderHook } from '@testing-library/react-native';

import {
  clearAllDrafts,
  clearDraft,
  draftGeneration,
  getDraft,
  restoreDraft,
  setDraft,
  useDraft,
} from './draft-store';

afterEach(clearAllDrafts);

describe('the draft store', () => {
  it('holds a value by key and gives it back', () => {
    setDraft('thread:1', 'Hello');
    expect(getDraft('thread:1')).toBe('Hello');
    expect(getDraft('thread:2')).toBeUndefined();
  });

  it('clears one key without touching another', () => {
    setDraft('a', '1');
    setDraft('b', '2');
    clearDraft('a');
    expect(getDraft('a')).toBeUndefined();
    expect(getDraft('b')).toBe('2');
  });

  it('clears everything', () => {
    setDraft('a', '1');
    setDraft('b', '2');
    clearAllDrafts();
    expect(getDraft('a')).toBeUndefined();
    expect(getDraft('b')).toBeUndefined();
  });
});

describe('useDraft', () => {
  it('starts from the initial value and writes every change through', () => {
    const { result } = renderHook(() => useDraft('k', ''));
    expect(result.current[0]).toBe('');

    act(() => result.current[1]('typing'));

    expect(result.current[0]).toBe('typing');
    expect(getDraft('k')).toBe('typing');
  });

  it('starts from what the store holds, as a remounted screen does', () => {
    setDraft('k', 'left behind');
    const { result } = renderHook(() => useDraft('k', ''));
    expect(result.current[0]).toBe('left behind');
  });

  it('removes the key when the value goes back to the initial one', () => {
    const { result } = renderHook(() => useDraft('k', ''));
    act(() => result.current[1]('x'));
    act(() => result.current[1](''));
    expect(getDraft('k')).toBeUndefined();
  });

  it('treats a record equal to the initial record as empty', () => {
    const empty = { slotId: null, note: '' };
    const { result } = renderHook(() =>
      useDraft<{ slotId: string | null; note: string }>('k', empty),
    );
    act(() => result.current[1]({ slotId: 's1', note: '' }));
    expect(getDraft('k')).toEqual({ slotId: 's1', note: '' });
    act(() => result.current[1]({ slotId: null, note: '' }));
    expect(getDraft('k')).toBeUndefined();
  });

  it('composes two functional updates made in one tick', () => {
    const { result } = renderHook(() => useDraft('k', ''));
    act(() => {
      result.current[1]((value) => `${value}a`);
      result.current[1]((value) => `${value}b`);
    });
    expect(result.current[0]).toBe('ab');
    expect(getDraft('k')).toBe('ab');
  });

  it('clear() puts the initial value back and drops the key', () => {
    const { result } = renderHook(() => useDraft('k', ''));
    act(() => result.current[1]('x'));
    act(() => result.current[2]());
    expect(result.current[0]).toBe('');
    expect(getDraft('k')).toBeUndefined();
  });

  it('empties a mounted field when the store is swept', () => {
    const { result } = renderHook(() => useDraft('k', ''));
    act(() => result.current[1]('private'));

    act(() => clearAllDrafts());

    expect(result.current[0]).toBe('');
    expect(getDraft('k')).toBeUndefined();
  });

  it('empties only the mounted field of the key that was cleared', () => {
    const a = renderHook(() => useDraft('a', ''));
    const b = renderHook(() => useDraft('b', ''));
    act(() => a.result.current[1]('one'));
    act(() => b.result.current[1]('two'));

    act(() => clearDraft('a'));

    expect(a.result.current[0]).toBe('');
    expect(b.result.current[0]).toBe('two');
  });
});

describe('after the screen is gone or a sweep has run', () => {
  it('drops a write from an unmounted instance, so nothing is put back after a sweep', () => {
    const { result, unmount } = renderHook(() => useDraft('k', ''));
    const write = result.current[1];
    act(() => write('typed'));
    unmount();

    act(() => clearAllDrafts());
    act(() => write('late write from a callback that outlived the screen'));

    expect(getDraft('k')).toBeUndefined();
  });

  it('drops a write from an unmounted instance even with no sweep', () => {
    const { result, unmount } = renderHook(() => useDraft('k', ''));
    const write = result.current[1];
    unmount();

    act(() => write('late'));

    expect(getDraft('k')).toBeUndefined();
  });

  it('lets an unmounted instance remove what it last held, and tells a remounted one', () => {
    const first = renderHook(() => useDraft('k', ''));
    act(() => first.result.current[1]('sent words'));
    const clearFirst = first.result.current[2];
    first.unmount();

    const second = renderHook(() => useDraft('k', ''));
    expect(second.result.current[0]).toBe('sent words');

    act(() => clearFirst());

    expect(getDraft('k')).toBeUndefined();
    expect(second.result.current[0]).toBe('');
  });

  it('does not wipe what the patient typed since, when the old send resolves', () => {
    const first = renderHook(() => useDraft('k', ''));
    act(() => first.result.current[1]('sent words'));
    const clearFirst = first.result.current[2];
    first.unmount();

    const second = renderHook(() => useDraft('k', ''));
    act(() => second.result.current[1]('a newer message'));
    act(() => clearFirst());

    expect(getDraft('k')).toBe('a newer message');
    expect(second.result.current[0]).toBe('a newer message');
  });

  it('removes through the store, so a sibling over the same key empties too', () => {
    const a = renderHook(() => useDraft('k', ''));
    const b = renderHook(() => useDraft('k', ''));
    act(() => a.result.current[1]('x'));

    act(() => a.result.current[1](''));

    expect(b.result.current[0]).toBe('');
  });

  it('starts over after a sweep, so a mounted field can go on being kept', () => {
    const { result } = renderHook(() => useDraft('k', ''));
    act(() => result.current[1]('before'));
    act(() => clearAllDrafts());
    expect(result.current[0]).toBe('');

    act(() => result.current[1]('after'));

    expect(getDraft('k')).toBe('after');
  });

  it('moves the held draft to the new key when the key changes', () => {
    const { result, rerender } = renderHook(({ k }) => useDraft(k, ''), {
      initialProps: { k: 'ai:general:new' },
    });
    act(() => result.current[1]('first words'));

    rerender({ k: 'ai:general:c1' });

    expect(getDraft('ai:general:new')).toBeUndefined();
    expect(getDraft('ai:general:c1')).toBe('first words');
    act(() => result.current[1](''));
    expect(getDraft('ai:general:c1')).toBeUndefined();
  });

  it('shows what the new key already holds when nothing is held under the old one', () => {
    setDraft('ai:general:c1', 'already there');
    const { result, rerender } = renderHook(({ k }) => useDraft(k, ''), {
      initialProps: { k: 'ai:general:new' },
    });

    rerender({ k: 'ai:general:c1' });

    expect(result.current[0]).toBe('already there');
    expect(getDraft('ai:general:c1')).toBe('already there');
  });
});

describe('restoreDraft: giving back the text of a send that did not go through', () => {
  it('writes it back, and a mounted field over the key shows it', () => {
    const { result } = renderHook(() => useDraft('k', ''));
    const since = draftGeneration();

    let wrote = false;
    act(() => {
      wrote = restoreDraft('k', 'my words', since);
    });

    expect(wrote).toBe(true);
    expect(getDraft('k')).toBe('my words');
    expect(result.current[0]).toBe('my words');
  });

  it('writes nothing after a sweep has run', () => {
    const since = draftGeneration();
    clearAllDrafts();

    expect(restoreDraft('k', 'my words', since)).toBe(false);
    expect(getDraft('k')).toBeUndefined();
  });

  it('writes nothing over text typed under the key in the meantime', () => {
    const since = draftGeneration();
    setDraft('k', 'typed since');

    expect(restoreDraft('k', 'my words', since)).toBe(false);
    expect(getDraft('k')).toBe('typed since');
  });
});

describe('where a draft can go', () => {
  it('imports nothing but React: no storage API of any kind (T-03)', () => {
    const source = readFileSync(join(__dirname, 'draft-store.ts'), 'utf8');
    const imports = [...source.matchAll(/^import .* from '([^']+)'/gm)].map((m) => m[1]);
    expect(imports).toEqual(['react']);
    expect(source).not.toMatch(
      /AsyncStorage|SecureStore|MMKV|FileSystem|localStorage|sessionStorage/,
    );
  });
});
