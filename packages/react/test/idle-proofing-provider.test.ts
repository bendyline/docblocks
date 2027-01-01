import { expect } from 'chai';
import type { ProofingProvider } from '@bendyline/squisq-editor-react';
import { createIdleReleasingProofingProvider } from '../src/Proofing/idle-proofing-provider.js';

type Finding = Awaited<ReturnType<ProofingProvider['lint']>>[number];

interface FakeEngine extends ProofingProvider {
  readonly calls: string[];
  disposed: boolean;
}

/**
 * An engine that flags every "teh" and numbers its findings per pass, as the
 * real one does: an id means nothing to another engine, or to a later pass.
 */
function fakeEngine(holdLint?: Promise<void>): FakeEngine {
  const calls: string[] = [];
  const ignoredStarts = new Set<number>();
  let passes = 0;
  let last = new Map<string, number>();
  const engine: FakeEngine = {
    calls,
    disposed: false,
    hasAppDictionary: true,
    async setup() {
      calls.push('setup');
    },
    async lint(text) {
      calls.push('lint');
      await holdLint;
      passes += 1;
      last = new Map();
      const findings: Finding[] = [];
      for (let at = text.indexOf('teh'); at !== -1; at = text.indexOf('teh', at + 1)) {
        if (ignoredStarts.has(at)) continue;
        const id = `${passes}:${findings.length}`;
        last.set(id, at);
        findings.push({
          id,
          start: at,
          end: at + 3,
          category: 'spelling',
          kind: 'Spelling',
          message: 'Did you mean "the"?',
          originalText: 'teh',
          suggestions: [],
        });
      }
      return findings;
    },
    async ignoreFinding(findingId) {
      calls.push(`ignore ${findingId}`);
      const start = last.get(findingId);
      if (start !== undefined) ignoredStarts.add(start);
    },
    async addWord(word) {
      calls.push(`addWord ${word}`);
    },
    async addWords(words) {
      calls.push(`addWords ${words.join(',')}`);
    },
    async exportIgnored() {
      calls.push('export');
      return JSON.stringify([...ignoredStarts]);
    },
    async importIgnored(json) {
      calls.push(`import ${json}`);
      for (const start of JSON.parse(json) as number[]) ignoredStarts.add(start);
    },
    async clearIgnored() {
      calls.push('clear');
      ignoredStarts.clear();
    },
    async setDialect(dialect) {
      calls.push(`dialect ${dialect}`);
    },
    dispose() {
      engine.disposed = true;
    },
  };
  return engine;
}

function harness(idleMs = 20, holdLint?: Promise<void>) {
  const engines: FakeEngine[] = [];
  const provider = createIdleReleasingProofingProvider({
    hasAppDictionary: true,
    idleMs,
    create: () => {
      const engine = fakeEngine(holdLint);
      engines.push(engine);
      return engine;
    },
  });
  return { provider, engines };
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('idle-releasing proofing provider', () => {
  it('builds no engine until one is needed', async () => {
    const { provider, engines } = harness();
    expect(provider.hasAppDictionary).to.equal(true);
    await provider.addWords([]);
    await provider.clearIgnored();
    await provider.setDialect('British');
    expect(engines).to.have.length(0);
    await provider.setup();
    expect(engines).to.have.length(1);
    expect(engines[0]?.calls).to.deep.equal(['dialect British', 'setup']);
    provider.dispose();
  });

  it('releases an idle engine and builds the next one as the last one was left', async () => {
    const { provider, engines } = harness();
    await provider.setup();
    await provider.addWords(['Squisq']);
    await provider.setDialect('Canadian');
    const [first] = await provider.lint('teh cat and teh dog');
    await provider.ignoreFinding(first?.id ?? '');
    await wait(60);
    expect(engines[0]?.disposed).to.equal(true);
    expect(engines).to.have.length(1);

    // Its ignored findings are known without building another engine.
    expect(await provider.exportIgnored()).to.equal('[0]');
    expect(engines).to.have.length(1);

    const findings = await provider.lint('teh cat and teh dog');
    expect(engines).to.have.length(2);
    expect(engines[1]?.calls.slice(0, 3)).to.deep.equal([
      'addWords Squisq',
      'dialect Canadian',
      'import [0]',
    ]);
    expect(findings.map((finding) => finding.start)).to.deep.equal([12]);
    provider.dispose();
    expect(engines[1]?.disposed).to.equal(true);
  });

  it('keeps an engine that is still working', async () => {
    let finish: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const { provider, engines } = harness(15, held);
    const linting = provider.lint('teh');
    await wait(60);
    expect(engines[0]?.disposed).to.equal(false);
    finish();
    expect(await linting).to.have.length(1);
    await wait(60);
    expect(engines[0]?.disposed).to.equal(true);
    provider.dispose();
  });

  it('ignores a finding the editor still holds from a released engine', async () => {
    const { provider, engines } = harness();
    // Two passes, so the held id cannot also be an id on the new engine.
    await provider.lint('teh cat and teh dog');
    const held = await provider.lint('teh cat and teh dog');
    expect(held.map((finding) => finding.id)).to.deep.equal(['2:0', '2:1']);
    await wait(60);
    expect(engines[0]?.disposed).to.equal(true);

    await provider.ignoreFinding(held[1]?.id ?? '');
    expect(engines[1]?.calls).to.deep.equal(['import []', 'lint', 'ignore 1:1']);
    // A second one from the same held pass reuses that pass.
    await provider.ignoreFinding(held[0]?.id ?? '');
    expect(engines[1]?.calls).to.deep.equal(['import []', 'lint', 'ignore 1:1', 'ignore 1:0']);
    expect(await provider.lint('teh cat and teh dog')).to.deep.equal([]);
    provider.dispose();
  });

  it('rejects once disposed, and does not release twice', async () => {
    const { provider, engines } = harness();
    await provider.setup();
    provider.dispose();
    provider.dispose();
    expect(engines[0]?.disposed).to.equal(true);
    const error = await provider.lint('teh').catch((caught: unknown) => caught);
    expect((error as Error).message).to.contain('disposed');
    await wait(40);
    expect(engines).to.have.length(1);
  });
});
