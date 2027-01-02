import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';

import { lockBodyScroll } from './scroll-lock';

/** Longer than the longest dialog exit (the 300ms panels). */
const EXIT_BACKSTOP_MS = 1200;

/** The modal dialogs open now, in the order they opened: the last one is on top. */
let openDialogs: readonly HTMLDialogElement[] = [];
const listeners = new Set<() => void>();

function setOpenDialogs(next: readonly HTMLDialogElement[]): void {
  openDialogs = next;
  listeners.forEach((listener) => listener());
}

function dialogOpened(dialog: HTMLDialogElement): void {
  if (!openDialogs.includes(dialog)) setOpenDialogs([...openDialogs, dialog]);
}

function dialogClosed(dialog: HTMLDialogElement): void {
  if (openDialogs.includes(dialog)) setOpenDialogs(openDialogs.filter((each) => each !== dialog));
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * The modal dialog on top, or `null`. While one is open everything outside it is
 * inert and behind its scrim, whatever its z-index: something that must still
 * be seen and pressed has to be rendered inside this element.
 */
export function useTopDialog(): HTMLDialogElement | null {
  return useSyncExternalStore(subscribe, () => openDialogs.at(-1) ?? null);
}

/**
 * The native-`<dialog>` lifecycle the Drawer, the Modal and the mobile nav
 * share, with room for an exit animation.
 *
 * The platform gives a modal dialog its focus trap, inert background and
 * focus return; this hook adds what it does not:
 *
 * - **Open** calls `showModal()` as soon as `open` turns true.
 * - **Close does not call `close()` straight away.** The caller renders its
 *   panel inside `<AnimatePresence onExitComplete={onExitComplete}>`; the
 *   dialog is closed only once the panel's exit has played, so the panel
 *   slides or fades out instead of vanishing with the dialog. While the exit
 *   runs, `closing` is true — the dialog carries `data-closing` and its scrim
 *   fades with it (globals.css). Reopening mid-exit simply re-enters: the
 *   dialog never closed.
 * - **Escape** is turned into a request (`onCancel`), never a native close,
 *   because a natively closed dialog is `display: none` and would cut the
 *   exit off. A caller that is not dismissible ignores the request.
 * - **Body scroll** is locked while open: the background is inert but some
 *   engines still scroll it.
 *
 * Where Framer Motion has no animation features loaded (the unit-test
 * renders), AnimatePresence completes an exit at once, so a closed dialog is
 * closed by the time the caller looks.
 */
export function useModalDialog(open: boolean, onCancel: () => void) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [closing, setClosing] = useState(false);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open) {
      setClosing(false);
      if (!dialog.open) dialog.showModal();
      dialogOpened(dialog);
    } else if (dialog.open) {
      setClosing(true);
    }
  }, [open]);

  const onExitComplete = useCallback(() => {
    const dialog = dialogRef.current;
    setClosing(false);
    if (dialog?.open) dialog.close();
    if (dialog) dialogClosed(dialog);
  }, []);

  // One that is unmounted while open never reports its exit.
  useEffect(() => {
    const dialog = dialogRef.current;
    return () => {
      if (dialog) dialogClosed(dialog);
    };
  }, []);

  // A backstop, never the path: if an exit is interrupted and never reports
  // completion, the dialog still closes rather than leaving the page inert.
  useEffect(() => {
    if (!closing) return undefined;
    const timer = window.setTimeout(onExitComplete, EXIT_BACKSTOP_MS);
    return () => window.clearTimeout(timer);
  }, [closing, onExitComplete]);

  // Shared and reference-counted, so stacked dialogs closing in any order
  // (or in one commit) restore the body's original overflow.
  useEffect(() => {
    if (!open) return;
    return lockBodyScroll();
  }, [open]);

  // Held in a ref so a caller's inline handler does not re-bind the listener.
  const onCancelRef = useRef(onCancel);
  onCancelRef.current = onCancel;
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const handle = (event: Event) => {
      event.preventDefault();
      onCancelRef.current();
    };
    // A browser may close a dialog itself, on a second Escape. The event comes
    // late, so a dialog that was opened again by then stays in the list.
    const closed = () => {
      if (!dialog.open) dialogClosed(dialog);
    };
    dialog.addEventListener('cancel', handle);
    dialog.addEventListener('close', closed);
    return () => {
      dialog.removeEventListener('cancel', handle);
      dialog.removeEventListener('close', closed);
    };
  }, []);

  return { dialogRef, closing, onExitComplete };
}
