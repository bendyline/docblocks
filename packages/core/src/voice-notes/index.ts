/**
 * Voice notes: recordings kept on the device while they are spoken, the
 * transcript kept beside each recording, and the Markdown a note is made of.
 */

export {
  VOICE_NOTE_DRAFT_LIMITS,
  VoiceNoteDraftError,
  createVoiceNoteDraftStore,
  parseVoiceNoteDraft,
  type VoiceNoteDraft,
  type VoiceNoteDraftStart,
  type VoiceNoteDraftStore,
} from './draft-store.js';
export {
  VOICE_NOTE_TRANSCRIPT_LIMITS,
  decodeVoiceNoteTranscript,
  encodeVoiceNoteTranscript,
  parseVoiceNoteTranscript,
  timingPathFor,
  transcriptPathFor,
  type VoiceNoteTranscript,
  type VoiceNoteTranscriptSegment,
  type VoiceNoteTranscriptWord,
} from './transcript.js';
export {
  documentNarrationSrc,
  hasNoBodyText,
  insertAfterNarrationLine,
  isNarrationLine,
  narrationLine,
  narrationLineSrc,
  voiceNoteFileStem,
  voiceNoteHeading,
  voiceNoteMarkdown,
} from './note-markdown.js';
