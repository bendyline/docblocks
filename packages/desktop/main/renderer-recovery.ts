/**
 * What the main process does when the editor's renderer dies or hangs.
 *
 * The renderer holds the editor, Monaco, the index worker and, with proofing
 * on, hundreds of MB of WebAssembly. When the OS kills it for memory, or it
 * crashes, Electron leaves a blank window. Unsaved typing is already safe:
 * the recovery journal writes it as the person types and restores it on the
 * next load (`packages/desktop/e2e/crash-recovery.spec.ts`). So the useful
 * response is to load the editor again, at once, and to stop doing that and
 * ask instead if it keeps dying.
 *
 * A hung renderer is different: it may finish. The person chooses to wait or
 * to reload; the question goes away by itself if the renderer recovers.
 *
 * No Electron import: the window is passed in structurally, so the policy is
 * unit tested with a fake (`test/renderer-recovery.test.ts`).
 */

import { reportDiagnostic } from '@bendyline/docblocks/host';

/** The renderer reasons Electron reports; anything but a clean exit is a failure. */
export interface RendererGoneDetails {
  readonly reason: string;
  readonly exitCode: number;
}

export interface RecoverableContents {
  on(
    event: 'render-process-gone',
    listener: (event: unknown, details: RendererGoneDetails) => void,
  ): unknown;
  on(event: 'unresponsive' | 'responsive', listener: () => void): unknown;
  reload(): void;
  forcefullyCrashRenderer(): void;
  isDestroyed(): boolean;
}

export type RecoveryQuestion = 'crashed-repeatedly' | 'unresponsive';
export type RecoveryAnswer = 'reload' | 'quit' | 'wait';

export interface RendererRecoveryOptions {
  readonly contents: RecoverableContents;
  /** Ask the person; aborting `signal` must close the question as unanswered. */
  readonly ask: (question: RecoveryQuestion, signal: AbortSignal) => Promise<RecoveryAnswer>;
  readonly quit: () => void;
  /**
   * Off in development (a paused debugger hangs the renderer on purpose) and
   * under automation (nobody is there to answer).
   */
  readonly promptWhenUnresponsive: boolean;
  readonly budget?: RecoveryBudget;
  readonly now?: () => number;
}

/** Automatic reloads allowed in a sliding window before the person is asked. */
export interface RecoveryBudget {
  take(now: number): boolean;
}

export const RENDERER_RECOVERY_LIMITS = Object.freeze({
  reloads: 2,
  windowMs: 60_000,
});

export function createRecoveryBudget(
  reloads: number = RENDERER_RECOVERY_LIMITS.reloads,
  windowMs: number = RENDERER_RECOVERY_LIMITS.windowMs,
): RecoveryBudget {
  const recent: number[] = [];
  return {
    take(now) {
      while (recent.length > 0 && now - recent[0]! >= windowMs) recent.shift();
      if (recent.length >= reloads) return false;
      recent.push(now);
      return true;
    },
  };
}

export function attachRendererRecovery(options: RendererRecoveryOptions): void {
  const { contents, ask, quit } = options;
  const budget = options.budget ?? createRecoveryBudget();
  const now = options.now ?? Date.now;
  let unresponsivePrompt: AbortController | null = null;
  let crashPromptOpen = false;
  // A reload the person asked for is not a failure to count against the budget.
  let reloadRequested = false;

  const reload = (): void => {
    if (!contents.isDestroyed()) contents.reload();
  };

  contents.on('render-process-gone', (_event, details) => {
    reportDiagnostic(
      details.reason === 'clean-exit' ? 'info' : 'error',
      'renderer.gone',
      `${details.reason} (exit code ${details.exitCode})`,
    );
    unresponsivePrompt?.abort();
    unresponsivePrompt = null;
    if (details.reason === 'clean-exit' || contents.isDestroyed()) return;
    if (reloadRequested) {
      reloadRequested = false;
      reload();
      return;
    }
    if (budget.take(now())) {
      reload();
      return;
    }
    if (crashPromptOpen) return;
    crashPromptOpen = true;
    void ask('crashed-repeatedly', new AbortController().signal)
      .then((answer) => {
        if (answer === 'quit') quit();
        else reload();
      })
      .catch((error: unknown) => {
        reportDiagnostic('error', 'renderer.recovery', error);
        reload();
      })
      .finally(() => {
        crashPromptOpen = false;
      });
  });

  contents.on('unresponsive', () => {
    reportDiagnostic('warn', 'renderer.unresponsive', 'The editor stopped responding.');
    if (!options.promptWhenUnresponsive || unresponsivePrompt || contents.isDestroyed()) return;
    const prompt = new AbortController();
    unresponsivePrompt = prompt;
    void ask('unresponsive', prompt.signal)
      .then((answer) => {
        if (prompt.signal.aborted || answer !== 'reload' || contents.isDestroyed()) return;
        reloadRequested = true;
        // A hung renderer cannot run a reload itself; ending it raises
        // render-process-gone, which loads the editor again above.
        contents.forcefullyCrashRenderer();
      })
      .catch((error: unknown) => reportDiagnostic('error', 'renderer.recovery', error))
      .finally(() => {
        if (unresponsivePrompt === prompt) unresponsivePrompt = null;
      });
  });

  contents.on('responsive', () => {
    if (!unresponsivePrompt) return;
    reportDiagnostic('info', 'renderer.unresponsive', 'The editor is responding again.');
    unresponsivePrompt.abort();
    unresponsivePrompt = null;
  });
}
