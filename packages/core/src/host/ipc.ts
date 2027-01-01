/**
 * `@bendyline/docblocks/host/ipc` — the desktop host's IPC channels as data.
 *
 * Electron transport detail, kept off the root and `host` entry points: only
 * the desktop main process and preload import it. Every desktop channel is
 * defined here; `packages/desktop/test/ipc-channel-table.test.ts` fails if
 * main or the preload spells one as a string.
 */

import { APP_CHANNEL_TABLES, APP_EVENT_TABLES } from './app-channel-registry.js';
import type { HostChannel, HostEvent } from './ipc-channels.js';

export {
  INVALID_ARGUMENT_COUNT,
  channelArgumentCounts,
  hostChannel,
  hostEvent,
  type ChannelArguments,
  type ChannelResult,
  type HostChannel,
  type HostEvent,
  type WireParser,
} from './ipc-channels.js';
export {
  CLIPBOARD_CHANNELS,
  DIAGNOSTICS_CHANNELS,
  DIAGNOSTICS_EVENTS,
  FFMPEG_CHANNELS,
  FILE_SYSTEM_V2_CHANNELS,
  FILE_SYSTEM_V2_EVENTS,
  SHELL_CHANNELS,
  wireCheckedByHandler,
  wireCreateDirectoryOptions,
  wireFileSystemOpenRequest,
  wireIdentifier,
  wireMoveOptions,
  wireOptionalWorkspacePath,
  wireRemoveOptions,
  wireText,
  wireTransferSize,
  wireWorkspacePath,
  wireWriteOptions,
} from './host-channels.js';
export {
  EMBEDDINGS_CHANNELS,
  EXPORTS_CHANNELS,
  EXTERNAL_CHANNELS,
  LIFECYCLE_EVENTS,
  MENU_EVENTS,
  NOTIFICATIONS_CHANNELS,
  OPEN_EVENTS,
  TRAY_CHANNELS,
  UPDATER_CHANNELS,
  UPDATER_EVENTS,
  WORKSPACES_CHANNELS,
  wireBoolean,
  wireRequired,
} from './app-channels.js';
export {
  AI_CHANNELS,
  AI_EVENTS,
  AI_KIT_CHANNEL_PREFIX,
  GIT_CHANNELS,
  GIT_EVENTS,
  SPEECH_CHANNELS,
  SPEECH_EVENTS,
} from './feature-channels.js';

/** Every request/response channel, for registration and parity checks. */
export const HOST_IPC_CHANNELS: readonly HostChannel[] = Object.freeze(
  APP_CHANNEL_TABLES.flatMap((table) => Object.values(table)),
);

/** Every one-way message, in either direction. */
export const HOST_IPC_EVENTS: readonly HostEvent<unknown>[] = Object.freeze(
  APP_EVENT_TABLES.flatMap((table) => Object.values(table)),
);

/** Namespaces defined here; no desktop adapter may spell one of their channels. */
export const TABLE_NAMESPACES: readonly string[] = Object.freeze(
  [...new Set([...HOST_IPC_CHANNELS, ...HOST_IPC_EVENTS].map((c) => c.name.split(':')[0]!))].sort(),
);
