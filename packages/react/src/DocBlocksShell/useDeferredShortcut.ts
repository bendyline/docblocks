import { useCallback, useEffect, useRef } from 'react';

export interface DeferredShortcut {
  /** Pass as the ref the control fills with its action (`useImperativeHandle`). */
  readonly attach: (action: (() => void) | null) => void;
  /** Run the action now, or as soon as the control attaches it. */
  readonly run: () => void;
}

/**
 * A button that triggers an action owned by a lazily loaded control. The
 * button can be on screen before the control's chunk arrives: on a slow
 * phone the toolbar's PDF button shows a few hundred milliseconds before the
 * export controls behind it mount. A tap in that gap is kept and runs once
 * the control attaches, rather than doing nothing.
 *
 * A kept tap is dropped when `scope` changes (another document opened), so it
 * never acts on something the person did not tap it for.
 */
export function useDeferredShortcut(scope: unknown): DeferredShortcut {
  const action = useRef<(() => void) | null>(null);
  const pending = useRef(false);

  const attach = useCallback((next: (() => void) | null) => {
    action.current = next;
    if (next && pending.current) {
      pending.current = false;
      next();
    }
  }, []);

  const run = useCallback(() => {
    if (action.current) action.current();
    else pending.current = true;
  }, []);

  useEffect(() => {
    pending.current = false;
  }, [scope]);

  return { attach, run };
}
