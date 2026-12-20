# Voice notes

Talk instead of typing. A voice note is a recording that becomes a Markdown
document in the Unfiled drawer, with its audio in the document's `_files`
folder. Once it is saved it can be transcribed into the document, cleaned up,
and played back from any word.

## What a voice note is

Nothing marks a document as a voice note. It is an ordinary document whose
recording is its **narration**, named by the same line Squisq's recorder and
teleprompter write:

```markdown
# Voice note, 3 Dec 2026, 14:05

{[audio src="Voice note 2026-12-03 14.05_files/audio/voice-note-20261203-140512.m4a" anchor=document]}
```

- The file is `Unfiled/Voice note 2026-12-03 14.05.md` (local time, no `:`,
  numbered `(2)` past a name already taken). The audio sits in its companion
  folder under `audio/`, so moving or filing the note carries it.
- Because the recording is the document narration, the top drawer shows it,
  and slideshow, captions and video export treat it like any recorded take.
- A document "waits for its words" while it has nothing but headings, media
  lines and frontmatter (`hasNoBodyText`).
- **Code:** `@bendyline/docblocks/voice-notes` (`packages/core/src/voice-notes/`)
  for the Markdown, the transcript format and the recording drafts;
  `packages/react/src/VoiceNotes/` for everything else.

## Recording

`#<workspace>/:voice-note` is the recorder page: one large button (Record,
then Pause and Resume), the time, a level meter, **Done** and **Discard this
recording** (asked first past five seconds), a microphone picker once the
microphone has been allowed, and whether to chime. Space pauses and resumes.

- **Ways in:** the Voice note button in Home's and the Unfiled page's header,
  the Voice note card in the New document gallery, and Home's Modules (until
  this device has saved a note, `preferences/voice-notes.ts`). Offered
  wherever the pages work (a workspace with an index), recording is allowed
  (`allowRecording`), and the browser has `getUserMedia` and `MediaRecorder`.
  VS Code has no pages and no recording.
- **One file.** A single `MediaRecorder` on one microphone stream, so Pause
  and Resume continue the same file. AAC in MP4 (`.m4a`) is preferred because
  every device plays it; where the browser cannot encode AAC (Firefox, Linux
  Chromium, Playwright's Chromium) it records Opus in WebM. 64 kbps mono, with
  echo cancellation and noise suppression (`web-voice-recorder.ts`).
- **The recording belongs to the app**, not the page
  (`voice-note-session.ts`, `voice-note-store.ts`). Leaving the page keeps it
  going; a floating "Recording 3:07" chip leads back. It floats rather than
  sitting in the sidebar because on a phone the sidebar is a closed drawer.
- **Nothing is lost to a crash.** Every four seconds the encoded audio is
  appended to a draft on this device (IndexedDB `docblocks-voice-notes`,
  exact-shape parsed, at most eight drafts and 600 MB each). Nothing reaches
  the workspace until Done, so Discard has nothing to clean up there, and a
  draft never syncs. A draft left by a crash or reload is offered on the
  recorder page: "Save it as a note" or "Discard it".
- **Done** writes the audio first and the note second, and removes the audio
  again if the note cannot be written (`PageActions.saveVoiceNote`). If saving
  fails the recording stays, so Done can be pressed again.
- **The microphone going away** (unplugged, revoked) ends the recording; what
  was recorded can still be saved. The system taking it (a call, Siri, the app
  leaving the screen, seen as the track muting) pauses it, and Resume goes on.
  Notes end at four hours.
- **The screen is kept awake** while a note is open (`holdScreenWakeLock`).
- **Chimes** (`chimes.ts`): short Web Audio tones for start, pause, resume,
  done and a problem, synthesized so there is nothing to download. They play
  while the recorder is not capturing, so a chime never lands in the note. On
  WebKit the page's audio session is `play-and-record` while a note is open,
  so they are heard in headphones.
- **Media keys:** `navigator.mediaSession` play/pause/stop handlers pause and
  resume where the platform routes them to the page. Most platforms only do
  that for a page that is playing audio, so on phones this needs the native
  recorder (see [Not built yet](#not-built-yet)).

## Transcribing

The row above a voice note (`VoiceNoteStrip.tsx`, in Squisq's document header
slot) leads with **Transcribe** until the note has words: or with **Set up
dictation** when the model is missing, or with where transcription works when
this device has no recognizer (the site).

- The recording is decoded at 16 kHz and cut at quiet moments into pieces of
  at most 29 seconds (`speech-pieces.ts`; Squisq's own cutter is not public).
  Each piece goes to the dictation recognizer with `timestamps: true`, and the
  end of the text so far as its prompt (`transcribe-voice-note.ts`).
- The words go in after the narration line as escaped prose, in paragraphs
  broken at pauses of 1.6 seconds or more, or at a sentence end past 700
  characters (`transcript-paragraphs.ts`).
- Beside the recording go two files:
  - `<audio>.transcript.json`: what the recognizer heard, segment by segment
    and word by word, on the recording's timeline (`VoiceNoteTranscript`,
    version 1, exact-shape parsed). Written first, so timings can always be
    rebuilt once the words are in.
  - `<audio>.timing.json`: Squisq's v3 timing sidecar, matched to the
    document's own words by Squisq's `alignTranscript`
    (`voice-note-timings.ts`, `method: 'transcript-align'`).
- The job belongs to the app (`useTranscriptionJob`): switching documents
  leaves it running. Its writes look up the shell's gateway when they run, so
  the note is changed through the session only while it is the open document,
  and through storage otherwise.
- On a phone the recognizer stops while the app is off screen; a piece that
  fails then is tried again once the app is back (`watchPageInterruptions`).
- Decoding holds the whole recording in memory, so notes up to an hour are
  transcribed for now.

## Clean up notes

**Clean up notes…** in the AI menu, the editor's context menu, and the voice
note row (`engine/src/ai/notes-cleanup.ts`, `CleanUpNotesDialog.tsx`). It works on
any document; it is tuned for speech.

1. **The quick pass, no AI:** Text from narration's rules
   (`cleanNarrationText`: "um", "uh", "ah", adjacent repeats, pause dots,
   transcript cues) plus "erm" and "hmm", stutters ("th- the") and two or
   three words said twice ("I think I think").
2. **AI, when it is ready and ticked:** each plain paragraph, one at a time,
   with Text from narration's transcript prompt (`narrationRewriteRequest`,
   `purpose: 'chat'`, `searchKnowledge: false`). A paragraph with its own
   formatting is left to the quick pass, and one whose rewrite fails, is cut
   off, or lands outside 50–115% of its length keeps its text.

Both edit paragraph text only, located by source position, and reparse their
result: if anything but prose would change, nothing does. The dialog shows the
paragraphs that change; **Apply** keeps a version of the text before, edits
through the editor's `replaceAll` (one undo step), and matches the timings
again from the kept transcript, since a cleanup easily changes more words
than re-anchoring tolerates.

The whole document is cleaned; Squisq's selection does not report source
offsets, so a selection-only cleanup waits on that.

## Playing from a word

**Play from here** in the editor's context menu (Write view) and **Play** in
the voice note row play the narration from the word under the pointer or the
caret, and the word being spoken is highlighted as it plays
(`useNarrationPlayback.ts`). Works for any document whose narration has a
timing sidecar: voice notes, recorded takes, generated narration.

- The editor's words are read from Squisq's Write view (the public
  `tiptapEditor`) and lined up with the sidecar's words in order
  (`word-times.ts`): a word still there keeps its time, a word typed since
  takes the time of the word before it.
- The highlight uses the CSS Custom Highlight API
  (`::highlight(db-narration-word)`), which paints over the page without
  touching the editor's DOM or document, so typing, undo and saving are
  unaffected.

## Not built yet

- **The native phone recorder.** In the phone apps the recorder runs in the
  web view today, which keeps the screen awake but cannot record with it
  locked, and does not receive AirPods or headset button presses. That needs
  a native recorder behind a new optional `host.voiceRecorder`: on iOS an
  `AVAudioSession` in `.playAndRecord` with `UIBackgroundModes: audio`, an
  AAC recorder and `MPRemoteCommandCenter`; on Android a microphone
  foreground service with a `MediaSession`. Both store reviews need a
  justification for it.
- A seekable `.m4a` from a recording: Chromium's MediaRecorder writes
  fragmented MP4 and WebM without a duration index, so seeking in a long note
  can be slow. A remux at Done needs an MP4/WebM muxer as a direct dependency.
- Transcribing past an hour (a windowed decoder), and in languages other than
  English (the dictation models are English only).
- Recording more into a finished note (one recording per note, by decision).
- Moving the transcription and the spoken-cleanup rules into Squisq, where
  "Update timings from audio" and the Transform menu could share them.

## Testing

- Core: `packages/core/test/voice-notes.test.ts` (drafts, transcript format,
  Markdown).
- React: `packages/react/test/voice-notes.test.ts` (pieces, paragraphs, word
  timeline, the session over a fake recorder and an in-memory draft store,
  saving a note, transcription over a fake recognizer) and
  `notes-cleanup.test.ts`.
