/**
 * The browser's own recorder, for a voice note: one `MediaRecorder` on one
 * microphone stream, so Pause and Resume continue a single file.
 *
 * AAC in MP4 (`.m4a`) is preferred because every device plays it; where the
 * browser cannot encode AAC (Firefox, Linux Chromium, Playwright's Chromium)
 * it records Opus in WebM instead. Encoded audio is handed over every few
 * seconds, so the session can keep it on the device as it goes.
 */

/** In order of preference; the first the browser can record wins. */
export const VOICE_NOTE_MIME_CANDIDATES = [
  'audio/mp4;codecs=mp4a.40.2',
  'audio/mp4',
  'audio/webm;codecs=opus',
  'audio/webm',
  'audio/ogg;codecs=opus',
] as const;

/** How often encoded audio is handed over, in milliseconds. */
export const VOICE_NOTE_CHUNK_MS = 4_000;

/** Speech-sized: plenty for a voice, about 29 MB an hour. */
const AUDIO_BITS_PER_SECOND = 64_000;

export interface VoiceRecorderFormat {
  /** As the recorder reports it, or the chosen candidate. */
  readonly mimeType: string;
  /** With its dot. */
  readonly extension: string;
}

/** The extension a recording in `mimeType` is saved with. */
export function extensionForMimeType(mimeType: string): string {
  const type = mimeType.toLowerCase();
  if (type.startsWith('audio/mp4') || type.startsWith('audio/aac')) return '.m4a';
  if (type.startsWith('audio/ogg')) return '.ogg';
  if (type.startsWith('audio/mpeg')) return '.mp3';
  return '.webm';
}

/** The first format this browser can record, or null when it cannot record audio. */
export function chooseVoiceRecorderFormat(
  isTypeSupported: (type: string) => boolean = (type) =>
    typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(type),
): VoiceRecorderFormat | null {
  for (const candidate of VOICE_NOTE_MIME_CANDIDATES) {
    let supported = false;
    try {
      supported = isTypeSupported(candidate);
    } catch {
      // Older Safari threw on codec strings it did not know; keep looking.
    }
    if (supported) return { mimeType: candidate, extension: extensionForMimeType(candidate) };
  }
  return null;
}

/** Whether this browser can record a voice note at all. */
export function canRecordVoiceNotes(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    typeof navigator.mediaDevices?.getUserMedia === 'function' &&
    typeof MediaRecorder !== 'undefined'
  );
}

export interface VoiceRecorderEvents {
  /** Encoded audio, in order. The last piece arrives before `finish` resolves. */
  readonly onChunk: (data: Blob) => void;
  /** The system took the microphone (a call, the app leaving the screen). */
  readonly onInterrupted: () => void;
  /** The microphone went away or the recorder failed; nothing more will be recorded. */
  readonly onEnded: (cause: 'microphone-lost' | 'failed') => void;
}

export interface VoiceRecorder {
  readonly format: VoiceRecorderFormat;
  /** The microphone actually used, when the browser says. */
  readonly deviceId: string | null;
  start(): void;
  pause(): void;
  resume(): void;
  /** The current input level (RMS, roughly 0–0.3 for speech). */
  level(): number;
  /** Stop, hand over the last audio, and let the microphone go. */
  finish(): Promise<void>;
  /** Let the microphone go without waiting for the last audio. */
  cancel(): void;
}

function microphoneConstraints(deviceId: string | null): MediaStreamConstraints {
  return {
    audio: {
      ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
      channelCount: 1,
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
    },
    video: false,
  };
}

/** A plain sentence for a microphone request that failed. */
export function describeMicrophoneError(error: unknown): string {
  const name = error instanceof DOMException || error instanceof Error ? error.name : '';
  switch (name) {
    case 'NotAllowedError':
    case 'SecurityError':
      return 'DocBlocks isn’t allowed to use the microphone. Allow it in your settings, then try again.';
    case 'NotFoundError':
    case 'OverconstrainedError':
      return 'No microphone was found. Connect one, or choose another, and try again.';
    case 'NotReadableError':
    case 'AbortError':
      return 'The microphone is busy in another app. Close it there and try again.';
    default:
      return 'The microphone could not be started. Try again.';
  }
}

/**
 * Open the microphone and prepare a recorder on it. Rejects with a plain
 * sentence when the microphone cannot be used.
 */
export async function openWebVoiceRecorder(
  deviceId: string | null,
  events: VoiceRecorderEvents,
): Promise<VoiceRecorder> {
  const format = chooseVoiceRecorderFormat();
  if (!format || !canRecordVoiceNotes()) {
    throw new Error('This browser can’t record audio.');
  }
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia(microphoneConstraints(deviceId));
  } catch (error: unknown) {
    // A remembered microphone that has gone away: fall back to the default one.
    if (deviceId && error instanceof DOMException && error.name === 'OverconstrainedError') {
      return openWebVoiceRecorder(null, events);
    }
    throw new Error(describeMicrophoneError(error));
  }
  const track = stream.getAudioTracks()[0] ?? null;
  let recorder: MediaRecorder;
  try {
    recorder = new MediaRecorder(stream, {
      mimeType: format.mimeType,
      audioBitsPerSecond: AUDIO_BITS_PER_SECOND,
    });
  } catch {
    try {
      recorder = new MediaRecorder(stream);
    } catch {
      for (const each of stream.getTracks()) each.stop();
      throw new Error('This browser can’t record audio.');
    }
  }
  const actual: VoiceRecorderFormat = recorder.mimeType
    ? { mimeType: recorder.mimeType, extension: extensionForMimeType(recorder.mimeType) }
    : format;

  // The level meter listens to the same stream; it never feeds the recording.
  let meter: {
    context: AudioContext;
    analyser: AnalyserNode;
    samples: Float32Array<ArrayBuffer>;
  } | null = null;
  try {
    const context = new AudioContext();
    const analyser = context.createAnalyser();
    analyser.fftSize = 1024;
    context.createMediaStreamSource(stream).connect(analyser);
    meter = { context, analyser, samples: new Float32Array(analyser.fftSize) };
  } catch {
    meter = null;
  }

  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    if (track) {
      track.onended = null;
      track.onmute = null;
    }
    for (const each of stream.getTracks()) each.stop();
    void meter?.context.close().catch(() => undefined);
  };

  recorder.ondataavailable = (event) => {
    if (event.data.size > 0) events.onChunk(event.data);
  };
  recorder.onerror = () => {
    events.onEnded('failed');
  };
  if (track) {
    track.onended = () => {
      if (!released) events.onEnded('microphone-lost');
    };
    track.onmute = () => {
      if (!released && recorder.state === 'recording') events.onInterrupted();
    };
  }

  return {
    format: actual,
    deviceId: track?.getSettings().deviceId ?? deviceId,
    start() {
      if (recorder.state === 'inactive') recorder.start(VOICE_NOTE_CHUNK_MS);
      void meter?.context.resume().catch(() => undefined);
    },
    pause() {
      if (recorder.state === 'recording') recorder.pause();
    },
    resume() {
      if (recorder.state === 'paused') recorder.resume();
      void meter?.context.resume().catch(() => undefined);
    },
    level() {
      if (!meter || recorder.state !== 'recording') return 0;
      meter.analyser.getFloatTimeDomainData(meter.samples);
      let sum = 0;
      for (const sample of meter.samples) sum += sample * sample;
      return Math.sqrt(sum / meter.samples.length);
    },
    finish() {
      if (recorder.state === 'inactive') {
        release();
        return Promise.resolve();
      }
      return new Promise<void>((resolve) => {
        recorder.onstop = () => {
          release();
          resolve();
        };
        try {
          recorder.stop();
        } catch {
          release();
          resolve();
        }
      });
    },
    cancel() {
      recorder.ondataavailable = null;
      recorder.onstop = null;
      try {
        if (recorder.state !== 'inactive') recorder.stop();
      } catch {
        // Already stopped.
      }
      release();
    },
  };
}
