/**
 * The `host.fsV2` IPC adapter: each channel of `FILE_SYSTEM_V2_CHANNELS`
 * mapped onto the owner-scoped `FileSystemV2IpcService`.
 *
 * Arguments arrive already validated by the channel table's parsers. This
 * module only scopes them to the calling renderer (an owner key per
 * WebContents, revoked when it navigates away, crashes or closes) and
 * resolves the workspace capability against the registered roots.
 *
 * No runtime Electron import: the registrar is passed in, so
 * `test/ipc-fs-v2.test.ts` drives every channel through a fake.
 */

import { randomUUID } from 'node:crypto';
import type { WebContents } from 'electron';
import { FILE_SYSTEM_V2_CHANNELS, FILE_SYSTEM_V2_EVENTS } from '@bendyline/docblocks/host/ipc';

import { FileSystemV2IpcService } from './filesystem-v2-ipc-service.js';
import type { ChannelRegistrar } from './ipc-channel-registrar.js';
import { bindOwnerGrantRevocation } from './owner-revocation.js';
import { getWorkspaceRoots } from './workspace-roots.js';

interface OwnerRecord {
  readonly key: string;
  readonly sender: WebContents;
}

export function registerFsV2Ipc(service: FileSystemV2IpcService, handle: ChannelRegistrar): void {
  const owners = new Map<number, OwnerRecord>();
  const channels = FILE_SYSTEM_V2_CHANNELS;

  const owner = (sender: WebContents): string => {
    const existing = owners.get(sender.id);
    if (existing) return existing.key;
    const record: OwnerRecord = { key: `${sender.id}:${randomUUID()}`, sender };
    owners.set(sender.id, record);
    bindOwnerGrantRevocation(sender, () => {
      if (owners.get(sender.id) !== record) return;
      owners.delete(sender.id);
      void service.disposeOwner(record.key);
    });
    return record.key;
  };

  handle(channels.open, (event, request) => {
    const workspace = getWorkspaceRoots().get(request.providerId);
    if (!workspace) throw new Error('Workspace capability is not registered');
    return service.open(owner(event.sender), request, workspace.rootPath);
  });
  handle(channels.stat, (event, instanceId, path) =>
    service.stat(owner(event.sender), instanceId, path),
  );
  handle(channels.readFile, (event, instanceId, path) =>
    service.readFile(owner(event.sender), instanceId, path),
  );
  handle(channels.readDirectory, (event, instanceId, path) =>
    service.readDirectory(owner(event.sender), instanceId, path),
  );
  handle(channels.beginEnumerate, (event, instanceId, path) =>
    service.beginEnumerate(owner(event.sender), instanceId, path),
  );
  handle(channels.continueEnumerate, (event, instanceId, cursor) =>
    service.continueEnumerate(owner(event.sender), instanceId, cursor),
  );
  handle(channels.closeEnumerate, (event, instanceId, cursor) =>
    service.closeEnumerate(owner(event.sender), instanceId, cursor),
  );
  handle(channels.writeFile, (event, instanceId, path, data, options) =>
    service.writeFile(owner(event.sender), instanceId, path, data, options),
  );
  handle(channels.createDirectory, (event, instanceId, path, options) =>
    service.createDirectory(owner(event.sender), instanceId, path, options),
  );
  handle(channels.remove, (event, instanceId, path, options) =>
    service.remove(owner(event.sender), instanceId, path, options),
  );
  handle(channels.move, (event, instanceId, oldPath, newPath, options) =>
    service.move(owner(event.sender), instanceId, oldPath, newPath, options),
  );
  handle(channels.snapshot, (event, instanceId) =>
    service.snapshot(owner(event.sender), instanceId),
  );
  handle(channels.beginRead, (event, instanceId, path) =>
    service.beginRead(owner(event.sender), instanceId, path),
  );
  handle(channels.readChunk, (event, instanceId, transferId, offset) =>
    service.readChunk(owner(event.sender), instanceId, transferId, offset),
  );
  handle(channels.beginWrite, (event, instanceId, path, size, options) =>
    service.beginWrite(owner(event.sender), instanceId, path, size, options),
  );
  handle(channels.writeChunk, (event, instanceId, transferId, offset, data) =>
    service.writeChunk(owner(event.sender), instanceId, transferId, offset, data),
  );
  handle(channels.finishWrite, (event, instanceId, transferId) =>
    service.finishWrite(owner(event.sender), instanceId, transferId),
  );
  handle(channels.closeTransfer, (event, instanceId, transferId) =>
    service.closeTransfer(owner(event.sender), instanceId, transferId),
  );
  handle(channels.watchSubscribe, (event, instanceId, subscriptionId) => {
    const sender = event.sender;
    return service.watchSubscribe(owner(sender), instanceId, subscriptionId, (message) => {
      if (!sender.isDestroyed()) sender.send(FILE_SYSTEM_V2_EVENTS.watchMessage.name, message);
    });
  });
  handle(channels.watchUnsubscribe, (event, instanceId, subscriptionId) =>
    service.watchUnsubscribe(owner(event.sender), instanceId, subscriptionId),
  );
  handle(channels.dispose, (event, instanceId) => service.dispose(owner(event.sender), instanceId));
}
