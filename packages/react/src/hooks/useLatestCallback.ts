import { useMemo, useRef, type DependencyList } from 'react';

type Callback = (...args: never[]) => unknown;

/**
 * `useCallback` for a component with many callbacks: the same arguments, and
 * a result that changes exactly when `deps` change, without the leak.
 *
 * Every function created in one render of a component shares one scope
 * object, and that scope holds each of the render's variables, memoized
 * callbacks included. So a callback kept from an earlier render keeps that
 * render's scope, which holds the callbacks that were current then, each of
 * which keeps the scope of the still earlier render that made it. Two
 * callbacks whose dependencies change at different times are enough to link
 * every render the component has ever had, along with whatever those renders
 * could see. The file explorer did this on each document opened, and through
 * its props it held on to every document's media container and text.
 *
 * Here the function handed back is made outside the component and holds only
 * a cell, which always points at the newest callback. An older scope then
 * leads forward to the current render, never back, and the chain cannot
 * form. Calling a result from an earlier render therefore runs the newest
 * callback, with the newest values: right for an event handler, and no
 * different during render, when the newest is the one being rendered.
 */
export function useLatestCallback<T extends Callback>(callback: T, deps: DependencyList): T {
  const latest = useRef(callback);
  latest.current = callback;
  // The caller's dependencies decide when the result changes, as with useCallback.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => forwardTo(latest), deps);
}

/** At module level, so the function it returns can see nothing of the component. */
function forwardTo<T extends Callback>(latest: { readonly current: T }): T {
  const forward = (...args: unknown[]): unknown =>
    (latest.current as unknown as (...inner: unknown[]) => unknown)(...args);
  return forward as unknown as T;
}
