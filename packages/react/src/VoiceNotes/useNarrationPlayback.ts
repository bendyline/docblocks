/**
 * Play a document's narration recording from any word, and follow along.
 *
 * Squisq exposes its Write view's Tiptap editor; this reads words and
 * positions from it, never changes it. The word being spoken is shown with
 * the CSS Custom Highlight API, which paints over the page without touching
 * the editor's DOM or document, so typing, undo and saving are unaffected.
 *
 * Works for any document whose narration has a timing sidecar: voice notes,
 * recorded takes, generated narration.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { timingPathFor } from '@bendyline/docblocks/voice-notes';
import type { ContentContainer } from '@bendyline/squisq/storage';
import type { MediaProvider } from '@bendyline/squisq/schemas';
import type { useEditorContext } from '@bendyline/squisq-editor-react';
import {
  buildWordTimeline,
  splitWords,
  timedWordsOf,
  type PlacedWord,
  type TimedWord,
  type WordTimeline,
} from './word-times.js';

type TiptapEditor = NonNullable<ReturnType<typeof useEditorContext>['tiptapEditor']>;
type ProseNode = TiptapEditor['state']['doc'];

/** The CSS highlight's name; `docblocks.css` styles `::highlight(db-narration-word)`. */
export const NARRATION_WORD_HIGHLIGHT = 'db-narration-word';
/** Start a moment early, so the first word is heard whole. */
const LEAD_IN_SEC = 0.15;
const MEDIA_ANNOTATION = /^\s*\{\[[^\]]*\]\}\s*$/;

/** Every word in the editor, with its document positions. Media lines are skipped. */
export function editorWords(doc: ProseNode): PlacedWord[] {
  const words: PlacedWord[] = [];
  doc.descendants((node, pos) => {
    if (!node.isTextblock) return true;
    if (MEDIA_ANNOTATION.test(node.textContent)) return false;
    let text = '';
    const positions: number[] = [];
    node.forEach((child, offset) => {
      const start = pos + 1 + offset;
      if (child.isText && child.text) {
        for (let index = 0; index < child.text.length; index += 1) positions.push(start + index);
        text += child.text;
      } else {
        // An inline picture or a line break ends a word.
        positions.push(start);
        text += ' ';
      }
    });
    for (const word of splitWords(text)) {
      words.push({ text: word.text, from: positions[word.from]!, to: positions[word.to - 1]! + 1 });
    }
    return false;
  });
  return words;
}

/** The index of the word at `pos`, or of the next word after it. */
export function wordIndexAtPosition(words: readonly PlacedWord[], pos: number): number {
  let low = 0;
  let high = words.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (words[middle]!.to <= pos) low = middle + 1;
    else high = middle;
  }
  return Math.min(low, words.length - 1);
}

function highlights(): HighlightRegistry | null {
  return typeof CSS !== 'undefined' && 'highlights' in CSS && typeof Highlight !== 'undefined'
    ? CSS.highlights
    : null;
}

function clearHighlight(): void {
  highlights()?.delete(NARRATION_WORD_HIGHLIGHT);
}

function showWord(editor: TiptapEditor, word: PlacedWord): void {
  const registry = highlights();
  if (!registry) return;
  try {
    const start = editor.view.domAtPos(word.from);
    const end = editor.view.domAtPos(word.to);
    const range = document.createRange();
    range.setStart(start.node, start.offset);
    range.setEnd(end.node, end.offset);
    registry.set(NARRATION_WORD_HIGHLIGHT, new Highlight(range));
    const rect = range.getBoundingClientRect();
    if (rect.height > 0 && (rect.top < 0 || rect.bottom > window.innerHeight)) {
      const element = start.node instanceof Element ? start.node : start.node.parentElement;
      element?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }
  } catch {
    // Positions from before an edit that removed them; the next word repaints.
  }
}

export interface NarrationPlaybackInput {
  readonly editor: TiptapEditor | null;
  /** The narration recording, as the document references it. */
  readonly src: string | null;
  readonly container: ContentContainer | null;
  readonly mediaProvider: MediaProvider | null;
  /** Changes when the document's media or sidecars change. */
  readonly mediaRevision: number;
}

export interface NarrationPlayback {
  /** Timings were found, so playback can start from a word. */
  readonly available: boolean;
  readonly playing: boolean;
  /** A recording is loaded (playing or paused). */
  readonly active: boolean;
  /** Play from the word at a document position, or from the start when null. */
  playFrom(pos: number | null): Promise<void>;
  /** Play from the word under a point on screen (a right-click). */
  playFromPoint(clientX: number, clientY: number): Promise<void>;
  togglePause(): void;
  back(seconds: number): void;
  stop(): void;
}

export function useNarrationPlayback(input: NarrationPlaybackInput): NarrationPlayback {
  const { editor, src, container, mediaProvider, mediaRevision } = input;
  const [timed, setTimed] = useState<TimedWord[] | null>(null);
  const [playing, setPlaying] = useState(false);
  const [active, setActive] = useState(false);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const timelineRef = useRef<{ words: PlacedWord[]; timeline: WordTimeline } | null>(null);
  const lastWordRef = useRef(-1);

  // Read the timings whenever the recording or its sidecar may have changed.
  useEffect(() => {
    setTimed(null);
    if (!src || !container) return;
    let live = true;
    void (async () => {
      try {
        const bytes = await container.readFile(timingPathFor(src));
        if (!bytes || !live) return;
        const { parseNarrationTimingJson } = await import('@bendyline/squisq/narration');
        const timing = parseNarrationTimingJson(bytes);
        if (!live || !timing || timing.bookmarks.length === 0) return;
        setTimed(timedWordsOf(timing.sourceText, timing.bookmarks));
      } catch {
        // No timings: "Play from here" is simply not offered.
      }
    })();
    return () => {
      live = false;
    };
  }, [src, container, mediaRevision]);

  const stop = useCallback(() => {
    const audio = audioRef.current;
    audioRef.current = null;
    if (audio) {
      audio.pause();
      audio.removeAttribute('src');
      audio.load();
    }
    timelineRef.current = null;
    lastWordRef.current = -1;
    clearHighlight();
    setPlaying(false);
    setActive(false);
  }, []);

  // A different document or recording stops playback.
  useEffect(() => stop, [stop, src, editor]);

  const rebuildTimeline = useCallback(() => {
    if (!editor || !timed) return null;
    const words = editorWords(editor.state.doc);
    const timeline = buildWordTimeline(words, timed);
    timelineRef.current = { words, timeline };
    return timelineRef.current;
  }, [editor, timed]);

  // Edits while playing move words; line them up again shortly after.
  useEffect(() => {
    if (!editor || !active) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const onUpdate = () => {
      if (timer !== null) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        lastWordRef.current = -1;
        rebuildTimeline();
      }, 300);
    };
    editor.on('update', onUpdate);
    return () => {
      if (timer !== null) clearTimeout(timer);
      editor.off('update', onUpdate);
    };
  }, [editor, active, rebuildTimeline]);

  const follow = useCallback(() => {
    const audio = audioRef.current;
    const current = timelineRef.current;
    if (!audio || !current || !editor) return;
    const index = current.timeline.wordAt(audio.currentTime + 0.05);
    if (index === lastWordRef.current) return;
    lastWordRef.current = index;
    const word = index >= 0 ? current.words[index] : undefined;
    if (word) showWord(editor, word);
    else clearHighlight();
  }, [editor]);

  const startAt = useCallback(
    async (seconds: number) => {
      if (!src || !mediaProvider) return;
      let audio = audioRef.current;
      if (!audio) {
        const url = await mediaProvider.resolveUrl(src).catch(() => null);
        if (!url) return;
        audio = new Audio();
        audio.preload = 'auto';
        audio.src = url;
        audio.addEventListener('timeupdate', follow);
        audio.addEventListener('play', () => setPlaying(true));
        audio.addEventListener('pause', () => setPlaying(false));
        audio.addEventListener('ended', () => {
          setPlaying(false);
          clearHighlight();
          lastWordRef.current = -1;
        });
        audioRef.current = audio;
        setActive(true);
      }
      audio.currentTime = Math.max(0, seconds - LEAD_IN_SEC);
      lastWordRef.current = -1;
      try {
        await audio.play();
      } catch {
        stop();
      }
    },
    [src, mediaProvider, follow, stop],
  );

  const playFrom = useCallback(
    async (pos: number | null) => {
      const current = rebuildTimeline();
      if (!current || current.timeline.matched === 0) return;
      const index = pos === null ? 0 : wordIndexAtPosition(current.words, pos);
      await startAt(current.timeline.timeOf(index) ?? 0);
    },
    [rebuildTimeline, startAt],
  );

  const playFromPoint = useCallback(
    async (clientX: number, clientY: number) => {
      const at = editor?.view.posAtCoords({ left: clientX, top: clientY });
      await playFrom(at ? at.pos : (editor?.state.selection.from ?? null));
    },
    [editor, playFrom],
  );

  const togglePause = useCallback(() => {
    const audio = audioRef.current;
    if (!audio) return;
    if (audio.paused) void audio.play().catch(() => stop());
    else audio.pause();
  }, [stop]);

  const back = useCallback((seconds: number) => {
    const audio = audioRef.current;
    if (audio) audio.currentTime = Math.max(0, audio.currentTime - seconds);
  }, []);

  return {
    available: editor !== null && timed !== null && timed.length > 0 && mediaProvider !== null,
    playing,
    active,
    playFrom,
    playFromPoint,
    togglePause,
    back,
    stop,
  };
}
