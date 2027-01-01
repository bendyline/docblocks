/**
 * A proofing provider that gives its engine back when nobody is writing.
 *
 * The harper engine holds about 300 MB once it has checked a document, and a
 * host keeps one provider for the whole session so the engine stays warm
 * across document switches. Left alone, that memory stays held through hours
 * of reading, presenting, or sitting behind other applications. Disposing the
 * engine returns about 220 MB of it, and building a new one takes about two
 * seconds in a worker, so the engine is released after a stretch with no
 * proofing calls and rebuilt by the next one.
 *
 * The editor must not be able to tell. What it has told the engine (accepted
 * words, the dialect, the open document's ignored findings) is replayed into
 * each new engine, and a finding it still holds from a released engine is
 * matched to the same finding on the new one.
 */

import type { ProofingProvider } from '@bendyline/squisq-editor-react';

type ProofFinding = Awaited<ReturnType<ProofingProvider['lint']>>[number];
type LintOptions = Parameters<ProofingProvider['lint']>[1];
type Dialect = Parameters<ProofingProvider['setDialect']>[0];

export interface IdleReleasingProofingOptions {
  /** Build an engine. Called on first use, and again after each release. */
  create(): ProofingProvider;
  /** Reported before any engine exists. */
  hasAppDictionary: boolean;
  /** Release the engine after this long without a call. */
  idleMs?: number;
}

/** Long enough to cover a pause in writing, short next to an afternoon in the background. */
export const PROOFING_IDLE_RELEASE_MS = 2 * 60_000;

interface Pass {
  readonly generation: number;
  readonly text: string;
  readonly options: LintOptions;
  readonly findings: readonly ProofFinding[];
}

function sameFinding(a: ProofFinding, b: ProofFinding): boolean {
  return a.start === b.start && a.end === b.end && a.kind === b.kind && a.message === b.message;
}

export function createIdleReleasingProofingProvider(
  options: IdleReleasingProofingOptions,
): ProofingProvider {
  const idleMs = options.idleMs ?? PROOFING_IDLE_RELEASE_MS;
  let engine: ProofingProvider | null = null;
  /** Counts engines, so a finding numbered by an earlier one can be told apart. */
  let generation = 0;
  let restored: Promise<void> | null = null;
  let releasing: Promise<void> | null = null;
  let inFlight = 0;
  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;

  // What a new engine needs to continue where the released one stopped.
  const sessionWords = new Set<string>();
  let dialect: Dialect | null = null;
  let ignored: string | null = null;
  /** The pass whose finding ids the editor holds. */
  let editorPass: Pass | null = null;
  /** That pass linted again, once a later engine has replaced the one it ran on. */
  let relinted: Pass | null = null;

  const clearIdle = (): void => {
    if (idleTimer !== null) clearTimeout(idleTimer);
    idleTimer = null;
  };

  const release = (): void => {
    idleTimer = null;
    const current = engine;
    if (!current || inFlight > 0 || disposed || releasing) return;
    const settled = restored;
    releasing = (async () => {
      try {
        await settled;
        ignored = await current.exportIgnored();
      } catch {
        // An engine that never loaded holds nothing newer than what is kept.
      }
      current.dispose();
      engine = null;
      restored = null;
    })().finally(() => {
      releasing = null;
    });
  };

  const restore = async (current: ProofingProvider): Promise<void> => {
    if (sessionWords.size > 0) await current.addWords([...sessionWords]);
    if (dialect) await current.setDialect(dialect);
    if (ignored) await current.importIgnored(ignored);
  };

  const acquire = async (): Promise<ProofingProvider> => {
    while (releasing) await releasing;
    if (disposed) throw new Error('ProofingProvider has been disposed');
    if (!engine) {
      engine = options.create();
      generation += 1;
    }
    const current = engine;
    // A failed restore is retried by the next call, as a failed load is.
    restored ??= restore(current).catch((error: unknown) => {
      restored = null;
      throw error;
    });
    await restored;
    return current;
  };

  const withEngine = async <T>(run: (current: ProofingProvider) => Promise<T>): Promise<T> => {
    if (disposed) throw new Error('ProofingProvider has been disposed');
    clearIdle();
    inFlight += 1;
    try {
      return await run(await acquire());
    } finally {
      inFlight -= 1;
      if (inFlight === 0 && !disposed) idleTimer = setTimeout(release, idleMs);
    }
  };

  /** No engine is built, or about to be: there is nothing to ask one. */
  const idle = (): boolean => engine === null && releasing === null;

  return {
    hasAppDictionary: options.hasAppDictionary,

    setup() {
      return withEngine((current) => current.setup());
    },

    lint(text, lintOptions) {
      return withEngine(async (current) => {
        const findings = await current.lint(text, lintOptions);
        editorPass = { generation, text, options: lintOptions, findings };
        relinted = null;
        return findings;
      });
    },

    ignoreFinding(findingId) {
      return withEngine(async (current) => {
        const pass = editorPass;
        if (!pass || pass.generation === generation) {
          await current.ignoreFinding(findingId);
          return;
        }
        // The engine that numbered this finding has been released. The same
        // text gives the same findings on this one, under new ids.
        const wanted = pass.findings.find((finding) => finding.id === findingId);
        if (!wanted) return;
        if (relinted?.generation !== generation) {
          relinted = {
            ...pass,
            generation,
            findings: await current.lint(pass.text, pass.options),
          };
        }
        const match = relinted.findings.find((finding) => sameFinding(finding, wanted));
        if (match) await current.ignoreFinding(match.id);
      });
    },

    async addWord(word) {
      await withEngine((current) => current.addWord(word));
      sessionWords.add(word);
    },

    async addWords(words) {
      // Building an engine for an empty list would load it for nothing.
      if (words.length === 0) return;
      await withEngine((current) => current.addWords(words));
      for (const word of words) sessionWords.add(word);
    },

    exportIgnored() {
      // A released engine's state was kept as it was released.
      if (idle() && ignored !== null) return Promise.resolve(ignored);
      return withEngine((current) => current.exportIgnored());
    },

    importIgnored(json) {
      return withEngine((current) => current.importIgnored(json));
    },

    async clearIgnored() {
      if (idle()) {
        ignored = null;
        return;
      }
      await withEngine((current) => current.clearIgnored());
    },

    async setDialect(next) {
      dialect = next;
      // The next engine is built with it.
      if (idle()) return;
      await withEngine((current) => current.setDialect(next));
    },

    dispose() {
      if (disposed) return;
      disposed = true;
      clearIdle();
      engine?.dispose();
      engine = null;
    },
  };
}
