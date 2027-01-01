import { useMemo, useState, useSyncExternalStore } from 'react';
import {
  DocumentLineageStore,
  DocumentRecoveryJournal,
  DocumentSession,
  getDefaultDocumentRecoveryOverflow,
  getDefaultDocumentRecoveryStorage,
  type DocumentSessionSnapshot,
} from '@bendyline/docblocks/document';

export interface UseDocumentSessionResult {
  /** Stable controller for the lifetime of the mounted shell/panel. */
  session: DocumentSession;
  /** React snapshot of dirty/saving/saved/error/conflict state. */
  snapshot: DocumentSessionSnapshot;
}

/**
 * The session for the lifetime of the mounted component, without subscribing
 * to it. Pair it with {@link useDocumentSessionValue} to render only the
 * part of its state a component shows.
 */
export function useDocumentSessionController(autoSaveDelayMs = 500): DocumentSession {
  const [session] = useState(
    () =>
      new DocumentSession({
        autoSaveDelayMs,
        recoveryJournal: new DocumentRecoveryJournal(getDefaultDocumentRecoveryStorage()),
        // Drafts too large for localStorage go to IndexedDB, written at most once a second.
        recoveryOverflow: getDefaultDocumentRecoveryOverflow(),
        // What each document was last built on, so a version saved on another
        // device at the same moment can still be combined after a restart.
        lineageStore: new DocumentLineageStore(getDefaultDocumentRecoveryStorage()),
      }),
  );
  return session;
}

/**
 * React binding for the framework-neutral DocumentSession engine.
 *
 * The hook deliberately does not infer target transitions from props.
 * Callers must use transitionTo(), retarget(), or delete() before changing
 * their view state so persistence ordering remains explicit.
 *
 * It renders again on every snapshot, and every keystroke publishes one. A
 * component that shows only some of the session's state should use
 * {@link useDocumentSessionController} with {@link useDocumentSessionValue}.
 */
export function useDocumentSession(autoSaveDelayMs = 500): UseDocumentSessionResult {
  const session = useDocumentSessionController(autoSaveDelayMs);
  const snapshot = useSyncExternalStore(
    session.subscribe,
    session.getSnapshot,
    session.getSnapshot,
  );
  return { session, snapshot };
}

/**
 * One value derived from the session's snapshot. The component renders again
 * when that value changes, not whenever the session publishes: typing
 * publishes a snapshot per keystroke, and a component showing only whether
 * the document is saved has no reason to render for each.
 *
 * Pass a `select` and `isEqual` that keep their identity between renders
 * (module-level functions, or memoized ones): a new one starts the
 * comparison over.
 */
export function useDocumentSessionValue<T>(
  session: Pick<DocumentSession, 'subscribe' | 'getSnapshot'>,
  select: (snapshot: DocumentSessionSnapshot) => T,
  isEqual: (previous: T, next: T) => boolean = Object.is,
): T {
  const getValue = useMemo(() => {
    let last: { readonly snapshot: DocumentSessionSnapshot; readonly value: T } | null = null;
    return (): T => {
      const snapshot = session.getSnapshot();
      if (last?.snapshot === snapshot) return last.value;
      const selected = select(snapshot);
      // An equal value keeps the previous one, so React sees nothing to render.
      const value = last && isEqual(last.value, selected) ? last.value : selected;
      last = { snapshot, value };
      return value;
    };
  }, [session, select, isEqual]);
  return useSyncExternalStore(session.subscribe, getValue, getValue);
}
