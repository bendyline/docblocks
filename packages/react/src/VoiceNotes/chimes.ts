/**
 * Short tones that say what the recorder just did, for someone who is not
 * looking at the screen: the phone is in a pocket and the person hears them
 * in their headphones.
 *
 * Synthesized with Web Audio rather than shipped as files, so there is
 * nothing to download or precache. The recorder plays them only while it is
 * not capturing, so a chime never lands in the note.
 */

export type ChimeKind = 'start' | 'pause' | 'resume' | 'done' | 'problem';

interface Tone {
  /** Hz. */
  readonly frequency: number;
  /** Seconds after the chime begins. */
  readonly at: number;
  readonly duration: number;
}

/** Rising for going, falling for stopping; a low pair for a problem. */
const CHIMES: Record<ChimeKind, readonly Tone[]> = {
  start: [
    { frequency: 660, at: 0, duration: 0.12 },
    { frequency: 990, at: 0.11, duration: 0.16 },
  ],
  resume: [
    { frequency: 660, at: 0, duration: 0.09 },
    { frequency: 990, at: 0.08, duration: 0.12 },
  ],
  pause: [
    { frequency: 880, at: 0, duration: 0.1 },
    { frequency: 587, at: 0.09, duration: 0.16 },
  ],
  done: [
    { frequency: 784, at: 0, duration: 0.1 },
    { frequency: 988, at: 0.09, duration: 0.1 },
    { frequency: 1319, at: 0.18, duration: 0.2 },
  ],
  problem: [
    { frequency: 330, at: 0, duration: 0.16 },
    { frequency: 262, at: 0.17, duration: 0.24 },
  ],
};

/** How long a chime lasts, in milliseconds. */
export function chimeDurationMs(kind: ChimeKind): number {
  return Math.ceil(Math.max(...CHIMES[kind].map((tone) => tone.at + tone.duration)) * 1000) + 30;
}

let context: AudioContext | null = null;

function audioContext(): AudioContext | null {
  if (context) return context;
  const Constructor =
    typeof AudioContext !== 'undefined'
      ? AudioContext
      : (globalThis as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Constructor) return null;
  try {
    context = new Constructor();
  } catch {
    return null;
  }
  return context;
}

/**
 * Play a chime and resolve once it has finished. Never rejects: a device
 * that cannot play one simply stays quiet.
 */
export async function playChime(kind: ChimeKind): Promise<void> {
  const audio = audioContext();
  if (!audio) return;
  try {
    if (audio.state === 'suspended') await audio.resume();
    const start = audio.currentTime + 0.01;
    for (const tone of CHIMES[kind]) {
      const oscillator = audio.createOscillator();
      const gain = audio.createGain();
      oscillator.type = 'sine';
      oscillator.frequency.value = tone.frequency;
      const from = start + tone.at;
      const to = from + tone.duration;
      // A short attack and an exponential tail, so no tone clicks.
      gain.gain.setValueAtTime(0.0001, from);
      gain.gain.exponentialRampToValueAtTime(0.18, from + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001, to);
      oscillator.connect(gain).connect(audio.destination);
      oscillator.start(from);
      oscillator.stop(to + 0.02);
    }
  } catch {
    return;
  }
  await new Promise<void>((resolve) => setTimeout(resolve, chimeDurationMs(kind)));
}
