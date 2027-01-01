import { expect } from 'chai';
import {
  DocumentRecoveryOverflow,
  type DocumentRecoveryOverflowLifecycle,
  type DocumentRecoveryOverflowStorage,
  type StoredOverflowRecord,
} from '../src/document/recovery-overflow.js';

/** An asynchronous key-value store, as IndexedDB is, that counts its writes. */
class MemoryOverflowStorage implements DocumentRecoveryOverflowStorage {
  public readonly values = new Map<string, unknown>();
  public puts = 0;
  public failPuts = false;

  public async keys(): Promise<string[]> {
    await Promise.resolve();
    return [...this.values.keys()];
  }

  public async get(key: string): Promise<unknown> {
    await Promise.resolve();
    return this.values.get(key);
  }

  public async put(key: string, value: StoredOverflowRecord): Promise<void> {
    await Promise.resolve();
    if (this.failPuts) throw new Error('quota exceeded');
    this.puts += 1;
    this.values.set(key, structuredClone(value));
  }

  public async delete(key: string): Promise<void> {
    await Promise.resolve();
    this.values.delete(key);
  }
}

function lifecycle() {
  const listeners = new Map<string, Array<() => void>>();
  const target: DocumentRecoveryOverflowLifecycle = {
    addEventListener(type, listener) {
      listeners.set(type, [...(listeners.get(type) ?? []), listener]);
    },
  };
  return { target, fire: (type: string) => listeners.get(type)?.forEach((listener) => listener()) };
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function draft(revision: number, content: string, generation = 1) {
  return { targetKey: 'ws:/big.md', generation, revision, content, persistedContent: 'saved' };
}

describe('DocumentRecoveryOverflow', () => {
  it('writes the first draft at once, then at most once per interval, keeping the latest', async () => {
    const storage = new MemoryOverflowStorage();
    const overflow = new DocumentRecoveryOverflow(storage, { coalesceMs: 60, lifecycle: false });
    const owner = overflow.forOwner('owner-one');
    expect(owner.write(draft(1, 'a'))).to.equal(true);
    for (let revision = 2; revision <= 6; revision += 1)
      owner.write(draft(revision, 'a'.repeat(revision)));
    await wait(10);
    expect(storage.puts).to.equal(1);
    expect((await overflow.list('ws:/big.md'))[0]?.content).to.equal('a');

    await wait(80);
    expect(storage.puts).to.equal(2);
    const [stored] = await overflow.list('ws:/big.md');
    expect(stored).to.include({ revision: 6, content: 'aaaaaa', ownerId: 'owner-one' });
  });

  it('forgets drafts a save covers, and keeps a newer one', async () => {
    const storage = new MemoryOverflowStorage();
    const overflow = new DocumentRecoveryOverflow(storage, { coalesceMs: 50, lifecycle: false });
    const owner = overflow.forOwner('owner-one');
    owner.write(draft(1, 'first'));
    owner.write(draft(2, 'second'));
    // The save of revision 2 lands before the coalesced write: nothing is left to keep.
    owner.acknowledge({ targetKey: 'ws:/big.md', generation: 1, persistedRevision: 2 });
    await wait(80);
    expect(await overflow.list('ws:/big.md')).to.deep.equal([]);
    expect(storage.puts).to.equal(1);

    owner.write(draft(3, 'third'));
    await wait(80);
    owner.write(draft(4, 'fourth'));
    // A save of revision 3 must not remove the draft of revision 4.
    owner.acknowledge({ targetKey: 'ws:/big.md', generation: 1, persistedRevision: 3 });
    await owner.flush();
    expect((await overflow.list('ws:/big.md')).map((record) => record.revision)).to.deep.equal([4]);
    // Nor does a save of another generation remove anything.
    owner.acknowledge({ targetKey: 'ws:/big.md', generation: 2, persistedRevision: 9 });
    expect(await overflow.list('ws:/big.md')).to.have.length(1);
  });

  it('lists every owner’s draft newest first, and retires exactly a recovered one', async () => {
    let now = 1_000;
    const storage = new MemoryOverflowStorage();
    const overflow = new DocumentRecoveryOverflow(storage, {
      coalesceMs: 0,
      lifecycle: false,
      now: () => now,
    });
    const crashed = overflow.forOwner('owner-one');
    const other = overflow.forOwner('owner-two');
    crashed.write(draft(5, 'crashed draft'));
    now += 10;
    other.write(draft(2, 'other window'));
    await crashed.flush();
    const listed = await overflow.list('ws:/big.md');
    expect(listed.map((record) => record.ownerId)).to.deep.equal(['owner-two', 'owner-one']);

    const reopened = overflow.forOwner('owner-three');
    // A record that changed since it was listed is not removed.
    reopened.acknowledgeRecord({
      ...(listed[1] as StoredOverflowRecord),
      content: 'something else',
    });
    reopened.acknowledgeRecord(listed[0] as StoredOverflowRecord);
    expect((await overflow.list('ws:/big.md')).map((record) => record.ownerId)).to.deep.equal([
      'owner-one',
    ]);
  });

  it('drops expired, malformed and discarded drafts', async () => {
    let now = 1_000;
    const storage = new MemoryOverflowStorage();
    const overflow = new DocumentRecoveryOverflow(storage, {
      coalesceMs: 0,
      lifecycle: false,
      maxAgeMs: 1_000,
      now: () => now,
    });
    const owner = overflow.forOwner('owner-one');
    owner.write(draft(1, 'old'));
    await owner.flush();
    storage.values.set('owner-two|ws:/big.md', { content: 'not a record' });
    now += 2_000;
    expect(await overflow.list('ws:/big.md')).to.deep.equal([]);
    expect(storage.values.size).to.equal(0);

    owner.write({ ...draft(2, 'kept'), targetKey: 'ws:/other.md' });
    await owner.flush();
    owner.discard('ws:/other.md');
    expect(await overflow.list('ws:/other.md')).to.deep.equal([]);
  });

  it('keeps at most maxEntries drafts, dropping the oldest', async () => {
    let now = 1_000;
    const storage = new MemoryOverflowStorage();
    const overflow = new DocumentRecoveryOverflow(storage, {
      coalesceMs: 0,
      lifecycle: false,
      maxEntries: 2,
      now: () => now,
    });
    const owner = overflow.forOwner('owner-one');
    for (const name of ['a', 'b', 'c']) {
      now += 10;
      owner.write({ ...draft(1, name), targetKey: `ws:/${name}.md` });
      await owner.flush();
    }
    expect([...storage.values.keys()].sort()).to.deep.equal([
      'owner-one|ws:/b.md',
      'owner-one|ws:/c.md',
    ]);
  });

  it('writes pending drafts at once when the page is hidden or unloads', async () => {
    const storage = new MemoryOverflowStorage();
    const page = lifecycle();
    const overflow = new DocumentRecoveryOverflow(storage, {
      coalesceMs: 60_000,
      lifecycle: page.target,
    });
    const owner = overflow.forOwner('owner-one');
    owner.write(draft(1, 'first'));
    owner.write(draft(2, 'typed since'));
    await wait(5);
    expect(storage.puts).to.equal(1);
    page.fire('pagehide');
    await wait(5);
    expect((await overflow.list('ws:/big.md'))[0]?.content).to.equal('typed since');
  });

  it('refuses what it cannot keep, and survives a store that fails', async () => {
    const storage = new MemoryOverflowStorage();
    const overflow = new DocumentRecoveryOverflow(storage, {
      coalesceMs: 0,
      lifecycle: false,
      maxRecordCharacters: 10,
    });
    const owner = overflow.forOwner('owner-one');
    expect(owner.write(draft(1, 'far too long for the limit'))).to.equal(false);
    expect(() => overflow.forOwner('not an owner!')).to.throw('Invalid recovery owner');

    storage.failPuts = true;
    expect(owner.write(draft(2, 'short'))).to.equal(true);
    await owner.flush();
    storage.failPuts = false;
    owner.write(draft(3, 'later'));
    await owner.flush();
    expect((await overflow.list('ws:/big.md'))[0]?.content).to.equal('later');
  });
});
