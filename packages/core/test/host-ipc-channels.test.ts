import { expect } from 'chai';
import {
  CLIPBOARD_CHANNELS,
  FILE_SYSTEM_V2_CHANNELS,
  HOST_IPC_CHANNELS,
  HOST_IPC_EVENTS,
  INVALID_ARGUMENT_COUNT,
  SHELL_CHANNELS,
  TABLE_NAMESPACES,
  channelArgumentCounts,
  hostChannel,
} from '../src/host/ipc.js';
import { HOST_WIRE_LIMITS } from '../src/host/wire-policy.js';

function rejects(run: () => unknown, pattern: RegExp): void {
  expect(run).to.throw(pattern);
}

describe('host IPC channels as data', () => {
  it('names every channel once per direction, inside a namespace the table owns', () => {
    // An event may share its name with the request channel it reports on
    // (ai:status is both a request and a push); Electron keeps them apart.
    for (const list of [HOST_IPC_CHANNELS, HOST_IPC_EVENTS]) {
      const names = list.map((channel) => channel.name);
      expect(new Set(names).size).to.equal(names.length);
    }
    const names = [...HOST_IPC_CHANNELS, ...HOST_IPC_EVENTS].map((channel) => channel.name);
    for (const name of names) {
      expect(TABLE_NAMESPACES, name).to.include(name.split(':')[0]);
    }
  });

  it('checks the argument count, then each argument, before a handler runs', () => {
    const stat = FILE_SYSTEM_V2_CHANNELS.stat;
    expect(channelArgumentCounts(stat)).to.deep.equal([2]);
    expect(stat.parse(['instance-1', 'notes/a.md'])).to.deep.equal(['instance-1', 'notes/a.md']);
    rejects(() => stat.parse(['instance-1']), new RegExp(INVALID_ARGUMENT_COUNT));
    rejects(() => stat.parse(['instance-1', 'a.md', 'extra']), new RegExp(INVALID_ARGUMENT_COUNT));
    rejects(() => stat.parse(['', 'a.md']), /Invalid provider instance/);
    rejects(() => stat.parse([42, 'a.md']), /Invalid provider instance/);
    // Paths are canonicalized in main; traversal never reaches a handler.
    expect(stat.parse(['i', '/notes\\a.md'])[1]).to.equal('notes/a.md');
    rejects(() => stat.parse(['i', '../../etc/passwd']), /./);
    rejects(() => stat.parse(['i', 'C:/Windows']), /./);
  });

  it('lets trailing options be left off, and validates them when present', () => {
    const write = FILE_SYSTEM_V2_CHANNELS.writeFile;
    expect(channelArgumentCounts(write)).to.deep.equal([3, 4]);
    const bytes = new Uint8Array([1]);
    expect(write.parse(['i', 'a.md', bytes])).to.deep.equal(['i', 'a.md', bytes, undefined]);
    expect(
      write.parse(['i', 'a.md', bytes, { mode: 'create', createParents: true }])[3],
    ).to.deep.equal({ mode: 'create', createParents: true });
    rejects(() => write.parse(['i', 'a.md', bytes, { mode: 'clobber' }]), /write mode/);
    rejects(() => write.parse(['i', 'a.md', bytes, { surprise: 1 }]), /write options/);
    rejects(() => write.parse(['i', 'a.md', bytes, { expectedVersion: '' }]), /version/);
  });

  it('bounds transfer offsets and sizes', () => {
    const chunk = FILE_SYSTEM_V2_CHANNELS.readChunk;
    expect(chunk.parse(['i', 't', 0])).to.deep.equal(['i', 't', 0]);
    for (const offset of [-1, 1.5, Number.NaN, '0', 2 ** 40]) {
      rejects(() => chunk.parse(['i', 't', offset]), /transfer size or offset/);
    }
  });

  it('accepts only an exact open request', () => {
    const open = FILE_SYSTEM_V2_CHANNELS.open;
    const request = { instanceId: 'i', providerId: 'ws', label: 'Docs' };
    expect(open.parse([request])).to.deep.equal([request]);
    rejects(() => open.parse([{ ...request, rootPath: '/etc' }]), /open request/);
    rejects(() => open.parse([{ ...request, label: '' }]), /provider label/);
  });

  it('roots an omitted reveal path, and bounds clipboard text', () => {
    expect(SHELL_CHANNELS.revealInFolder.parse(['ws'])).to.deep.equal(['ws', '']);
    expect(SHELL_CHANNELS.revealInFolder.parse(['ws', 'a/b.md'])).to.deep.equal(['ws', 'a/b.md']);
    expect(CLIPBOARD_CHANNELS.writeText.parse(['hello'])).to.deep.equal(['hello']);
    rejects(
      () =>
        CLIPBOARD_CHANNELS.writeText.parse(['x'.repeat(HOST_WIRE_LIMITS.documentCharacters + 1)]),
      /clipboard text/,
    );
  });

  it('refuses malformed channel definitions', () => {
    expect(() => hostChannel('no-namespace', [])).to.throw(/channel name/);
    expect(() => hostChannel('ns:ok', [], 1)).to.throw(/optional/);
  });
});
