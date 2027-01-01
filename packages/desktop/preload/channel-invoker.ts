/**
 * The preload half of channels defined as data in
 * `@bendyline/docblocks/host/ipc`. A bridge function is `invoker(channel)`:
 * the channel name comes from the same definition main registers, and the
 * compiler checks its argument and result types against the
 * `DocBlocksHost*API` interface it is assigned to.
 */

import { ipcRenderer } from 'electron';
import type { HostChannel, HostEvent } from '@bendyline/docblocks/host/ipc';

/**
 * What a caller sends. Main canonicalizes strings (a workspace path becomes a
 * branded `WorkspacePath` there), so the renderer may pass plain strings.
 */
type CallerArguments<Args extends readonly unknown[]> = {
  [K in keyof Args]: Args[K] extends string ? string : Args[K];
};

export function invoker<Args extends readonly unknown[], Result>(
  channel: HostChannel<Args, Result>,
): (...args: CallerArguments<Args>) => Promise<Result> {
  return (...args) => ipcRenderer.invoke(channel.name, ...args) as Promise<Result>;
}

/** Subscribe to a main → renderer event. Returns an unsubscribe function. */
export function listen<Payload>(
  event: HostEvent<Payload>,
  listener: (payload: Payload) => void,
): () => void {
  const handler = (_event: Electron.IpcRendererEvent, payload: Payload) => listener(payload);
  ipcRenderer.on(event.name, handler);
  return () => ipcRenderer.removeListener(event.name, handler);
}

/** Send a renderer → main notice; nothing comes back. */
export function notify<Payload>(event: HostEvent<Payload>, payload: Payload): void {
  ipcRenderer.send(event.name, payload);
}
