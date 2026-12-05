/**
 * The page's audio session while narration plays.
 *
 * WebKit (Safari and WKWebView on iOS 16.4+) gives Web Audio the "ambient"
 * session by default, and the iPhone's Ring/Silent switch mutes that. Narration
 * played silently while its clock and segment counter kept moving. Read-aloud
 * is audio the listener asked for, so it takes the "playback" session, which
 * ignores the switch and pauses other apps' audio, as a podcast app does.
 * WebKit's Audio Session API (`navigator.audioSession`) is how a page asks for
 * that. Browsers without it, including Chromium, Electron and the Android
 * WebView, are unaffected.
 */

/** The slice of WebKit's `AudioSession` used here; not yet in TypeScript's DOM types. */
interface PageAudioSession {
  type: string;
}

function pageAudioSession(): PageAudioSession | null {
  if (typeof navigator === 'undefined') return null;
  const session: unknown = (navigator as Navigator & { audioSession?: unknown }).audioSession;
  if (!session || typeof session !== 'object' || !('type' in session)) return null;
  return typeof session.type === 'string' ? (session as PageAudioSession) : null;
}

let holds = 0;
/** The type the page had before the first hold, restored after the last. */
let previousType: string | null = null;

function setType(session: PageAudioSession, type: string): void {
  try {
    session.type = type;
  } catch {
    // A WebKit that rejects the type keeps its own choice.
  }
}

/**
 * Hold the page's audio session at "playback" until the returned function runs.
 * Holds nest: the page goes back to its earlier type when the last one ends.
 * Take the hold before creating the AudioContext, so its first sound is
 * already audible.
 */
export function holdPlaybackAudioSession(): () => void {
  const session = pageAudioSession();
  if (!session) return () => undefined;
  if (holds === 0) {
    previousType = session.type;
    setType(session, 'playback');
  }
  holds += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    holds -= 1;
    if (holds > 0) return;
    // If something else changed the type meanwhile, such as a recording, keep its change.
    if (previousType !== null && session.type === 'playback') setType(session, previousType);
    previousType = null;
  };
}
