import { expect } from 'chai';
import type {
  IndexedDBFileSystemStore,
  IndexedDBFileSystemTransaction,
  IndexedDBFileSystemTransactionMode,
} from '../src/filesystem/indexeddb-store.js';
import {
  VOICE_NOTE_DRAFT_LIMITS,
  VoiceNoteDraftError,
  createVoiceNoteDraftStore,
  decodeVoiceNoteTranscript,
  documentNarrationSrc,
  encodeVoiceNoteTranscript,
  hasNoBodyText,
  insertAfterNarrationLine,
  isNarrationLine,
  narrationLine,
  narrationLineSrc,
  parseVoiceNoteDraft,
  parseVoiceNoteTranscript,
  timingPathFor,
  transcriptPathFor,
  voiceNoteFileStem,
  voiceNoteMarkdown,
  type VoiceNoteTranscript,
} from '../src/voice-notes/index.js';

/** A copy-on-write store: a failed transaction leaves nothing behind. */
class MemoryStore implements IndexedDBFileSystemStore {
  public values = new Map<string, unknown>();

  public async transaction<T>(
    mode: IndexedDBFileSystemTransactionMode,
    operation: (transaction: IndexedDBFileSystemTransaction) => Promise<T>,
  ): Promise<T> {
    const working = mode === 'readwrite' ? new Map(this.values) : this.values;
    const transaction: IndexedDBFileSystemTransaction = {
      get: async <V>(key: string) =>
        working.has(key) ? (structuredClone(working.get(key)) as V) : null,
      put: async <V>(key: string, value: V) => {
        working.set(key, structuredClone(value));
      },
      delete: async (key: string) => {
        working.delete(key);
      },
      keys: async () => [...working.keys()].sort(),
      hasKeyWithPrefix: async (prefix: string) =>
        [...working.keys()].some((key) => key.startsWith(prefix)),
    };
    const result = await operation(transaction);
    if (mode === 'readwrite') this.values = working;
    return result;
  }
}

const START = {
  workspaceId: 'ws-1',
  startedAt: 1_764_770_000_000,
  mimeType: 'audio/mp4;codecs=mp4a.40.2',
  extension: '.m4a',
};

describe('voice note drafts', () => {
  it('keeps pieces in order and reads them back', async () => {
    const backing = new MemoryStore();
    const store = createVoiceNoteDraftStore(backing);
    await store.begin({ id: 'a1', ...START });
    // Eleven pieces: lexical order of "10" before "2" must not reorder them.
    for (let seq = 0; seq < 11; seq += 1) {
      await store.append('a1', new Uint8Array([seq]), (seq + 1) * 5_000);
    }
    const read = await store.read('a1');
    expect(read?.chunks.map((chunk) => chunk[0])).to.deep.equal([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(read?.draft.durationMs).to.equal(55_000);
    expect(read?.draft.chunks).to.equal(11);
    expect(read?.draft.bytes).to.equal(11);
  });

  it('copies each piece, so a reused buffer cannot change what was kept', async () => {
    const store = createVoiceNoteDraftStore(new MemoryStore());
    await store.begin({ id: 'a1', ...START });
    const buffer = new Uint8Array([1, 2, 3]);
    await store.append('a1', buffer, 1_000);
    buffer.fill(9);
    expect([...((await store.read('a1'))?.chunks[0] ?? [])]).to.deep.equal([1, 2, 3]);
  });

  it('lists the newest first and forgets a removed one with its pieces', async () => {
    const backing = new MemoryStore();
    const store = createVoiceNoteDraftStore(backing);
    await store.begin({ id: 'old', ...START });
    await store.begin({ id: 'new', ...START, startedAt: START.startedAt + 1 });
    await store.append('old', new Uint8Array([1]), 1);
    expect((await store.list()).map((draft) => draft.id)).to.deep.equal(['new', 'old']);
    await store.remove('old');
    expect((await store.list()).map((draft) => draft.id)).to.deep.equal(['new']);
    expect([...backing.values.keys()].some((key) => key.includes('old'))).to.equal(false);
    // Removing again is not an error.
    await store.remove('old');
  });

  it('refuses a piece for a draft it does not have', async () => {
    const store = createVoiceNoteDraftStore(new MemoryStore());
    const error = await store.append('nope', new Uint8Array([1]), 1).catch((caught) => caught);
    expect(error).to.be.instanceOf(VoiceNoteDraftError);
    expect((error as VoiceNoteDraftError).code).to.equal('missing');
  });

  it('refuses more drafts than it keeps', async () => {
    const store = createVoiceNoteDraftStore(new MemoryStore());
    for (let index = 0; index < VOICE_NOTE_DRAFT_LIMITS.maxDrafts; index += 1) {
      await store.begin({ id: `d${index}`, ...START });
    }
    const error = await store.begin({ id: 'one-more', ...START }).catch((caught) => caught);
    expect((error as VoiceNoteDraftError).code).to.equal('too-many');
  });

  it('skips a damaged description rather than failing the list', async () => {
    const backing = new MemoryStore();
    const store = createVoiceNoteDraftStore(backing);
    await store.begin({ id: 'good', ...START });
    backing.values.set('draft/bad', '{"version":1');
    backing.values.set(
      'draft/extra',
      JSON.stringify({ ...(await store.list())[0], id: 'extra', more: 1 }),
    );
    expect((await store.list()).map((draft) => draft.id)).to.deep.equal(['good']);
  });

  it('parses only the exact shape', () => {
    const draft = {
      version: 1,
      id: 'a1',
      workspaceId: 'ws',
      startedAt: 1,
      updatedAt: 2,
      mimeType: 'audio/webm',
      extension: '.webm',
      durationMs: 0,
      chunks: 0,
      bytes: 0,
    };
    expect(parseVoiceNoteDraft(draft)).to.deep.equal(draft);
    expect(parseVoiceNoteDraft({ ...draft, version: 2 })).to.equal(null);
    expect(parseVoiceNoteDraft({ ...draft, id: '../x' })).to.equal(null);
    expect(parseVoiceNoteDraft({ ...draft, extension: 'webm' })).to.equal(null);
    expect(parseVoiceNoteDraft({ ...draft, bytes: -1 })).to.equal(null);
  });
});

describe('voice note transcripts', () => {
  const transcript: VoiceNoteTranscript = {
    version: 1,
    provider: 'docblocks-dictation',
    durationSec: 4,
    segments: [
      {
        start: 0,
        end: 1.5,
        text: ' Hello there.',
        words: [
          { start: 0, end: 0.6, text: 'Hello' },
          { start: 0.7, end: 1.5, text: 'there.' },
        ],
      },
      { start: 2, end: 3.8, text: 'Second part.' },
    ],
  };

  it('round-trips through bytes', () => {
    expect(decodeVoiceNoteTranscript(encodeVoiceNoteTranscript(transcript))).to.deep.equal(
      transcript,
    );
  });

  it('rejects unknown keys, reversed times and other versions', () => {
    expect(parseVoiceNoteTranscript({ ...transcript, extra: true })).to.equal(null);
    expect(parseVoiceNoteTranscript({ ...transcript, version: 2 })).to.equal(null);
    expect(
      parseVoiceNoteTranscript({ ...transcript, segments: [{ start: 2, end: 1, text: 'x' }] }),
    ).to.equal(null);
    expect(decodeVoiceNoteTranscript(new TextEncoder().encode('not json'))).to.equal(null);
  });

  it('names the sidecars beside the audio', () => {
    expect(transcriptPathFor('a_files/audio/x.m4a')).to.equal(
      'a_files/audio/x.m4a.transcript.json',
    );
    expect(timingPathFor('a_files/audio/x.m4a')).to.equal('a_files/audio/x.m4a.timing.json');
  });
});

describe('voice note Markdown', () => {
  it('quotes a path with spaces and reads it back', () => {
    const src = 'Voice note 2026-12-03 14.05_files/audio/voice-note.m4a';
    const line = narrationLine(src);
    expect(line).to.equal(`{[audio src="${src}" anchor=document]}`);
    expect(isNarrationLine(line)).to.equal(true);
    expect(narrationLineSrc(line)).to.equal(src);
  });

  it('leaves a plain path bare and unescapes quoted ones', () => {
    expect(narrationLine('a_files/audio/x.m4a')).to.equal(
      '{[audio src=a_files/audio/x.m4a anchor=document]}',
    );
    expect(narrationLineSrc('{[audio anchor=document src="say \\"hi\\".m4a"]}')).to.equal(
      'say "hi".m4a',
    );
  });

  it('only counts document-anchored audio as narration', () => {
    expect(isNarrationLine('{[audio src=x.m4a]}')).to.equal(false);
    expect(isNarrationLine('{[audio src=x.m4a anchor=documentary]}')).to.equal(false);
    expect(isNarrationLine('{[video src=x.mp4 anchor=document]}')).to.equal(false);
  });

  it('finds the narration below frontmatter', () => {
    const markdown = `---\ntitle: x\n---\n# Note\n\n${narrationLine('n_files/audio/a.m4a')}\n`;
    expect(documentNarrationSrc(markdown)).to.equal('n_files/audio/a.m4a');
    expect(documentNarrationSrc('# Nothing here\n')).to.equal(null);
  });

  it('says whether a note has words yet', () => {
    const note = voiceNoteMarkdown('Voice note', 'n_files/audio/a.m4a');
    expect(hasNoBodyText(note)).to.equal(true);
    expect(hasNoBodyText(`${note}\nHello.\n`)).to.equal(false);
    expect(hasNoBodyText('---\ntags: [a]\n---\n\n# Only a heading\n')).to.equal(true);
  });

  it('inserts paragraphs after the narration line, keeping what follows', () => {
    const note = voiceNoteMarkdown('Voice note', 'n_files/audio/a.m4a');
    const once = insertAfterNarrationLine(note, ['First.', 'Second.']);
    expect(once).to.equal(
      `# Voice note\n\n${narrationLine('n_files/audio/a.m4a')}\n\nFirst.\n\nSecond.\n`,
    );
    const typed = `${note}\nTyped later.\n`;
    expect(insertAfterNarrationLine(typed, ['Heard.'])).to.equal(
      `# Voice note\n\n${narrationLine('n_files/audio/a.m4a')}\n\nHeard.\n\nTyped later.\n`,
    );
    expect(insertAfterNarrationLine('# Plain\n', ['Words.'])).to.equal('# Plain\n\nWords.\n');
  });

  it('names a note from its local time without a colon', () => {
    expect(voiceNoteFileStem(new Date(2026, 11, 3, 9, 5))).to.equal('Voice note 2026-12-03 09.05');
  });
});
