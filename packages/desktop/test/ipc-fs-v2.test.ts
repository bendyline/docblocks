import { expect } from 'chai';
import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { FILE_SYSTEM_V2_CHANNELS, type HostChannel } from '@bendyline/docblocks/host/ipc';

import { FileSystemV2IpcService } from '../main/filesystem-v2-ipc-service.js';
import { registerFsV2Ipc } from '../main/ipc-fs-v2.js';
import type { ChannelEvent, ChannelRegistrar } from '../main/ipc-channel-registrar.js';
import { getWorkspaceRoots } from '../main/workspace-roots.js';

type Dispatch = (event: ChannelEvent, values: unknown[]) => Promise<unknown>;

/** Registers channels the way handleTrustedChannel does, minus Electron's sender check. */
function fakeRegistrar(): { registrar: ChannelRegistrar; channels: Map<string, Dispatch> } {
  const channels = new Map<string, Dispatch>();
  const registrar: ChannelRegistrar = (channel, handler) => {
    if (channels.has(channel.name)) throw new Error(`Registered twice: ${channel.name}`);
    channels.set(channel.name, async (event, values) =>
      handler(event, ...(channel as HostChannel<readonly unknown[], unknown>).parse(values)),
    );
  };
  return { registrar, channels };
}

class FakeSender extends EventEmitter {
  readonly sent: unknown[][] = [];
  destroyed = false;
  constructor(readonly id: number) {
    super();
  }
  isDestroyed(): boolean {
    return this.destroyed;
  }
  send(channel: string, ...args: unknown[]): void {
    this.sent.push([channel, ...args]);
  }
}

describe('fs v2 IPC adapter', () => {
  const roots = getWorkspaceRoots();
  let rootPath = '';
  const workspaceId = `ipc-adapter-${process.pid}`;

  beforeEach(async () => {
    rootPath = await fs.mkdtemp(path.join(os.tmpdir(), 'docblocks-ipc-adapter-'));
    roots.register(workspaceId, rootPath);
  });

  afterEach(async () => {
    roots.unregister(workspaceId);
    await fs.rm(rootPath, { recursive: true, force: true });
  });

  it('registers every channel of the table exactly once', () => {
    const { registrar, channels } = fakeRegistrar();
    registerFsV2Ipc(new FileSystemV2IpcService(), registrar);
    expect([...channels.keys()].sort()).to.deep.equal(
      Object.values(FILE_SYSTEM_V2_CHANNELS)
        .map((channel) => channel.name)
        .sort(),
    );
  });

  it('scopes providers to the calling renderer and revokes them when it goes away', async () => {
    const { registrar, channels } = fakeRegistrar();
    const service = new FileSystemV2IpcService();
    registerFsV2Ipc(service, registrar);
    const call = (sender: FakeSender, name: string, ...values: unknown[]) =>
      channels.get(name)!({ sender } as unknown as ChannelEvent, values) as Promise<{
        ok: boolean;
        value?: unknown;
        error?: { code: string };
      }>;
    await fs.writeFile(path.join(rootPath, 'note.md'), '# Note');
    const first = new FakeSender(1);
    const other = new FakeSender(2);
    const request = { instanceId: 'instance-a', providerId: workspaceId, label: 'Docs' };

    expect((await call(first, 'fs:v2:open', request)).ok).to.equal(true);
    const read = await call(first, 'fs:v2:readFile', 'instance-a', 'note.md');
    expect(read.ok).to.equal(true);
    expect(new TextDecoder().decode((read.value as { data: ArrayBuffer }).data)).to.equal('# Note');

    // Another renderer cannot use this one's provider instance.
    const stolen = await call(other, 'fs:v2:readFile', 'instance-a', 'note.md');
    expect(stolen.ok).to.equal(false);

    // A workspace main never registered is refused before any file is touched.
    let refused: unknown;
    try {
      await call(first, 'fs:v2:open', { ...request, instanceId: 'b', providerId: 'unknown' });
    } catch (error: unknown) {
      refused = error;
    }
    expect(String(refused)).to.match(/not registered/);

    // Bad arguments never reach the service.
    let invalid: unknown;
    try {
      await call(first, 'fs:v2:readFile', 'instance-a', '../outside.md');
    } catch (error: unknown) {
      invalid = error;
    }
    expect(invalid).to.be.instanceOf(Error);

    // The renderer crashed: its providers go with it.
    first.emit('render-process-gone');
    await new Promise((resolve) => setTimeout(resolve, 10));
    const afterCrash = await call(first, 'fs:v2:readFile', 'instance-a', 'note.md');
    expect(afterCrash.ok).to.equal(false);
  });
});
