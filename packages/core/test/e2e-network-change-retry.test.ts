import { expect } from 'chai';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  admitAttempt,
  recordInterruption,
  type AttemptInfo,
} from '../../../e2e/helpers/network-change-retry.js';

/**
 * Local E2E runs retry a test once, and only when a network change or a sleep
 * broke the attempt before. The gate is the part that keeps every other failure on its
 * first run, so a record must earn exactly one retry of exactly one test.
 */
describe('E2E network-change retry gate', () => {
  let outputDir: string;

  beforeEach(async () => {
    outputDir = await mkdtemp(path.join(os.tmpdir(), 'docblocks-network-retry-'));
  });

  afterEach(async () => {
    await rm(outputDir, { recursive: true, force: true });
  });

  function attempt(retry: number, testId = 'a1b2c3d4'): AttemptInfo {
    return { retry, testId, project: { outputDir } };
  }

  it('always runs a first attempt', async () => {
    expect(await admitAttempt(attempt(0))).to.equal(undefined);
  });

  it('refuses a retry that followed any other failure', async () => {
    const refusal = await admitAttempt(attempt(1));
    expect(refusal).to.be.a('string');
    expect(refusal).to.contain('Retry #1 did not run');
    expect(refusal).to.contain('failed for its own reason');
  });

  it('runs a retry after a recorded network change, once', async () => {
    await recordInterruption(attempt(0));
    expect(await admitAttempt(attempt(1))).to.equal(undefined);
    // The record is spent: a further retry needs a network change of its own.
    expect(await admitAttempt(attempt(2))).to.contain('Retry #2 did not run');
  });

  it('lets each attempt that a network change broke earn the next', async () => {
    await recordInterruption(attempt(0));
    expect(await admitAttempt(attempt(1))).to.equal(undefined);
    await recordInterruption(attempt(1));
    expect(await admitAttempt(attempt(2))).to.equal(undefined);
  });

  it('drops a record an earlier run left behind when a test starts over', async () => {
    // A run whose final attempt hit a network change leaves its record unspent.
    await recordInterruption(attempt(1));
    expect(await admitAttempt(attempt(0))).to.equal(undefined);
    expect(await admitAttempt(attempt(1))).to.contain('Retry #1 did not run');
  });

  it('keeps records apart per test, repeats included', async () => {
    await recordInterruption(attempt(0, 'a1b2c3d4-repeat1'));
    expect(await admitAttempt(attempt(1, 'a1b2c3d4'))).to.contain('did not run');
    expect(await admitAttempt(attempt(1, 'a1b2c3d4-repeat2'))).to.contain('did not run');
    expect(await admitAttempt(attempt(1, 'a1b2c3d4-repeat1'))).to.equal(undefined);
  });
});
