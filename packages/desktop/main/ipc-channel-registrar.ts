/**
 * How an IPC adapter registers a channel from the table in
 * `@bendyline/docblocks/host/ipc`.
 *
 * Adapters receive the registrar instead of importing Electron, so a test can
 * pass a fake and drive every channel without launching the app. Production
 * passes `handleTrustedChannel` (ipc-authority.ts): sender check, argument
 * count, then the channel's own parsers, before the handler runs.
 */

import type { IpcMainInvokeEvent } from 'electron';
import type { HostChannel } from '@bendyline/docblocks/host/ipc';

/** The invoke event, sender checked; tests pass a fake with the fields a handler uses. */
export type ChannelEvent = IpcMainInvokeEvent;

export type ChannelHandler<Args extends readonly unknown[], Result> = (
  event: ChannelEvent,
  ...args: Args
) => Result | Promise<Result>;

export type ChannelRegistrar = <Args extends readonly unknown[], Result>(
  channel: HostChannel<Args, Result>,
  handler: ChannelHandler<Args, Result>,
) => void;
