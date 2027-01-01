import { expect } from 'chai';
import { setDiagnosticsSink, type DiagnosticEntry } from '@bendyline/docblocks/host';
import {
  attachRendererRecovery,
  createRecoveryBudget,
  type RecoverableContents,
  type RecoveryAnswer,
  type RecoveryQuestion,
  type RendererGoneDetails,
} from '../main/renderer-recovery.js';

type Listener = (...args: unknown[]) => void;

class FakeContents implements RecoverableContents {
  readonly calls: string[] = [];
  destroyed = false;
  private readonly listeners = new Map<string, Listener[]>();

  on(event: string, listener: Listener): this {
    this.listeners.set(event, [...(this.listeners.get(event) ?? []), listener]);
    return this;
  }
  emit(event: string, ...args: unknown[]): void {
    for (const listener of this.listeners.get(event) ?? []) listener(...args);
  }
  gone(reason: string): void {
    const details: RendererGoneDetails = { reason, exitCode: 1 };
    this.emit('render-process-gone', {}, details);
  }
  reload(): void {
    this.calls.push('reload');
  }
  forcefullyCrashRenderer(): void {
    this.calls.push('crash');
    // Electron reports the ended renderer as gone.
    this.gone('killed');
  }
  isDestroyed(): boolean {
    return this.destroyed;
  }
}

interface Asked {
  question: RecoveryQuestion;
  signal: AbortSignal;
  answer(value: RecoveryAnswer): void;
}

function harness(options: { promptWhenUnresponsive?: boolean } = {}) {
  const contents = new FakeContents();
  const asked: Asked[] = [];
  let time = 1_000;
  let quits = 0;
  attachRendererRecovery({
    contents,
    promptWhenUnresponsive: options.promptWhenUnresponsive ?? true,
    now: () => time,
    quit: () => {
      quits += 1;
    },
    ask: (question, signal) =>
      new Promise<RecoveryAnswer>((resolve) => {
        asked.push({ question, signal, answer: resolve });
        signal.addEventListener('abort', () => resolve('wait'));
      }),
  });
  return {
    contents,
    asked,
    advance: (ms: number) => {
      time += ms;
    },
    get quits() {
      return quits;
    },
  };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('renderer recovery', () => {
  const logged: DiagnosticEntry[] = [];
  beforeEach(() => {
    logged.length = 0;
    setDiagnosticsSink((entry) => logged.push(entry));
  });
  afterEach(() => setDiagnosticsSink(null));

  it('reloads a renderer that died, and records why', () => {
    const { contents, asked } = harness();
    contents.gone('oom');
    expect(contents.calls).to.deep.equal(['reload']);
    expect(asked).to.deep.equal([]);
    expect(logged.map((entry) => [entry.level, entry.scope, entry.message])).to.deep.equal([
      ['error', 'renderer.gone', 'oom (exit code 1)'],
    ]);
  });

  it('leaves a clean exit and a closing window alone', () => {
    const { contents } = harness();
    contents.gone('clean-exit');
    contents.destroyed = true;
    contents.gone('crashed');
    expect(contents.calls).to.deep.equal([]);
    expect(logged.map((entry) => entry.level)).to.deep.equal(['info', 'error']);
  });

  it('asks instead of reloading when the renderer keeps dying, and honours the answer', async () => {
    const run = harness();
    run.contents.gone('crashed');
    run.contents.gone('crashed');
    expect(run.contents.calls).to.deep.equal(['reload', 'reload']);
    run.contents.gone('crashed');
    // A second failure while the question is open does not stack another one.
    run.contents.gone('crashed');
    expect(run.asked.map((entry) => entry.question)).to.deep.equal(['crashed-repeatedly']);
    run.asked[0]!.answer('quit');
    await settle();
    expect(run.quits).to.equal(1);
    expect(run.contents.calls).to.deep.equal(['reload', 'reload']);

    // A minute later the budget is back.
    run.advance(60_000);
    run.contents.gone('crashed');
    expect(run.contents.calls).to.deep.equal(['reload', 'reload', 'reload']);
  });

  it('reloads after the question when the person chooses Reload', async () => {
    const run = harness();
    for (let index = 0; index < 3; index += 1) run.contents.gone('crashed');
    run.asked[0]!.answer('reload');
    await settle();
    expect(run.contents.calls).to.deep.equal(['reload', 'reload', 'reload']);
  });

  it('offers a reload for a hung renderer and withdraws it when the renderer recovers', async () => {
    const run = harness();
    run.contents.emit('unresponsive');
    run.contents.emit('unresponsive');
    expect(run.asked.map((entry) => entry.question)).to.deep.equal(['unresponsive']);
    run.contents.emit('responsive');
    expect(run.asked[0]!.signal.aborted).to.equal(true);
    await settle();
    expect(run.contents.calls).to.deep.equal([]);

    // Hung again; this time the person reloads. Ending the renderer is what
    // reloads it, and that reload is not charged to the crash budget.
    run.contents.emit('unresponsive');
    run.asked[1]!.answer('reload');
    await settle();
    expect(run.contents.calls).to.deep.equal(['crash', 'reload']);
    run.contents.gone('crashed');
    run.contents.gone('crashed');
    expect(run.contents.calls).to.deep.equal(['crash', 'reload', 'reload', 'reload']);
  });

  it('does not ask about a hung renderer where nobody should be asked', () => {
    const run = harness({ promptWhenUnresponsive: false });
    run.contents.emit('unresponsive');
    expect(run.asked).to.deep.equal([]);
    expect(logged.map((entry) => entry.scope)).to.deep.equal(['renderer.unresponsive']);
  });

  it('counts reloads in a sliding window', () => {
    const budget = createRecoveryBudget(2, 1_000);
    expect([budget.take(0), budget.take(10), budget.take(20)]).to.deep.equal([true, true, false]);
    expect(budget.take(1_000)).to.equal(true);
    expect(budget.take(1_005)).to.equal(false);
    expect(budget.take(1_010)).to.equal(true);
  });
});
