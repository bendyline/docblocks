import { expect } from 'chai';
import { MemoryFileSystemProviderV2 } from '@bendyline/docblocks/filesystem/memory';
import { parseWorkspacePath, type FileSystemProvider } from '@bendyline/docblocks/filesystem';
import type {
  IndexedDBFileSystemStore,
  IndexedDBFileSystemTransaction,
  IndexedDBFileSystemTransactionMode,
} from '../../core/src/filesystem/indexeddb-store.js';
import {
  createVoiceNoteDraftStore,
  decodeVoiceNoteTranscript,
  documentNarrationSrc,
  narrationLine,
  voiceNoteMarkdown,
} from '@bendyline/docblocks/voice-notes';
import { createPageActions } from '../src/Home/page-actions.js';
import { createProviderTaskGateway } from '../src/Tasks/task-operations.js';
import { cutSpeechPieces } from '../src/VoiceNotes/speech-pieces.js';
import { transcriptParagraphs } from '../src/VoiceNotes/transcript-paragraphs.js';
import {
  placeSegments,
  resolveDocumentRelative,
  transcribeVoiceNote,
  type TranscriptionProgress,
} from '../src/VoiceNotes/transcribe-voice-note.js';
import {
  buildWordTimeline,
  matchWords,
  splitWords,
  timedWordsOf,
  wordKey,
} from '../src/VoiceNotes/word-times.js';
import {
  chooseVoiceRecorderFormat,
  extensionForMimeType,
  type VoiceRecorder,
  type VoiceRecorderEvents,
} from '../src/VoiceNotes/web-voice-recorder.js';
import {
  configureVoiceNoteSession,
  discardVoiceNote,
  finishVoiceNote,
  listUnsavedVoiceNotes,
  pauseVoiceNote,
  resumeVoiceNote,
  saveUnsavedVoiceNote,
  startVoiceNote,
  type FinishedVoiceNote,
} from '../src/VoiceNotes/voice-note-session.js';
import {
  IDLE_VOICE_NOTE,
  formatRecordingTime,
  getVoiceNoteSnapshot,
  isSilent,
} from '../src/VoiceNotes/voice-note-store.js';

const p = parseWorkspacePath;
const encode = (text: string) => new TextEncoder().encode(text);
const decode = (data: ArrayBuffer | Uint8Array) => new TextDecoder().decode(data);

class MemoryStore implements IndexedDBFileSystemStore {
  public values = new Map<string, unknown>();
  public async transaction<T>(
    mode: IndexedDBFileSystemTransactionMode,
    operation: (transaction: IndexedDBFileSystemTransaction) => Promise<T>,
  ): Promise<T> {
    const working = mode === 'readwrite' ? new Map(this.values) : this.values;
    const result = await operation({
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
    });
    if (mode === 'readwrite') this.values = working;
    return result;
  }
}

describe('voice notes: cutting speech into pieces', () => {
  const rate = 16_000;
  it('covers every sample in pieces of at most 29 seconds', () => {
    const pcm = new Float32Array(rate * 70).fill(0.2);
    const pieces = cutSpeechPieces(pcm, rate);
    expect(pieces[0]!.from).to.equal(0);
    expect(pieces[pieces.length - 1]!.to).to.equal(pcm.length);
    for (let index = 1; index < pieces.length; index += 1) {
      expect(pieces[index]!.from).to.equal(pieces[index - 1]!.to);
    }
    for (const piece of pieces) expect(piece.to - piece.from).to.be.at.most(rate * 29);
  });

  it('cuts at the quiet moment near the limit', () => {
    const pcm = new Float32Array(rate * 40).fill(0.3);
    // Silence from 25.0 to 25.3 seconds.
    pcm.fill(0, rate * 25, Math.floor(rate * 25.3));
    const [first] = cutSpeechPieces(pcm, rate);
    expect(first!.to / rate).to.be.within(25, 25.3);
  });

  it('folds a last scrap under a second into the piece before', () => {
    const pcm = new Float32Array(Math.floor(rate * 29.5)).fill(0.3);
    const pieces = cutSpeechPieces(pcm, rate);
    expect(pieces).to.have.length(1);
    expect(pieces[0]).to.deep.equal({ from: 0, to: pcm.length });
  });
});

describe('voice notes: paragraphs and placement', () => {
  it('starts a paragraph at a long pause and capitalizes it', () => {
    const paragraphs = transcriptParagraphs([
      { start: 0, end: 2, text: ' first thought.' },
      { start: 2.2, end: 4, text: 'still the first.' },
      { start: 6, end: 8, text: 'a new idea.' },
    ]);
    expect(paragraphs).to.deep.equal(['First thought. still the first.', 'A new idea.']);
  });

  it('places a piece on the recording timeline and clamps it', () => {
    const placed = placeSegments(
      {
        text: 'Hello there',
        segments: [
          {
            start: 0.5,
            end: 40,
            text: ' Hello there',
            words: [
              { start: 0.5, end: 0.9, text: ' Hello' },
              { start: 1, end: 1.4, text: ' there' },
            ],
          },
        ],
      },
      30,
      58,
    );
    expect(placed).to.deep.equal([
      {
        start: 30.5,
        end: 58,
        text: 'Hello there',
        words: [
          { start: 30.5, end: 30.9, text: 'Hello' },
          { start: 31, end: 31.4, text: 'there' },
        ],
      },
    ]);
    expect(placeSegments({ text: ' no times ' }, 2, 5)).to.deep.equal([
      { start: 2, end: 5, text: 'no times' },
    ]);
  });

  it('resolves a recording beside its note, never above the workspace', () => {
    expect(resolveDocumentRelative('Unfiled/Note.md', 'Note_files/audio/a.m4a')).to.equal(
      'Unfiled/Note_files/audio/a.m4a',
    );
    expect(resolveDocumentRelative('/Note.md', './Note_files/a.m4a')).to.equal('Note_files/a.m4a');
    expect(resolveDocumentRelative('Note.md', '../outside.m4a')).to.equal(null);
    expect(resolveDocumentRelative('Note.md', 'https://example.com/a.m4a')).to.equal(null);
  });
});

describe('voice notes: words and times', () => {
  it('compares words without case or punctuation', () => {
    expect(wordKey('Hello,')).to.equal('hello');
    expect(wordKey('Don’t')).to.equal("don't");
  });

  it('lines words up across an insertion and a deletion', () => {
    const screen = ['a', 'b', 'new', 'c', 'e'];
    const timed = ['a', 'b', 'c', 'd', 'e'];
    expect([...matchWords(screen, timed)]).to.deep.equal([0, 1, -1, 2, 4]);
  });

  it('times each screen word and finds the word playing', () => {
    const timed = timedWordsOf('Hello there world', [
      { charOffset: 0, time: 1 },
      { charOffset: 6, time: 2 },
      { charOffset: 12, time: 3 },
    ]);
    expect(timed.map((word) => word.time)).to.deep.equal([1, 2, 3]);
    const screen = splitWords('Hello there, lovely world.');
    const timeline = buildWordTimeline(screen, timed);
    expect(timeline.matched).to.equal(3);
    expect(timeline.timeOf(0)).to.equal(1);
    // "lovely" was typed since: it takes the time of the word before it.
    expect(timeline.timeOf(2)).to.equal(2);
    expect(timeline.wordAt(2.5)).to.equal(1);
    expect(timeline.wordAt(0.5)).to.equal(-1);
    expect(timeline.wordAt(9)).to.equal(3);
  });
});

describe('voice notes: recorder format', () => {
  it('prefers AAC and falls back to Opus in WebM', () => {
    expect(chooseVoiceRecorderFormat(() => true)).to.deep.equal({
      mimeType: 'audio/mp4;codecs=mp4a.40.2',
      extension: '.m4a',
    });
    expect(chooseVoiceRecorderFormat((type) => type.startsWith('audio/webm'))).to.deep.equal({
      mimeType: 'audio/webm;codecs=opus',
      extension: '.webm',
    });
    expect(chooseVoiceRecorderFormat(() => false)).to.equal(null);
    expect(extensionForMimeType('audio/ogg;codecs=opus')).to.equal('.ogg');
  });

  it('shows the time as a recorder would', () => {
    expect(formatRecordingTime(0)).to.equal('0:00');
    expect(formatRecordingTime(187_400)).to.equal('3:07');
    expect(formatRecordingTime(3_727_000)).to.equal('1:02:07');
  });

  it('notices when nothing reaches the microphone', () => {
    const quiet = { ...IDLE_VOICE_NOTE, phase: 'recording' as const, elapsedMs: 4_000 };
    expect(isSilent(quiet)).to.equal(true);
    // Just started: the meter has not filled yet.
    expect(isSilent({ ...quiet, elapsedMs: 1_000 })).to.equal(false);
    // One bar of sound in the window is enough.
    expect(isSilent({ ...quiet, levels: [...quiet.levels.slice(1), 0.4] })).to.equal(false);
    expect(isSilent({ ...quiet, phase: 'paused' })).to.equal(false);
  });
});

/** A recorder that hands over a chunk whenever asked, and on finish. */
class FakeRecorder implements VoiceRecorder {
  public readonly format = { mimeType: 'audio/webm;codecs=opus', extension: '.webm' };
  public readonly deviceId = null;
  public state: 'inactive' | 'recording' | 'paused' = 'inactive';
  public constructor(private readonly events: VoiceRecorderEvents) {}
  public start() {
    this.state = 'recording';
  }
  public pause() {
    this.state = 'paused';
  }
  public resume() {
    this.state = 'recording';
  }
  public level() {
    return 0.05;
  }
  public emit(text: string) {
    this.events.onChunk(new Blob([text]));
  }
  public async finish() {
    this.emit('|end');
    this.state = 'inactive';
  }
  public cancel() {
    this.state = 'inactive';
  }
}

describe('voice notes: the recording session', () => {
  let recorder: FakeRecorder | null = null;
  let drafts: ReturnType<typeof createVoiceNoteDraftStore>;

  beforeEach(() => {
    drafts = createVoiceNoteDraftStore(new MemoryStore());
    configureVoiceNoteSession({
      drafts,
      openRecorder: async (_deviceId, events) => {
        recorder = new FakeRecorder(events);
        return recorder;
      },
    });
  });

  afterEach(async () => {
    await discardVoiceNote();
    configureVoiceNoteSession({ drafts: null, openRecorder: null });
  });

  const start = () => startVoiceNote({ workspaceId: 'ws', deviceId: null, chimes: false });
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

  it('records, pauses, resumes and saves one file, then forgets the kept copy', async () => {
    await start();
    expect(getVoiceNoteSnapshot().phase).to.equal('recording');
    recorder!.emit('one');
    pauseVoiceNote();
    expect(getVoiceNoteSnapshot().phase).to.equal('paused');
    expect(recorder!.state).to.equal('paused');
    await resumeVoiceNote();
    expect(getVoiceNoteSnapshot().phase).to.equal('recording');
    recorder!.emit('|two');
    await settle();
    expect((await drafts.list())[0]?.chunks).to.equal(2);

    let saved: FinishedVoiceNote | null = null;
    const path = await finishVoiceNote(async (note) => {
      saved = note;
      return 'Unfiled/Voice note.md';
    });
    expect(path).to.equal('Unfiled/Voice note.md');
    expect(decode(saved!.data)).to.equal('one|two|end');
    expect(saved!.extension).to.equal('.webm');
    expect(getVoiceNoteSnapshot().phase).to.equal('idle');
    expect(await drafts.list()).to.deep.equal([]);
  });

  it('keeps the recording when saving fails, so Done can be pressed again', async () => {
    await start();
    recorder!.emit('words');
    expect(await finishVoiceNote(async () => null)).to.equal(null);
    expect(getVoiceNoteSnapshot().phase).to.equal('ended');
    expect(getVoiceNoteSnapshot().error).to.match(/Done/);
    expect(await finishVoiceNote(async () => 'Note.md')).to.equal('Note.md');
    expect(getVoiceNoteSnapshot().phase).to.equal('idle');
  });

  it('pauses itself when the system takes the microphone', async () => {
    let events: VoiceRecorderEvents | null = null;
    configureVoiceNoteSession({
      openRecorder: async (_deviceId, given) => {
        events = given;
        recorder = new FakeRecorder(given);
        return recorder;
      },
    });
    await start();
    events!.onInterrupted();
    expect(getVoiceNoteSnapshot().phase).to.equal('paused');
    expect(getVoiceNoteSnapshot().pausedBy).to.equal('interruption');
  });

  it('says why when the microphone cannot be opened', async () => {
    configureVoiceNoteSession({
      openRecorder: async () => {
        throw new Error('No microphone was found.');
      },
    });
    await start();
    expect(getVoiceNoteSnapshot().phase).to.equal('idle');
    expect(getVoiceNoteSnapshot().error).to.equal('No microphone was found.');
  });

  it('offers a recording left from before, and saves it', async () => {
    await drafts.begin({
      id: 'left',
      workspaceId: 'ws',
      startedAt: 1,
      mimeType: 'audio/webm',
      extension: '.webm',
    });
    await drafts.append('left', encode('kept audio'), 4_000);
    const waiting = await listUnsavedVoiceNotes();
    expect(waiting.map((draft) => draft.id)).to.deep.equal(['left']);
    let bytes = '';
    const path = await saveUnsavedVoiceNote('left', async (note) => {
      bytes = decode(note.data);
      return 'Note.md';
    });
    expect(path).to.equal('Note.md');
    expect(bytes).to.equal('kept audio');
    expect(await listUnsavedVoiceNotes()).to.deep.equal([]);
  });
});

describe('voice notes: saving a note', () => {
  it('writes the audio beside a note in the Unfiled drawer, named for its time', async () => {
    const v2 = new MemoryFileSystemProviderV2('voice-save', 'Voice');
    const reports: string[] = [];
    const actions = createPageActions({
      gateway: createProviderTaskGateway({ v2 } as unknown as FileSystemProvider),
      storage: v2,
      kindFolders: () => [],
      documentPaths: () => [],
      today: () => '2026-12-03',
      now: () => new Date(2026, 11, 3, 14, 5),
      confirmDelete: async () => true,
      report: (kind, message) => reports.push(`${kind}: ${message}`),
      changed: () => undefined,
      openDocument: () => undefined,
      openFolder: () => undefined,
    });
    const recordedAt = new Date(2026, 11, 3, 14, 5, 12);
    const path = await actions.saveVoiceNote({
      data: encode('audio-bytes'),
      extension: '.m4a',
      recordedAt,
      heading: 'Voice note, 3 Dec 2026',
    });
    expect(path).to.equal('Unfiled/Voice note 2026-12-03 14.05.md');
    const note = decode((await v2.readFile(p(path!)))!.data);
    const src = 'Voice note 2026-12-03 14.05_files/audio/voice-note-20261203-140512.m4a';
    expect(note).to.equal(voiceNoteMarkdown('Voice note, 3 Dec 2026', src));
    expect(documentNarrationSrc(note)).to.equal(src);
    const audio = await v2.readFile(p(`Unfiled/${src}`));
    expect(decode(audio!.data)).to.equal('audio-bytes');

    // A second note in the same minute is numbered, with its own folder.
    const second = await actions.saveVoiceNote({
      data: encode('more'),
      extension: '.m4a',
      recordedAt,
      heading: 'Voice note',
    });
    expect(second).to.equal('Unfiled/Voice note 2026-12-03 14.05 (2).md');
    expect(reports.every((line) => line.startsWith('success'))).to.equal(true);
  });
});

describe('voice notes: transcribing', () => {
  const OriginalContext = (globalThis as { OfflineAudioContext?: unknown }).OfflineAudioContext;
  const rate = 16_000;

  before(() => {
    // Four seconds of "speech": decoding is the browser's job, so a stand-in.
    (globalThis as { OfflineAudioContext?: unknown }).OfflineAudioContext = class {
      async decodeAudioData() {
        const pcm = new Float32Array(rate * 4).fill(0.2);
        return {
          duration: 4,
          numberOfChannels: 1,
          length: pcm.length,
          sampleRate: rate,
          getChannelData: () => pcm,
        };
      }
    };
  });

  after(() => {
    (globalThis as { OfflineAudioContext?: unknown }).OfflineAudioContext = OriginalContext;
  });

  it('puts the words after the narration line and keeps transcript and timings beside it', async () => {
    const src = 'Note_files/audio/voice-note.webm';
    let markdown = voiceNoteMarkdown('Voice note', src);
    const files = new Map<string, Uint8Array>([[`Unfiled/${src}`, encode('audio')]]);
    const progress: TranscriptionProgress['phase'][] = [];
    const result = await transcribeVoiceNote(
      {
        workspaceId: 'ws',
        path: 'Unfiled/Note.md',
        read: async () => markdown,
        rewrite: async (change) => {
          markdown = change(markdown);
        },
        readFile: async (path) => files.get(path) ?? null,
        writeFile: async (path, data) => {
          files.set(path, data);
        },
        provider: {
          id: 'fake-recognizer',
          async transcribe() {
            return {
              text: 'buy milk and call Sam about the lease',
              segments: [
                {
                  start: 0,
                  end: 3.5,
                  text: 'buy milk and call Sam about the lease',
                  words: 'buy milk and call Sam about the lease'.split(' ').map((text, index) => ({
                    start: index * 0.4,
                    end: index * 0.4 + 0.35,
                    text,
                  })),
                },
              ],
            };
          },
        },
      },
      new AbortController().signal,
      (next) => progress.push(next.phase),
    );
    expect(markdown).to.equal(
      `# Voice note\n\n${narrationLine(src)}\n\nBuy milk and call Sam about the lease\n`,
    );
    expect(result.words).to.equal(8);
    expect(result.timed).to.equal(true);
    const transcript = decodeVoiceNoteTranscript(files.get(`Unfiled/${src}.transcript.json`)!);
    expect(transcript?.provider).to.equal('fake-recognizer');
    expect(transcript?.segments[0]?.words).to.have.length(8);
    const timing = JSON.parse(decode(files.get(`Unfiled/${src}.timing.json`)!)) as {
      version: number;
      generator?: { method?: string };
    };
    expect(timing.version).to.equal(3);
    expect(timing.generator?.method).to.equal('transcript-align');
    expect(progress[0]).to.equal('reading');
    expect(progress).to.include('transcribing');
    expect(progress[progress.length - 1]).to.equal('writing');
  });

  it('says so when nothing was heard', async () => {
    const src = 'N_files/audio/a.webm';
    const error = await transcribeVoiceNote(
      {
        workspaceId: 'ws',
        path: 'N.md',
        read: async () => voiceNoteMarkdown('Voice note', src),
        rewrite: async () => undefined,
        readFile: async () => encode('audio'),
        writeFile: async () => undefined,
        provider: { id: 'quiet', transcribe: async () => ({ text: '' }) },
      },
      new AbortController().signal,
      () => undefined,
    ).catch((caught: unknown) => caught);
    expect((error as Error).message).to.match(/No speech/);
  });
});
