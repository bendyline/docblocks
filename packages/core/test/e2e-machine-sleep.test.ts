import { expect } from 'chai';
import {
  describeMachineSleep,
  hasSettledAfterWake,
  parseLidClosed,
  parseWakeTime,
} from '../../../e2e/helpers/machine-sleep.js';

/**
 * A sleep earns a failed test its one retry, so it has to be read exactly: a
 * sleep before the attempt, or none at all, must leave the failure standing.
 */
describe('E2E machine sleep', () => {
  const wake = '{ sec = 1797902154, usec = 532896 } Mon Dec 21 17:15:54 2026\n';

  it('reads the kernel wake time in milliseconds', () => {
    expect(parseWakeTime(wake)).to.equal(1_797_902_154_532);
    expect(parseWakeTime('{ sec = 0, usec = 0 } Wed Dec 31 16:00:00 1969\n')).to.equal(0);
    // Off macOS there is no output to read.
    expect(parseWakeTime('')).to.equal(undefined);
  });

  it('names a sleep only when the Mac woke during the attempt', () => {
    const wokeAt = parseWakeTime(wake)!;
    expect(describeMachineSleep(wokeAt - 962_000, wokeAt)).to.contain('slept during the test');
    expect(describeMachineSleep(wokeAt + 1, wokeAt)).to.equal(undefined);
    expect(describeMachineSleep(wokeAt, 0)).to.equal(undefined);
    expect(describeMachineSleep(wokeAt, undefined)).to.equal(undefined);
  });

  it('reads the lid, and treats a Mac without one as open', () => {
    const lid = (state: string) =>
      `      "AppleClamshellCausesSleep" = Yes\n      "AppleClamshellState" = ${state}\n`;
    expect(parseLidClosed(lid('Yes'))).to.equal(true);
    expect(parseLidClosed(lid('No'))).to.equal(false);
    expect(parseLidClosed('')).to.equal(false);
  });

  it('holds a retry through the short wakes of a closed Mac', () => {
    // The longest wake with the lid closed on 2026-12-21 lasted 29 seconds.
    expect(hasSettledAfterWake(29_000, true)).to.equal(false);
    expect(hasSettledAfterWake(29_000, false)).to.equal(true);
    // Wi-Fi is still rejoining.
    expect(hasSettledAfterWake(2_000, false)).to.equal(false);
    // A Mac docked with its lid closed is not kept waiting for long.
    expect(hasSettledAfterWake(5 * 60_000, true)).to.equal(true);
  });
});
