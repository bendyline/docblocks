import { expect } from 'chai';
import {
  DIAGNOSTIC_LIMITS,
  describeDiagnosticDetail,
  noteSwallowed,
  parseDiagnosticEntry,
  recentDiagnostics,
  reportDiagnostic,
  resetDiagnosticsForTests,
  setDiagnosticsSink,
  type DiagnosticEntry,
} from '../src/host/diagnostics.js';
import type { DocBlocksHostAPI } from '../src/host/types.js';

describe('diagnostics', () => {
  afterEach(() => {
    resetDiagnosticsForTests();
    delete (globalThis as { docBlocksHost?: unknown }).docBlocksHost;
  });

  it('keeps a bounded, one-line record of swallowed failures', () => {
    const error = Object.assign(new Error('Disk full\nwhile flushing'), { code: 'ENOSPC' });
    noteSwallowed('settings.flush', error);
    const [entry] = recentDiagnostics();
    expect(entry).to.include({
      level: 'warn',
      scope: 'settings.flush',
      message: 'Error: Disk full while flushing (ENOSPC)',
    });
    expect(Number.isNaN(Date.parse(entry!.at))).to.equal(false);

    for (let index = 0; index < DIAGNOSTIC_LIMITS.recentEntries + 5; index += 1) {
      reportDiagnostic('info', `bulk-${index}`, index);
    }
    const kept = recentDiagnostics();
    expect(kept).to.have.length(DIAGNOSTIC_LIMITS.recentEntries);
    expect(kept.at(-1)?.scope).to.equal(`bulk-${DIAGNOSTIC_LIMITS.recentEntries + 4}`);
  });

  it('describes any thrown value without throwing', () => {
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    expect(describeDiagnosticDetail('plain')).to.equal('plain');
    expect(describeDiagnosticDetail({ a: 1 })).to.equal('{"a":1}');
    expect(describeDiagnosticDetail(circular)).to.equal('[object Object]');
    expect(describeDiagnosticDetail(undefined)).to.equal('undefined');
    expect(describeDiagnosticDetail('')).to.equal('(no detail)');
    const long = describeDiagnosticDetail('x'.repeat(DIAGNOSTIC_LIMITS.messageCharacters + 10));
    expect(long).to.have.length(DIAGNOSTIC_LIMITS.messageCharacters);
  });

  it('forwards to the host log, rate-limited per scope, and never throws from a failing log', () => {
    const forwarded: DiagnosticEntry[] = [];
    (globalThis as { docBlocksHost?: Partial<DocBlocksHostAPI> }).docBlocksHost = {
      diagnostics: { log: (entry) => forwarded.push(entry) },
    };
    for (let index = 0; index < DIAGNOSTIC_LIMITS.perScopePerMinute + 7; index += 1) {
      noteSwallowed('noisy', new Error(`failure ${index}`));
    }
    noteSwallowed('quiet', 'once');
    expect(forwarded.filter((entry) => entry.scope === 'noisy')).to.have.length(
      DIAGNOSTIC_LIMITS.perScopePerMinute,
    );
    expect(forwarded.filter((entry) => entry.scope === 'quiet')).to.have.length(1);
    // Everything is still kept locally.
    expect(recentDiagnostics().filter((entry) => entry.scope === 'noisy')).to.have.length(
      DIAGNOSTIC_LIMITS.perScopePerMinute + 7,
    );

    (globalThis as { docBlocksHost?: Partial<DocBlocksHostAPI> }).docBlocksHost = {
      diagnostics: {
        log: () => {
          throw new Error('log broke');
        },
      },
    };
    expect(() => noteSwallowed('broken-log', new Error('x'))).not.to.throw();
  });

  it('prefers an installed sink over the host bridge', () => {
    const sunk: DiagnosticEntry[] = [];
    const bridged: DiagnosticEntry[] = [];
    (globalThis as { docBlocksHost?: Partial<DocBlocksHostAPI> }).docBlocksHost = {
      diagnostics: { log: (entry) => bridged.push(entry) },
    };
    setDiagnosticsSink((entry) => sunk.push(entry));
    reportDiagnostic('error', 'Main.Process', 'boom');
    expect(sunk.map((entry) => [entry.scope, entry.level])).to.deep.equal([
      ['main.process', 'error'],
    ]);
    expect(bridged).to.deep.equal([]);
  });

  it('accepts only an exact, bounded entry from across a process boundary', () => {
    const valid = {
      at: new Date(0).toISOString(),
      level: 'warn',
      scope: 'renderer',
      message: 'Uncaught TypeError',
    };
    expect(parseDiagnosticEntry(valid)).to.deep.equal(valid);
    for (const invalid of [
      null,
      [],
      'text',
      { ...valid, extra: true },
      { ...valid, level: 'debug' },
      { ...valid, scope: '' },
      { ...valid, scope: 'Has Spaces' },
      { ...valid, scope: 'x'.repeat(DIAGNOSTIC_LIMITS.scopeCharacters + 1) },
      { ...valid, message: 'x'.repeat(DIAGNOSTIC_LIMITS.messageCharacters + 1) },
      { ...valid, at: 'not a date' },
      { at: valid.at, level: valid.level, scope: valid.scope },
    ]) {
      expect(parseDiagnosticEntry(invalid), JSON.stringify(invalid)?.slice(0, 80)).to.equal(null);
    }
  });
});
