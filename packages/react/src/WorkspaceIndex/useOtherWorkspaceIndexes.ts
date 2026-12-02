/**
 * The device's other workspaces and, while search covers all of them, their
 * indexes (see `other-workspace-indexes.ts`). Each is built as the shell
 * builds the open workspace's: the same worker store, kept or not by that
 * workspace's own choice, and the same chunking, so opening it here never
 * reshapes what is stored. It never embeds and ranks by words alone.
 */

import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { getFileSystemProviderV2 } from '@bendyline/docblocks/filesystem';
import type { WorkspaceIndexEmbedder } from './embedding-scheduler.js';
import {
  OtherWorkspaceIndexes,
  type OpenedWorkspaceStorage,
  type OtherWorkspace,
  type OtherWorkspaceIndex,
} from './other-workspace-indexes.js';
import {
  embedderTokenizer,
  loadWorkspaceIndexModule,
  workerStore,
  type WorkspaceIndexWorkerOption,
} from './useWorkspaceIndex.js';

export interface OtherWorkspaceSources {
  /** Every workspace search may cover, the open one among them or not. */
  listWorkspaces(): Promise<readonly OtherWorkspace[]>;
  /** A workspace's storage, opened without prompting; null when that would need permission. */
  openSilently(workspaceId: string): Promise<OpenedWorkspaceStorage | null>;
}

export interface UseOtherWorkspaceIndexesOptions {
  /** List the other workspaces (search is open), so it can offer to cover them. */
  readonly listing: boolean;
  /** Open and keep their indexes (search shows and covers every workspace). */
  readonly enabled: boolean;
  readonly activeWorkspaceId: string | null;
  readonly sources: OtherWorkspaceSources;
  readonly worker?: WorkspaceIndexWorkerOption | null;
  /** The open workspace's embedder: its profile shapes the store, though nothing is embedded here. */
  readonly embedder?: WorkspaceIndexEmbedder | null;
  /** Whether a workspace keeps its index across launches. */
  readonly persist: (workspaceId: string) => boolean;
  /** Changes when the device's workspaces may have (added, renamed, removed). */
  readonly listKey?: unknown;
}

export function useOtherWorkspaceIndexes({
  listing,
  enabled,
  activeWorkspaceId,
  sources,
  worker = null,
  embedder = null,
  persist,
  listKey,
}: UseOtherWorkspaceIndexesOptions): readonly OtherWorkspaceIndex[] {
  // Read when each index is built; changing them does not reopen what is open.
  const buildRef = useRef({ sources, worker, embedder, persist });
  buildRef.current = { sources, worker, embedder, persist };

  const [controller] = useState(() => {
    let tokenizer: ReturnType<typeof embedderTokenizer> | null = null;
    return new OtherWorkspaceIndexes({
      open: (workspaceId) => buildRef.current.sources.openSilently(workspaceId),
      async createIndex(workspaceId, provider) {
        const source = getFileSystemProviderV2(provider);
        if (!source) return null;
        const { worker: option, embedder: profile, persist: keeps } = buildRef.current;
        const embedding = option ? profile : null;
        tokenizer ??= embedderTokenizer(embedding);
        const [module, shape] = await Promise.all([loadWorkspaceIndexModule(), tokenizer]);
        const store = option
          ? workerStore(module, option, workspaceId, keeps(workspaceId), embedding, shape, false)
          : null;
        return module.createWorkspaceIndex({ workspaceId, source, ...(store ?? {}) });
      },
    });
  });
  // Declared first, so on a remount it is set up again by the effects below.
  useEffect(() => () => controller.reset(), [controller]);

  useEffect(() => {
    controller.setActive(activeWorkspaceId);
  }, [controller, activeWorkspaceId]);

  useEffect(() => {
    controller.setEnabled(enabled);
  }, [controller, enabled]);

  // Listed again as search turns to every workspace, so one whose folder has
  // gone, or come back, since search opened is left out or included.
  useEffect(() => {
    if (!listing) return;
    let cancelled = false;
    buildRef.current.sources
      .listWorkspaces()
      .then((workspaces) => {
        if (!cancelled) controller.setWorkspaces(workspaces);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [controller, listing, enabled, activeWorkspaceId, listKey]);

  useEffect(() => {
    const onVisibilityChange = () => controller.setPaused(document.visibilityState === 'hidden');
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => document.removeEventListener('visibilitychange', onVisibilityChange);
  }, [controller]);

  return useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);
}
