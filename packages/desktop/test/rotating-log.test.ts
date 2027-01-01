import { expect } from 'chai';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { createRotatingLog } from '../main/rotating-log.js';

const FIXED_TIME = () => new Date('2026-12-15T12:00:00.000Z');

describe('desktop rotating log', () => {
  let directory = '';

  beforeEach(async () => {
    directory = await mkdtemp(path.join(os.tmpdir(), 'docblocks-rotating-log-'));
  });

  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  it('rotates during a long session, not only at startup, keeping one previous file', async () => {
    const log = createRotatingLog(directory, {
      file: 'main.log',
      previousFile: 'main.previous.log',
      maxBytes: 100,
      now: FIXED_TIME,
    });
    for (let index = 0; index < 6; index += 1)
      log.write('WARN', `entry ${index} ${'x'.repeat(20)}`);

    const current = await readFile(path.join(directory, 'main.log'), 'utf8');
    const previous = await readFile(path.join(directory, 'main.previous.log'), 'utf8');
    expect(previous.split('\n').filter(Boolean)).to.have.length.greaterThan(0);
    expect(current.split('\n').filter(Boolean).at(-1)).to.equal(
      `2026-12-15T12:00:00.000Z WARN entry 5 ${'x'.repeat(20)}`,
    );
    // Bounded: the current file never grows past one line beyond the limit, and
    // only one previous file is kept, so the oldest entries go first.
    expect(Buffer.byteLength(current)).to.be.at.most(100 + 70);
    const all = `${previous}${current}`.split('\n').filter(Boolean);
    expect(all.length).to.be.within(2, 6);
    expect(all.at(-1)).to.contain('entry 5');
    expect(log.filePath).to.equal(path.join(directory, 'main.log'));
  });
});
