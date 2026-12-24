/**
 * Tell a test that the Mac slept through from one that failed.
 *
 * `npm run all` holds off idle sleep, but nothing short of root stops a
 * MacBook on battery from sleeping when its lid closes. Every process then
 * freezes, and the waits in flight expire together on wake: on 2026-12-21 three
 * tests with 90 and 120 second timeouts "timed out" after 595, 1,077 and 962
 * seconds, to the second the three times the Mac had slept.
 *
 * The kernel keeps the time of its last wake, brief wakes with the lid closed
 * included, so this is a fact to read rather than a gap in a timer to
 * interpret. Off macOS everything here reports no sleep.
 */

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);

/** Wi-Fi rejoins just after a wake, and Chromium aborts requests when it does. */
const SETTLE_AFTER_WAKE_MS = 10_000;
/**
 * With its lid closed a Mac wakes for a few seconds at a time and sleeps again,
 * so a test started then is lost too. A Mac that stays up this long is running
 * closed on purpose, at a desk with its own display.
 */
const SETTLE_LID_CLOSED_MS = 5 * 60_000;
const POLL_MS = 1_000;

/** Epoch milliseconds from `sysctl -n kern.waketime`; 0 for no sleep since boot. */
export function parseWakeTime(output: string): number | undefined {
  const match = /\bsec = (\d+), usec = (\d+)/u.exec(output);
  return match ? Number(match[1]) * 1_000 + Math.floor(Number(match[2]) / 1_000) : undefined;
}

/** Whether `ioreg` reports the lid closed. A Mac without a lid reports nothing. */
export function parseLidClosed(output: string): boolean {
  return /"AppleClamshellState" = Yes/u.test(output);
}

/** Say that the Mac slept during an attempt, or undefined if it did not. */
export function describeMachineSleep(
  attemptStartedAt: number,
  wokeAt: number | undefined,
): string | undefined {
  if (wokeAt === undefined || wokeAt < attemptStartedAt) return undefined;
  return (
    `This Mac slept during the test and woke at ${new Date(wokeAt).toLocaleTimeString()}, so ` +
    'every wait in flight expired at once. That is not a DocBlocks defect. Closing the lid ' +
    'sleeps a Mac on battery whatever is running. Keep it open and run the test again.'
  );
}

/** Whether a Mac awake this long will stay awake for a test. */
export function hasSettledAfterWake(awakeForMs: number, lidClosed: boolean): boolean {
  return awakeForMs >= (lidClosed ? SETTLE_LID_CLOSED_MS : SETTLE_AFTER_WAKE_MS);
}

/** What a system tool prints, or nothing where it is missing or fails. */
async function read(command: string, args: readonly string[]): Promise<string> {
  if (process.platform !== 'darwin') return '';
  try {
    return (await run(command, [...args])).stdout;
  } catch {
    return '';
  }
}

export async function lastWakeTime(): Promise<number | undefined> {
  return parseWakeTime(await read('sysctl', ['-n', 'kern.waketime']));
}

/** Wait until the Mac is awake to stay. Returns at once if it has not just woken. */
export async function waitUntilAwake(): Promise<void> {
  for (;;) {
    const wokeAt = await lastWakeTime();
    if (wokeAt === undefined) return;
    const lidClosed = parseLidClosed(await read('ioreg', ['-rk', 'AppleClamshellState', '-d1']));
    if (hasSettledAfterWake(Date.now() - wokeAt, lidClosed)) return;
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
}
