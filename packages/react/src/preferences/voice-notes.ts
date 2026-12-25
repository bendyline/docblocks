/**
 * Voice note preferences, per browser profile: whether the recorder chimes,
 * which microphone it used last, and whether this device has recorded a note
 * yet (Home offers Voice notes as a module until it has).
 */

const CHIMES_KEY = 'docblocks:voiceNotes:chimes';
const MICROPHONE_KEY = 'docblocks:voiceNotes:microphone';
const USED_KEY = 'docblocks:voiceNotes:used';

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string | null): void {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // ignore unavailable storage
  }
}

/** On by default; stored only when turned off. */
export function loadVoiceNoteChimes(): boolean {
  return read(CHIMES_KEY) !== 'off';
}

export function saveVoiceNoteChimes(on: boolean): void {
  write(CHIMES_KEY, on ? null : 'off');
}

/** The microphone chosen last, or null for the system's default. */
export function loadVoiceNoteMicrophone(): string | null {
  const value = read(MICROPHONE_KEY);
  return value && value.length <= 512 ? value : null;
}

export function saveVoiceNoteMicrophone(deviceId: string | null): void {
  write(MICROPHONE_KEY, deviceId && deviceId !== 'default' ? deviceId : null);
}

export function loadVoiceNotesUsed(): boolean {
  return read(USED_KEY) === 'yes';
}

export function saveVoiceNotesUsed(): void {
  write(USED_KEY, 'yes');
}
