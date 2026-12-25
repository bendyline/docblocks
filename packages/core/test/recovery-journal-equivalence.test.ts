import { expect } from 'chai';
import {
  DocumentRecoveryJournal,
  type DocumentRecoveryJournalOptions,
  type DocumentRecoveryStorage,
} from '../src/document/recovery-journal.js';
import { DocumentRecoveryJournal as ReferenceJournal } from './fixtures/recovery-journal-reference.js';

/**
 * The journal keeps each record's JSON and each stored item's parse, so that
 * a keystroke no longer stringifies the document several times over. Those
 * are caches and must change nothing a caller or the storage can see. This
 * replays random histories from several owners against the journal as it was
 * before (`fixtures/recovery-journal-reference.ts`) and the journal now, and
 * requires the same result from every call and the same storage after it.
 */

class ScriptedStorage implements DocumentRecoveryStorage {
  public readonly values = new Map<string, string>();
  /** setItem calls to refuse from now on, as a full quota does. */
  public failWrites = 0;

  public get length(): number {
    return this.values.size;
  }

  public key(index: number): string | null {
    return [...this.values.keys()][index] ?? null;
  }

  public getItem(key: string): string | null {
    return this.values.get(key) ?? null;
  }

  public setItem(key: string, value: string): void {
    if (this.failWrites > 0) {
      this.failWrites -= 1;
      throw new Error('quota exceeded');
    }
    this.values.set(key, value);
  }

  public removeItem(key: string): void {
    this.values.delete(key);
  }
}

/** Deterministic, so a failing seed can be replayed. */
function random(seed: number): () => number {
  let state = seed >>> 0 || 1;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 0x1_0000_0000;
  };
}

type Journal = Pick<
  DocumentRecoveryJournal,
  'write' | 'acknowledge' | 'acknowledgeRecord' | 'discard' | 'lookup' | 'list'
>;

interface Side {
  readonly storage: ScriptedStorage;
  /** The journal a recovering window reads through: every owner's records. */
  readonly reader: Journal;
  readonly owners: readonly Journal[];
}

const TARGETS = ['workspace:/a.md', 'workspace:/b.md', 'workspace:/notes/c.md'];
const OWNERS = ['owner-one', 'owner-two', 'owner-three'];
const DAY = 24 * 60 * 60 * 1000;

function side(
  create: (storage: ScriptedStorage) => DocumentRecoveryJournal | ReferenceJournal,
): Side {
  const storage = new ScriptedStorage();
  const reader = create(storage);
  return {
    storage,
    reader: reader as Journal,
    owners: OWNERS.map((owner) => reader.forOwner(owner) as Journal),
  };
}

function words(next: () => number, length: number): string {
  const vocabulary = ['alpha', 'beta', 'gamma', 'é', '漢字', '"quoted"', 'back\\slash', '\n', '😀'];
  let out = '';
  while (out.length < length) out += `${vocabulary[Math.floor(next() * vocabulary.length)]} `;
  return out;
}

type Step = (journal: Journal, journals: Side) => unknown;

/** One random operation, its every choice made here so both sides run the same thing. */
function randomStep(next: () => number, revisions: Map<string, number>, owner: number): Step {
  const target = TARGETS[Math.floor(next() * TARGETS.length)] as string;
  const roll = next();
  if (roll < 0.55) {
    const key = `${owner}:${target}`;
    // Mostly newer revisions; sometimes the same one again, or an older one.
    const previous = revisions.get(key) ?? 0;
    const revision = Math.max(0, previous + Math.floor(next() * 4) - 1);
    revisions.set(key, Math.max(previous, revision));
    const generation = next() < 0.1 ? 2 : 1;
    const content = words(next, Math.floor(next() * 700));
    const persistedContent = next() < 0.2 ? null : words(next, Math.floor(next() * 300));
    return (journal) =>
      journal.write({ targetKey: target, generation, revision, content, persistedContent });
  }
  if (roll < 0.65) {
    const persistedRevision = Math.floor(next() * 6);
    return (journal) =>
      journal.acknowledge({ targetKey: target, generation: 1, persistedRevision });
  }
  if (roll < 0.72) return (journal) => journal.discard(target);
  if (roll < 0.82) {
    // A window recovering a draft consumes exactly the record it was shown.
    const pick = next();
    return (journal, journals) => {
      const listed = journals.reader.list(target);
      const record = listed[Math.floor(pick * listed.length)];
      return record ? journal.acknowledgeRecord(record) : null;
    };
  }
  return (journal) => [journal.lookup(target), journal.list(), journal.list(target)];
}

function replay(seed: number, steps: number): void {
  const next = random(seed);
  let now = 1_000_000;
  // Small limits, so eviction, oversized records and quota failures all happen.
  const options: DocumentRecoveryJournalOptions = {
    now: () => now,
    maxEntries: 1 + Math.floor(next() * 4),
    maxStorageBytes: 2_000 + Math.floor(next() * 6_000),
    maxRecordBytes: 800 + Math.floor(next() * 3_000),
  };
  const before = side((storage) => new ReferenceJournal(storage, options));
  const after = side((storage) => new DocumentRecoveryJournal(storage, options));
  const revisions = new Map<string, number>();

  for (let index = 0; index < steps; index++) {
    // Time passes; now and then past the seven days a record is kept.
    if (next() < 0.1) now += next() < 0.3 ? 8 * DAY : Math.floor(next() * 60_000);
    const failWrites = next() < 0.05 ? 1 + Math.floor(next() * 2) : 0;
    const owner = Math.floor(next() * OWNERS.length);
    const step = randomStep(next, revisions, owner);
    const where = `seed ${seed}, step ${index}`;

    before.storage.failWrites = failWrites;
    after.storage.failWrites = failWrites;
    const expected = step(before.owners[owner] as Journal, before);
    const actual = step(after.owners[owner] as Journal, after);

    expect(actual, `${where}: result`).to.deep.equal(expected);
    expect([...after.storage.values], `${where}: storage`).to.deep.equal([
      ...before.storage.values,
    ]);
    expect(after.storage.failWrites, `${where}: writes attempted`).to.equal(
      before.storage.failWrites,
    );
  }
}

describe('DocumentRecoveryJournal matches the journal before its caches', () => {
  it('gives every caller and the storage exactly what it did, over random histories', () => {
    for (let seed = 1; seed <= 400; seed++) replay(seed, 80);
  });

  it('measures and writes a large document the same way', () => {
    // One record near the default limits, through the real sizes.
    for (let seed = 1; seed <= 3; seed++) {
      const big = 'x'.repeat(200_000 + seed);
      const results = [ReferenceJournal, DocumentRecoveryJournal].map((Implementation) => {
        const storage = new ScriptedStorage();
        const journal = new Implementation(storage, { now: () => 1_000 }).forOwner('owner');
        const outcomes = [1, 2, 3].map((revision) =>
          journal.write({
            targetKey: 'workspace:/big.md',
            generation: 1,
            revision,
            content: `${big}${revision}`,
            persistedContent: big,
          }),
        );
        return { outcomes, storage: [...storage.values], listed: journal.list() };
      });
      expect(results[1]).to.deep.equal(results[0]);
    }
  });
});
