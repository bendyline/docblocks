/**
 * One more attempt for a test that a network change or a sleep broke, and for
 * no other.
 *
 * When the operating system reports an IP change, Chromium aborts every
 * in-flight request, localhost included (see `describeNetworkChange`). On a
 * developer machine with a USB-tethered phone that happens many times a day,
 * and each time it ends a long local gate run on a test that never really ran.
 * A Mac that sleeps mid-run does the same (see machine-sleep.ts).
 *
 * The suites stay deterministic otherwise: a retry that follows any other
 * failure is refused before the test body starts, so the first attempt's
 * error stays the result. Retries left on for flakes would hide the readiness
 * races these suites exist to catch.
 *
 * Attempts run in separate worker processes, so the only way one can tell the
 * next what happened is a file. The runtime-error guard writes one when it
 * names a network change, and `runAttempt` when it names a sleep; the next
 * attempt consumes it.
 */

import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { TestInfo } from '@playwright/test';
import { describeMachineSleep, lastWakeTime, waitUntilAwake } from './machine-sleep.js';

/** The parts of `TestInfo` this module reads. */
export interface AttemptInfo {
  readonly retry: TestInfo['retry'];
  readonly testId: TestInfo['testId'];
  readonly project: Pick<TestInfo['project'], 'outputDir'>;
}

/** Fixture options for the suites that opt in. */
export interface NetworkChangeRetryOptions {
  /**
   * Retries run only after a network change or a sleep broke the attempt
   * before. Set it beside a non-zero `retries`; with it off, retries follow
   * any failure.
   */
  networkChangeRetriesOnly: boolean;
}

function recordPath(attempt: AttemptInfo): string {
  // Test ids are hex plus a `-repeatN` suffix; keep any other character out of
  // the file name anyway.
  const name = attempt.testId.replace(/[^\w.-]/gu, '_');
  return path.join(attempt.project.outputDir, '.network-change-retries', name);
}

/** Note that the machine broke this attempt, which earns the test another. */
export async function recordInterruption(attempt: AttemptInfo): Promise<void> {
  const file = recordPath(attempt);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, `attempt ${attempt.retry}\n`);
}

/**
 * Decide whether this attempt may run. A first attempt always runs, and drops
 * any record an earlier run left behind. A retry runs only when the attempt
 * before it recorded an interruption, and it consumes that record.
 *
 * Returns the reason a refused retry reports, or undefined to run.
 */
export async function admitAttempt(attempt: AttemptInfo): Promise<string | undefined> {
  const file = recordPath(attempt);
  if (attempt.retry === 0) {
    await rm(file, { force: true });
    return undefined;
  }
  try {
    await rm(file);
    return undefined;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  return (
    `Retry #${attempt.retry} did not run. This suite retries a test only after a ` +
    'network change or a sleep broke the attempt before, and that attempt failed for ' +
    'its own reason. Its error above is the result.'
  );
}

/**
 * The body of the retry-gate fixture: admit the attempt, run it, and if it
 * failed while the Mac slept, name the sleep and earn it a retry. The gate
 * opens no page, so this covers a browser that never got to start as well.
 *
 * Give the fixture `timeout: 0`: a retry waits here for the lid to open.
 */
export async function runAttempt(
  retriesOnly: boolean,
  use: () => Promise<void>,
  testInfo: TestInfo,
): Promise<void> {
  if (retriesOnly) {
    const refusal = await admitAttempt(testInfo);
    if (refusal !== undefined) throw new Error(refusal);
    if (testInfo.retry > 0) await waitUntilAwake();
  }
  const startedAt = Date.now();
  await use();
  if (testInfo.errors.length === 0) return;
  const slept = describeMachineSleep(startedAt, await lastWakeTime());
  if (slept === undefined) return;
  if (retriesOnly) await recordInterruption(testInfo);
  throw new Error(slept);
}
