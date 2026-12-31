import { useEffect, useRef, useState } from 'react';

import { createPortal } from 'react-dom';

import { useAuth } from '@/app/providers';
import { Alert } from '@/components/feedback';
import { Button, useTopDialog } from '@/components/ui';
import { useT } from '@/i18n';

/** A tap's click can follow the lifted finger a little later. */
const CLICK_FOLLOWS_MS = 300;

/** What ends a press. A menu or another window can keep the release for itself. */
const RELEASES = ['pointerup', 'pointercancel', 'contextmenu', 'blur'] as const;

/**
 * Says that an unused session is about to lock (#405). `AuthProvider` counts any
 * key or press as activity, here or in another tab, and takes this away.
 *
 * It is rendered inside the dialog on top, when there is one: nothing outside a
 * modal dialog can be seen, read out or pressed.
 */
export function IdleWarning() {
  const t = useT();
  const { lockingSoon, keepWorking } = useAuth();
  const dialog = useTopDialog();
  // The press itself is activity. Gone at once, this would leave the click to
  // whatever lies beneath: a dialog's scrim, which closes it, or a link.
  const [pressed, setPressed] = useState(false);
  // Where the focus was, for a screen reader that focuses the button to press it.
  const cameFrom = useRef<EventTarget | null>(null);

  useEffect(() => {
    if (!pressed) return;
    let timer: number | undefined;
    const release = () => {
      timer = window.setTimeout(() => setPressed(false), CLICK_FOLLOWS_MS);
    };
    RELEASES.forEach((name) => window.addEventListener(name, release));
    return () => {
      window.clearTimeout(timer);
      RELEASES.forEach((name) => window.removeEventListener(name, release));
    };
  }, [pressed]);

  function keep() {
    keepWorking();
    if (cameFrom.current instanceof HTMLElement) cameFrom.current.focus();
    cameFrom.current = null;
  }

  if (!lockingSoon && !pressed) return null;

  return createPortal(
    <div
      className="fixed inset-x-4 bottom-4 z-toast mx-auto max-w-[480px]"
      onPointerDown={(event) => {
        if (event.button === 0) setPressed(true);
      }}
      // The focus stays in the field that was being typed in.
      onMouseDown={(event) => event.preventDefault()}
    >
      <Alert
        variant="warning"
        title={t('lock.soon.title')}
        actions={
          <Button
            type="button"
            size="sm"
            onClick={keep}
            onFocus={(event) => {
              cameFrom.current = event.relatedTarget;
            }}
            onBlur={() => {
              cameFrom.current = null;
            }}
          >
            {t('lock.soon.keep')}
          </Button>
        }
      >
        {t('lock.soon.body')}
      </Alert>
    </div>,
    dialog ?? document.body,
  );
}
