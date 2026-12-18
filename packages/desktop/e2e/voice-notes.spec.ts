/**
 * Voice notes through the whole desktop stack, on stand-in engines: Chromium's
 * fake microphone plays a WAV, and a fake whisper-server answers with word
 * timestamps. Recording, saving into the Unfiled drawer, transcribing with
 * timings, Clean up notes and playback are all real.
 */

import fs from 'node:fs';
import path from 'node:path';
import type { Page } from '@playwright/test';

import { expect, test } from './fixtures.js';
import { installFakeSpeechModels, writeFakeMicrophoneWav } from './fake-speech.js';

function filesUnder(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? filesUnder(full) : [full];
  });
}

async function clockSeconds(window: Page): Promise<number> {
  const text = await window.locator('.db-voice-clock').innerText();
  return text
    .split(':')
    .map(Number)
    .reduce((total, part) => total * 60 + part, 0);
}

test('records a voice note, transcribes it with timings, cleans it up and plays it', async ({
  launchApp,
  userDataDir,
  workspaceDir,
}) => {
  test.setTimeout(180_000);
  const env = installFakeSpeechModels(userDataDir);
  const microphone = writeFakeMicrophoneWav(path.join(userDataDir, 'microphone.wav'));
  const { window } = await launchApp(
    ['--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${microphone}`],
    {
      ...env,
      FAKE_WHISPER_TEXT: 'Um so the plan is to call the the plumber on Tuesday morning.',
    },
  );
  await window.waitForSelector('.db-shell', { timeout: 30_000 });

  // Home → Voice note.
  const places = window.getByRole('navigation', { name: 'Home and lists' });
  await places.getByRole('button', { name: 'Home' }).click();
  await window
    .getByRole('region', { name: 'Home' })
    .getByRole('button', { name: 'Voice note', exact: true })
    .click();
  const recorder = window.getByRole('region', { name: 'Voice note' });
  // The desktop app can transcribe, so the page says the note will be ready for it.
  await expect(recorder).toContainText('ready to transcribe');
  await recorder.getByRole('button', { name: 'Start recording' }).click();
  await expect.poll(() => clockSeconds(window), { timeout: 15_000 }).toBeGreaterThanOrEqual(2);
  await recorder.getByRole('button', { name: 'Done', exact: true }).click();

  // The note is a file in the Unfiled drawer, with its recording beside it.
  const unfiled = path.join(workspaceDir, 'Unfiled');
  await expect
    .poll(() => filesUnder(unfiled).filter((file) => /Voice note .+\.md$/u.test(file)), {
      timeout: 20_000,
    })
    .toHaveLength(1);
  const note = filesUnder(unfiled).find((file) => file.endsWith('.md'))!;
  const audio = filesUnder(unfiled).find((file) =>
    /voice-note-\d{8}-\d{6}\.(m4a|webm)$/u.test(file),
  );
  expect(audio, 'the recording is saved beside the note').toBeTruthy();
  expect(fs.statSync(audio!).size).toBeGreaterThan(1_000);
  expect(fs.readFileSync(note, 'utf8')).toMatch(/\{\[audio src=".+" anchor=document\]\}/u);

  // Transcribe leads until the note has words.
  const strip = window.getByRole('region', { name: 'Voice note' });
  await strip.getByRole('button', { name: 'Transcribe', exact: true }).click();
  await expect(strip).toContainText('Right-click a word to play the recording from it', {
    timeout: 60_000,
  });
  await expect.poll(() => fs.readFileSync(note, 'utf8')).toContain('plumber on Tuesday');
  const sidecars = filesUnder(unfiled).map((file) => path.basename(file));
  expect(sidecars.some((name) => name.endsWith('.transcript.json'))).toBe(true);
  expect(sidecars.some((name) => name.endsWith('.timing.json'))).toBe(true);

  // Clean up notes, without AI here: the quick pass takes out the fillers.
  await strip.getByRole('button', { name: 'Clean up notes', exact: true }).click();
  const dialog = window.getByRole('dialog', { name: 'Clean up notes' });
  await dialog.getByRole('button', { name: 'Clean up', exact: true }).click();
  await expect(dialog.getByRole('list', { name: 'Changes' })).toBeVisible();
  await dialog.getByRole('button', { name: 'Apply', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect
    .poll(() => fs.readFileSync(note, 'utf8'), { timeout: 15_000 })
    .not.toMatch(/\bUm\b|the the/u);
  expect(fs.readFileSync(note, 'utf8')).toContain('call the plumber on Tuesday morning.');

  // Playback starts and can be stopped.
  await strip.getByRole('button', { name: 'Play', exact: true }).click();
  await expect(strip.getByRole('button', { name: /^(Pause|Resume)$/u })).toBeVisible({
    timeout: 15_000,
  });
  await strip.getByRole('button', { name: 'Stop', exact: true }).click();
  await expect(strip.getByRole('button', { name: 'Play', exact: true })).toBeVisible();
});
