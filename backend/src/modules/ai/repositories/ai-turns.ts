interface Turn {
  readonly role: string;
  readonly content: string;
  readonly status: string;
}

/**
 * A thread's stored rows as a provider should see them, for both assistants.
 *
 * `rows` is the newest part of a thread, oldest first. An answer `usable`
 * rejects is dropped together with the question it was meant to answer:
 * dropping only the answer would leave a question the retry then repeats.
 * What is left starts with a question: the window can cut a pair in half,
 * and an answer to nothing tells the model nothing.
 */
export function turnsForModel<T extends Turn>(
  rows: readonly T[],
  usable: (answer: T) => boolean,
): readonly T[] {
  const kept = rows.filter((row, index) => {
    if (row.role === 'ASSISTANT') return usable(row);
    const next = rows[index + 1];

    return next === undefined || next.role !== 'ASSISTANT' || usable(next);
  });
  const first = kept.findIndex((row) => row.role !== 'ASSISTANT');

  return first === -1 ? [] : kept.slice(first);
}
