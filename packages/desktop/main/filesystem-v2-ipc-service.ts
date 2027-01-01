import {
  FsError,
  serializeFsError,
  type FileSystemCreateDirectoryOptions,
  type FileSystemMoveOptions,
  type FileSystemRemoveOptions,
  type FileSystemWatchSubscription,
  type FileSystemWriteOptions,
  type FsOperation,
  type WorkspacePath,
} from '@bendyline/docblocks/filesystem';
import {
  FILE_SYSTEM_TRANSFER_LIMITS,
  HOST_WIRE_LIMITS,
  isBoundedBytePayload,
  type HostFileSystemV2OpenRequest,
  type HostFileSystemV2Result,
  type HostFileSystemV2WatchMessage,
} from '@bendyline/docblocks/host';

import { NodeWorkspaceFileSystemV2 } from './node-workspace-filesystem-v2.js';
import { FileSystemEnumerations } from './filesystem-enumerations.js';
import { FileSystemTransfers } from './filesystem-transfers.js';

interface ProviderRecord {
  readonly request: HostFileSystemV2OpenRequest;
  readonly rootPath: string;
  readonly provider: NodeWorkspaceFileSystemV2;
  readonly subscriptions: Map<string, FileSystemWatchSubscription>;
}

export type FileSystemV2ProviderFactory = (
  request: HostFileSystemV2OpenRequest,
  rootPath: string,
) => NodeWorkspaceFileSystemV2;

export type FileSystemV2WatchSender = (message: HostFileSystemV2WatchMessage) => void;

/**
 * Told what happens to workspace folders, for main-process features that
 * follow them (collecting the versions iCloud sets aside). Observers must not
 * throw; they never affect the result the renderer receives.
 */
export interface FileSystemV2Observer {
  /** A window opened a folder. Paired with one `closed` call. */
  opened?(rootPath: string): void;
  closed?(rootPath: string): void;
  /** A file was read, or a watcher reported it created or changed. */
  touched?(rootPath: string, itemPath: WorkspacePath): void;
}

/** Pure owner-scoped service used by the Electron IPC adapter and unit tests. */
export class FileSystemV2IpcService {
  private readonly records = new Map<string, ProviderRecord>();
  private readonly openings = new Map<string, Promise<ProviderRecord>>();
  private readonly closedOwners = new Set<string>();
  private readonly transfers = new FileSystemTransfers();
  private readonly enumerations = new FileSystemEnumerations();

  public constructor(
    private readonly providerFactory: FileSystemV2ProviderFactory = (request, rootPath) =>
      new NodeWorkspaceFileSystemV2(request.providerId, request.label, rootPath),
    private readonly observer: FileSystemV2Observer = {},
  ) {}

  public open(
    ownerId: string,
    request: HostFileSystemV2OpenRequest,
    rootPath: string,
  ): Promise<HostFileSystemV2Result<NodeWorkspaceFileSystemV2['capabilities']>> {
    return this.result('stat', null, null, async () => {
      if (this.closedOwners.has(ownerId)) {
        throw new FsError('closed', 'Filesystem IPC owner is closed.', { operation: 'stat' });
      }
      validateIdentifier(request.instanceId, 'provider instance');
      validateIdentifier(request.providerId, 'provider');
      if (!request.label || request.label.length > 1024) {
        throw new FsError('invalid-path', 'Invalid provider label.', { operation: 'stat' });
      }
      if (!rootPath || rootPath.includes('\0')) {
        throw new FsError('invalid-path', 'Invalid workspace root.', { operation: 'stat' });
      }

      const key = recordKey(ownerId, request.instanceId);
      const existing = this.records.get(key);
      if (existing) {
        assertSameProvider(existing, request, rootPath);
        return existing.provider.capabilities;
      }

      let opening = this.openings.get(key);
      if (!opening) {
        opening = this.openRecord(ownerId, key, request, rootPath);
        this.openings.set(key, opening);
      }
      try {
        const record = await opening;
        assertSameProvider(record, request, rootPath);
        return record.provider.capabilities;
      } finally {
        if (this.openings.get(key) === opening) this.openings.delete(key);
      }
    });
  }

  public stat(ownerId: string, instanceId: string, itemPath: WorkspacePath) {
    return this.withProvider(ownerId, instanceId, 'stat', itemPath, null, (provider) =>
      provider.stat(itemPath),
    );
  }

  /**
   * Answer a read in one round trip. The size is known here without another
   * message, so a file larger than one IPC message is begun as a read transfer
   * and its handle returned in place of the bytes.
   */
  public readFile(ownerId: string, instanceId: string, itemPath: WorkspacePath) {
    return this.withProvider(ownerId, instanceId, 'read', itemPath, null, async (provider) => {
      const stat = await provider.stat(itemPath);
      const read =
        stat?.kind === 'file' && stat.size > FILE_SYSTEM_TRANSFER_LIMITS.chunkBytes
          ? await this.transfers.beginRead(ownerId, instanceId, itemPath, provider)
          : await provider.readFile(itemPath);
      if (read) this.touched(ownerId, instanceId, itemPath);
      return read;
    });
  }

  public readDirectory(ownerId: string, instanceId: string, itemPath: WorkspacePath) {
    return this.withProvider(ownerId, instanceId, 'list', itemPath, null, (provider) =>
      provider.readDirectory(itemPath),
    );
  }

  public beginEnumerate(ownerId: string, instanceId: string, itemPath: WorkspacePath) {
    return this.withProvider(ownerId, instanceId, 'list', itemPath, null, (provider) =>
      this.enumerations.begin(ownerId, instanceId, provider, itemPath),
    );
  }

  public continueEnumerate(ownerId: string, instanceId: string, cursor: string) {
    return this.result('list', null, null, async () => {
      validateIdentifier(cursor, 'folder listing');
      this.requireRecord(ownerId, instanceId, 'list');
      return this.enumerations.next(ownerId, instanceId, cursor);
    });
  }

  public closeEnumerate(ownerId: string, instanceId: string, cursor: string) {
    return this.result('list', null, null, async () => {
      await this.enumerations.close(ownerId, instanceId, cursor);
      return null;
    });
  }

  public beginRead(ownerId: string, instanceId: string, itemPath: WorkspacePath) {
    return this.withProvider(ownerId, instanceId, 'read', itemPath, null, async (provider) => {
      const read = await this.transfers.beginRead(ownerId, instanceId, itemPath, provider);
      if (read) this.touched(ownerId, instanceId, itemPath);
      return read;
    });
  }

  public readChunk(ownerId: string, instanceId: string, transferId: string, offset: number) {
    return this.withProvider(ownerId, instanceId, 'read', null, null, () =>
      this.transfers.readChunk(ownerId, instanceId, transferId, offset),
    );
  }

  public beginWrite(
    ownerId: string,
    instanceId: string,
    itemPath: WorkspacePath,
    size: number,
    options?: FileSystemWriteOptions,
  ) {
    return this.withProvider(ownerId, instanceId, 'write', itemPath, null, () =>
      this.transfers.beginWrite(ownerId, instanceId, itemPath, size, options),
    );
  }

  public writeChunk(
    ownerId: string,
    instanceId: string,
    transferId: string,
    offset: number,
    data: unknown,
  ) {
    return this.withProvider(ownerId, instanceId, 'write', null, null, () =>
      this.transfers.writeChunk(ownerId, instanceId, transferId, offset, data),
    );
  }

  public finishWrite(ownerId: string, instanceId: string, transferId: string) {
    return this.withProvider(ownerId, instanceId, 'write', null, null, (provider) =>
      this.transfers.finishWrite(ownerId, instanceId, transferId, provider),
    );
  }

  public closeTransfer(ownerId: string, instanceId: string, transferId: string) {
    return this.result('dispose', null, null, async () => {
      await this.transfers.close(ownerId, instanceId, transferId);
      return null;
    });
  }

  public writeFile(
    ownerId: string,
    instanceId: string,
    itemPath: WorkspacePath,
    data: unknown,
    options?: FileSystemWriteOptions,
  ) {
    return this.withProvider(ownerId, instanceId, 'write', itemPath, null, async (provider) => {
      if (!isBoundedBytePayload(data)) {
        const isBytes = data instanceof ArrayBuffer || data instanceof Uint8Array;
        throw new FsError(
          isBytes ? 'quota-exceeded' : 'invalid-path',
          isBytes
            ? `This transfer exceeds ${HOST_WIRE_LIMITS.binaryBytes / (1024 * 1024)} MiB. Large files must use chunked transfers.`
            : 'Filesystem writes require an ArrayBuffer or Uint8Array.',
          { operation: 'write', path: itemPath },
        );
      }
      return provider.writeFile(itemPath, data, options);
    });
  }

  public createDirectory(
    ownerId: string,
    instanceId: string,
    itemPath: WorkspacePath,
    options?: FileSystemCreateDirectoryOptions,
  ) {
    return this.withProvider(ownerId, instanceId, 'create-directory', itemPath, null, (provider) =>
      provider.createDirectory(itemPath, options),
    );
  }

  public remove(
    ownerId: string,
    instanceId: string,
    itemPath: WorkspacePath,
    options?: FileSystemRemoveOptions,
  ) {
    return this.withProvider(ownerId, instanceId, 'remove', itemPath, null, (provider) =>
      provider.remove(itemPath, options),
    );
  }

  public move(
    ownerId: string,
    instanceId: string,
    oldPath: WorkspacePath,
    newPath: WorkspacePath,
    options?: FileSystemMoveOptions,
  ) {
    return this.withProvider(ownerId, instanceId, 'move', oldPath, newPath, (provider) =>
      provider.move(oldPath, newPath, options),
    );
  }

  public snapshot(ownerId: string, instanceId: string) {
    return this.withProvider(ownerId, instanceId, 'snapshot', null, null, (provider) =>
      provider.snapshot(),
    );
  }

  public watchSubscribe(
    ownerId: string,
    instanceId: string,
    subscriptionId: string,
    send: FileSystemV2WatchSender,
  ): Promise<HostFileSystemV2Result<null>> {
    return this.result('watch', null, null, async () => {
      validateIdentifier(subscriptionId, 'watch subscription');
      const record = this.requireRecord(ownerId, instanceId, 'watch');
      if (record.subscriptions.has(subscriptionId)) {
        throw new FsError('already-exists', 'Watch subscription already exists.', {
          operation: 'watch',
        });
      }

      const subscription = record.provider.watch(
        (event) => {
          if (event.kind === 'file' && event.type !== 'removed') {
            this.observer.touched?.(record.rootPath, event.destinationPath ?? event.path);
          }
          send({ instanceId, subscriptionId, kind: 'event', event });
        },
        {
          onError: (error) =>
            send({
              instanceId,
              subscriptionId,
              kind: 'error',
              error: serializeFsError(error, { operation: 'watch' }),
            }),
        },
      );
      record.subscriptions.set(subscriptionId, subscription);
      try {
        await subscription.ready;
      } catch (error: unknown) {
        record.subscriptions.delete(subscriptionId);
        await subscription.dispose();
        throw error;
      }
      return null;
    });
  }

  public watchUnsubscribe(
    ownerId: string,
    instanceId: string,
    subscriptionId: string,
  ): Promise<HostFileSystemV2Result<null>> {
    return this.result('watch', null, null, async () => {
      // Switching to an exported loose file or reloading can dispose the
      // provider before React cleans up its watchers. Teardown stays idempotent.
      const record = this.records.get(recordKey(ownerId, instanceId));
      if (!record) return null;
      const subscription = record.subscriptions.get(subscriptionId);
      if (!subscription) return null;
      record.subscriptions.delete(subscriptionId);
      await subscription.dispose();
      return null;
    });
  }

  public dispose(ownerId: string, instanceId: string): Promise<HostFileSystemV2Result<null>> {
    return this.result('dispose', null, null, async () => {
      const key = recordKey(ownerId, instanceId);
      const record = this.records.get(key);
      if (!record) return null;
      this.records.delete(key);
      this.observer.closed?.(record.rootPath);
      await this.transfers.dispose(ownerId, instanceId);
      await this.enumerations.dispose(ownerId, instanceId);
      await Promise.all([...record.subscriptions.values()].map((item) => item.dispose()));
      record.subscriptions.clear();
      await record.provider.dispose();
      return null;
    });
  }

  public async disposeOwner(ownerId: string): Promise<void> {
    this.closedOwners.add(ownerId);
    const openingPrefix = `${ownerId}\0`;
    await Promise.allSettled(
      [...this.openings.entries()]
        .filter(([key]) => key.startsWith(openingPrefix))
        .map(([, opening]) => opening),
    );
    const records = [...this.records.entries()].filter(([key]) => key.startsWith(`${ownerId}\0`));
    await Promise.all(
      records.map(async ([key, record]) => {
        this.records.delete(key);
        this.observer.closed?.(record.rootPath);
        await this.transfers.dispose(ownerId, record.request.instanceId);
        await this.enumerations.dispose(ownerId, record.request.instanceId);
        await record.provider.dispose();
      }),
    );
  }

  private withProvider<T>(
    ownerId: string,
    instanceId: string,
    operation: FsOperation,
    itemPath: WorkspacePath | null,
    destinationPath: WorkspacePath | null,
    work: (provider: NodeWorkspaceFileSystemV2) => Promise<T>,
  ): Promise<HostFileSystemV2Result<T>> {
    return this.result(operation, itemPath, destinationPath, () =>
      work(this.requireRecord(ownerId, instanceId, operation).provider),
    );
  }

  private async openRecord(
    ownerId: string,
    key: string,
    request: HostFileSystemV2OpenRequest,
    rootPath: string,
  ): Promise<ProviderRecord> {
    const provider = this.providerFactory(request, rootPath);
    try {
      await provider.initialize();
    } catch (error: unknown) {
      await provider.dispose();
      throw error;
    }
    if (this.closedOwners.has(ownerId)) {
      await provider.dispose();
      throw new FsError('closed', 'Filesystem IPC owner closed while opening.', {
        operation: 'stat',
      });
    }
    const record: ProviderRecord = { request, rootPath, provider, subscriptions: new Map() };
    this.records.set(key, record);
    this.observer.opened?.(rootPath);
    return record;
  }

  private touched(ownerId: string, instanceId: string, itemPath: WorkspacePath): void {
    const record = this.records.get(recordKey(ownerId, instanceId));
    if (record) this.observer.touched?.(record.rootPath, itemPath);
  }

  private requireRecord(
    ownerId: string,
    instanceId: string,
    operation: FsOperation,
  ): ProviderRecord {
    const record = this.records.get(recordKey(ownerId, instanceId));
    if (record) return record;
    throw new FsError('closed', 'Filesystem provider is not open.', { operation });
  }

  private async result<T>(
    operation: FsOperation,
    itemPath: WorkspacePath | null,
    destinationPath: WorkspacePath | null,
    work: () => Promise<T>,
  ): Promise<HostFileSystemV2Result<T>> {
    try {
      return { ok: true, value: await work() };
    } catch (error: unknown) {
      return {
        ok: false,
        error: serializeFsError(error, {
          operation,
          path: itemPath ?? undefined,
          destinationPath: destinationPath ?? undefined,
        }),
      };
    }
  }
}

function recordKey(ownerId: string, instanceId: string): string {
  return `${ownerId}\0${instanceId}`;
}

function validateIdentifier(value: string, label: string): void {
  if (!value || value.length > 256 || value.includes('\0')) {
    throw new FsError('invalid-path', `Invalid ${label} id.`, { operation: 'stat' });
  }
}

function assertSameProvider(
  record: ProviderRecord,
  request: HostFileSystemV2OpenRequest,
  rootPath: string,
): void {
  if (record.request.providerId === request.providerId && record.rootPath === rootPath) {
    return;
  }
  throw new FsError('already-exists', 'Provider instance id is already in use.', {
    operation: 'stat',
  });
}
