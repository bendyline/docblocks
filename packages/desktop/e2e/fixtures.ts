/**
 * Shared Playwright fixture for launching the source Electron app against
 * isolated directories.
 *
 * Playwright's `_electron.launch()` attaches Node's inspector to Electron's
 * main process. Electron 39.2+ can terminate with SIGTRAP / 0x80000003 while
 * activating an inspector that has no DevTools window, which also presents a
 * native Windows crash dialog. Launch the executable normally and attach only
 * to Chromium's renderer CDP endpoint, matching the packaged-app fixture.
 */

import {
  chromium,
  expect,
  test as base,
  type Browser,
  type BrowserContext,
  type Page,
} from '@playwright/test';
import {
  collectRuntimeErrors,
  formatRuntimeErrors,
  SHARED_ALLOWED_RUNTIME_ERRORS,
  unexpectedRuntimeErrors,
  type AllowedRuntimeError,
  type RuntimeError,
} from '../../../e2e/helpers/console-guard.js';
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const electronPath = require('electron') as unknown as string;
const LAUNCH_TIMEOUT_MS = 30_000;
const GRACEFUL_CLOSE_TIMEOUT_MS = 20_000;
const FORCED_CLOSE_TIMEOUT_MS = 5_000;
const MAX_PROCESS_LOG_LENGTH = 128 * 1024;
const closingApplications = new WeakMap<ChildProcess, Promise<void>>();

export interface DocBlocksFixtures {
  userDataDir: string;
  workspaceDir: string;
  gezelHome: string;
  launchApp: (
    extraArgs?: string[],
    extraEnv?: NodeJS.ProcessEnv,
  ) => Promise<LaunchedDocBlocksApplication>;
  /** This test's allowance list; the launch fixture reads it at teardown. */
  runtimeErrorAllowances: AllowedRuntimeError[];
  /** Allow further renderer runtime errors for the current test only. */
  allowRuntimeErrors: (...allowances: readonly AllowedRuntimeError[]) => void;
}

export interface LaunchedDocBlocksApplication {
  window: Page;
  close(): Promise<void>;
  /** End the app as a crash would: no close handshake, no unload, no last save. */
  kill(): Promise<void>;
  /**
   * Attach again to the app's window after its renderer process ended and main
   * loaded it anew. Playwright retires a crashed `Page` for good, so the
   * reloaded editor is reached through a fresh connection; use the page this
   * returns from then on.
   */
  reattach(): Promise<Page>;
}

interface RunningApplication extends Omit<LaunchedDocBlocksApplication, 'kill' | 'reattach'> {
  browser: Browser;
  context: BrowserContext;
  process: ChildProcess;
  endpoint: string;
  /** Connections replaced by `reattach`, closed with the app. */
  retiredBrowsers: Browser[];
  processLog(): string;
}

/** Connect to a launched app's renderer and wait until its host bridge is installed. */
async function attachToWindow(
  endpoint: string,
): Promise<{ browser: Browser; context: BrowserContext; window: Page }> {
  const browser = await chromium.connectOverCDP(endpoint, { timeout: LAUNCH_TIMEOUT_MS });
  try {
    const context = browser.contexts()[0];
    if (!context) throw new Error('Source Electron exposed no browser context.');
    const window = context.pages()[0] ?? (await context.waitForEvent('page'));
    await window.waitForURL('app://docblocks/**', {
      waitUntil: 'domcontentloaded',
      timeout: LAUNCH_TIMEOUT_MS,
    });
    await window.waitForFunction(
      () => {
        const host = (globalThis as { docBlocksHost?: unknown }).docBlocksHost;
        return typeof host === 'object' && host !== null;
      },
      undefined,
      { timeout: LAUNCH_TIMEOUT_MS },
    );
    return { browser, context, window };
  } catch (error: unknown) {
    await browser.close().catch(() => undefined);
    throw error;
  }
}

function makeTmpDir(prefix: string): string {
  const canonicalTmpDir = fs.realpathSync.native(os.tmpdir());
  return fs.mkdtempSync(path.join(canonicalTmpDir, prefix));
}

/**
 * The window opens at 1280x800 clamped to the screen, so the size differs by
 * machine: the macOS and Windows CI runners' 1024x768 screens give about
 * 1024x728, where the editor beside the file pane is narrower than the
 * two-column layouts need. `DOCBLOCKS_E2E_WINDOW_SIZE=1024x728` opens every
 * window at that size, to run here as those runners do, by leaving it as the
 * size the last session saved (electron-window-state's file; without display
 * bounds it is restored without a visibility check).
 */
function seedWindowSize(userDataDir: string): void {
  const size = process.env.DOCBLOCKS_E2E_WINDOW_SIZE;
  if (!size) return;
  const match = /^(\d+)x(\d+)$/u.exec(size);
  if (!match) throw new Error(`DOCBLOCKS_E2E_WINDOW_SIZE must be WIDTHxHEIGHT, not "${size}".`);
  fs.writeFileSync(
    path.join(userDataDir, 'window-state.json'),
    JSON.stringify({ x: 0, y: 0, width: Number(match[1]), height: Number(match[2]) }),
  );
}

function removeTmpDir(directory: string): void {
  try {
    fs.rmSync(directory, { recursive: true, force: true });
  } catch {
    // Best effort on Windows, where Chromium can briefly retain file locks.
  }
}

/** Stand-ins for the speech engines, so every run sees the same host contract. */
const FAKE_WHISPER_SERVER = path.resolve(
  __dirname,
  '..',
  'test',
  'helpers',
  'fake-whisper-server.mjs',
);
const FAKE_KOKORO_UTILITY = path.resolve(__dirname, 'fake-kokoro-utility.cjs');
/** And for semantic search's embedding model. */
const FAKE_EMBEDDING_UTILITY = path.resolve(__dirname, 'fake-embedding-utility.cjs');

function cleanEnv(workspaceDir: string, gezelHome: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  // The source app is unpackaged, so these development-only overrides apply:
  // dictation talks to a fake whisper-server and narration to a utility that
  // speaks tones. Neither needs a model download or the native engines.
  env.DOCBLOCKS_SPEECH_WHISPER_BIN = process.execPath;
  env.DOCBLOCKS_SPEECH_WHISPER_SCRIPT = FAKE_WHISPER_SERVER;
  env.DOCBLOCKS_SPEECH_KOKORO_ENTRY = FAKE_KOKORO_UTILITY;
  // Semantic search embeds with deterministic vectors and no model files.
  env.DOCBLOCKS_EMBEDDINGS_ENTRY = FAKE_EMBEDDING_UTILITY;
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.ELECTRON_NO_ATTACH_CONSOLE;
  delete env.NODE_OPTIONS;
  env.NODE_ENV = 'production';
  env.DOCBLOCKS_DISABLE_HARDWARE_ACCELERATION = '1';
  env.DOCBLOCKS_E2E_DEFAULT_ROOT = workspaceDir;
  env.GEZEL_HOME = gezelHome;
  // A hosted Gezel otherwise stores a device key in the login keychain, and
  // every run's throwaway home leaves another one behind.
  env.GEZEL_SECRETS_BACKEND = 'file';
  return env;
}

function waitForDevTools(child: ChildProcess, readLog: () => string): Promise<string> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (callback: () => void): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      callback();
    };
    const inspectLog = (): void => {
      const match = /DevTools listening on (ws:\/\/[^\s]+)/u.exec(readLog());
      if (match?.[1]) finish(() => resolve(match[1]));
    };
    const timer = setTimeout(() => {
      finish(() =>
        reject(
          new Error(`Timed out waiting for the source renderer DevTools endpoint.\n${readLog()}`),
        ),
      );
    }, LAUNCH_TIMEOUT_MS);

    child.stdout?.on('data', inspectLog);
    child.stderr?.on('data', inspectLog);
    child.once('error', (error) => finish(() => reject(error)));
    child.once('exit', (code, signal) => {
      finish(() =>
        reject(
          new Error(
            `Source Electron exited before renderer connection (code=${String(code)}, ` +
              `signal=${String(signal)}).\n${readLog()}`,
          ),
        ),
      );
    });
  });
}

async function waitForProcessExit(child: ChildProcess, timeoutMs: number): Promise<boolean> {
  if (child.exitCode !== null || child.signalCode !== null) return true;
  return await new Promise((resolve) => {
    const onExit = (): void => {
      clearTimeout(timer);
      resolve(true);
    };
    const timer = setTimeout(() => {
      child.off('exit', onExit);
      resolve(false);
    }, timeoutMs);
    child.once('exit', onExit);
  });
}

async function forceCloseProcess(child: ChildProcess): Promise<void> {
  if (child.exitCode === null && child.signalCode === null) {
    if (process.platform === 'win32' && child.pid !== undefined) {
      await new Promise<void>((resolve) => {
        execFile(
          'taskkill.exe',
          ['/pid', String(child.pid), '/T', '/F'],
          { windowsHide: true },
          () => resolve(),
        );
      });
    } else {
      child.kill('SIGKILL');
    }
  }
  await waitForProcessExit(child, FORCED_CLOSE_TIMEOUT_MS);
}

function closeApplication(application: RunningApplication): Promise<void> {
  const existing = closingApplications.get(application.process);
  if (existing) return existing;

  const closing = closeApplicationOnce(application).finally(() =>
    closingApplications.delete(application.process),
  );
  closingApplications.set(application.process, closing);
  return closing;
}

async function closeApplicationOnce(application: RunningApplication): Promise<void> {
  if (application.process.exitCode === null && application.process.signalCode === null) {
    try {
      await application.window.evaluate(() => {
        const host = (
          globalThis as {
            docBlocksHost?: { lifecycle?: { requestWindowClose(): void } };
          }
        ).docBlocksHost;
        host?.lifecycle?.requestWindowClose();
      });
    } catch {
      // The assertion path may already have closed or crashed the renderer.
    }
    if (!(await waitForProcessExit(application.process, GRACEFUL_CLOSE_TIMEOUT_MS))) {
      await forceCloseProcess(application.process);
    }
  }
  for (const browser of [application.browser, ...application.retiredBrowsers]) {
    try {
      await browser.close();
    } catch {
      // Closing the final Electron window also closes the CDP transport.
    }
  }
  await waitForProcessExit(application.process, FORCED_CLOSE_TIMEOUT_MS);
}

async function launchSourceApplication(
  appRoot: string,
  userDataDir: string,
  workspaceDir: string,
  gezelHome: string,
  extraArgs: string[],
  extraEnv: NodeJS.ProcessEnv = {},
): Promise<RunningApplication> {
  const args = [
    '--remote-debugging-port=0',
    `--user-data-dir=${userDataDir}`,
    '--noerrdialogs',
    '--disable-breakpad',
    '--disable-gpu',
    // The automation process already owns an isolated user-data/workspace
    // boundary. OS-managed runners can deny Chromium's nested sandbox child
    // launch (renderer reason=launch-failed), so do not nest another sandbox.
    '--no-sandbox',
    appRoot,
    ...extraArgs,
  ];

  const child = spawn(electronPath, args, {
    cwd: appRoot,
    env: { ...cleanEnv(workspaceDir, gezelHome), ...extraEnv },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  let log = '';
  const appendLog = (chunk: Buffer | string): void => {
    log = `${log}${chunk.toString()}`.slice(-MAX_PROCESS_LOG_LENGTH);
  };
  child.stdout?.on('data', appendLog);
  child.stderr?.on('data', appendLog);
  const processLog = (): string => log;

  let browser: Browser | undefined;
  try {
    const endpoint = await waitForDevTools(child, processLog);
    browser = await chromium.connectOverCDP(endpoint, { timeout: LAUNCH_TIMEOUT_MS });
    const context = browser.contexts()[0];
    if (!context) throw new Error('Source Electron exposed no browser context.');
    const window = context.pages()[0] ?? (await context.waitForEvent('page'));
    await window.waitForURL('app://docblocks/**', {
      waitUntil: 'domcontentloaded',
      timeout: LAUNCH_TIMEOUT_MS,
    });
    await window.waitForFunction(
      () => {
        const host = (globalThis as { docBlocksHost?: unknown }).docBlocksHost;
        return typeof host === 'object' && host !== null;
      },
      undefined,
      { timeout: 5_000 },
    );

    const application: RunningApplication = {
      browser,
      context,
      process: child,
      endpoint,
      retiredBrowsers: [],
      window,
      processLog,
      close: async () => closeApplication(application),
    };
    return application;
  } catch (error: unknown) {
    try {
      await browser?.close();
    } catch {
      // Preserve the launch failure.
    }
    await forceCloseProcess(child);
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`${detail}\nSource Electron process output:\n${processLog()}`);
  }
}

export const test = base.extend<DocBlocksFixtures>({
  // eslint-disable-next-line no-empty-pattern -- Playwright fixture signature
  userDataDir: async ({}, use) => {
    const directory = makeTmpDir('docblocks-e2e-userdata-');
    seedWindowSize(directory);
    await use(directory);
    removeTmpDir(directory);
  },

  // eslint-disable-next-line no-empty-pattern -- Playwright fixture signature
  workspaceDir: async ({}, use) => {
    const directory = makeTmpDir('docblocks-e2e-workspace-');
    await use(directory);
    removeTmpDir(directory);
  },

  // eslint-disable-next-line no-empty-pattern -- Playwright fixture signature
  gezelHome: async ({}, use) => {
    const directory = makeTmpDir('docblocks-e2e-gezel-home-');
    await use(directory);
    // launchApp depends on this fixture, so every launched process is closed
    // before removal, including a relaunched app that hosts Gezel again.
    await fs.promises.rm(directory, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 100,
    });
  },

  // eslint-disable-next-line no-empty-pattern -- Playwright fixture signature
  runtimeErrorAllowances: async ({}, use) => {
    await use([...SHARED_ALLOWED_RUNTIME_ERRORS]);
  },

  allowRuntimeErrors: async ({ runtimeErrorAllowances }, use) => {
    await use((...allowances) => {
      runtimeErrorAllowances.push(...allowances);
    });
  },

  launchApp: async (
    { userDataDir, workspaceDir, gezelHome, runtimeErrorAllowances },
    use,
    testInfo,
  ) => {
    const appRoot = path.resolve(__dirname, '..');
    let running: RunningApplication | undefined;
    // Every window this test launches contributes to one error budget, so a
    // relaunch cannot drop what the previous renderer reported.
    const errorReaders: Array<() => readonly RuntimeError[]> = [];

    await use(async (extraArgs: string[] = [], extraEnv: NodeJS.ProcessEnv = {}) => {
      if (running && running.process.exitCode === null && running.process.signalCode === null) {
        throw new Error('The source fixture supports one active application at a time.');
      }
      running = await launchSourceApplication(
        appRoot,
        userDataDir,
        workspaceDir,
        gezelHome,
        extraArgs,
        extraEnv,
      );
      const current = running;
      errorReaders.push(collectRuntimeErrors(current.window));
      return {
        window: current.window,
        close: async () => {
          await current.close();
          if (running === current) running = undefined;
        },
        kill: async () => {
          await forceCloseProcess(current.process);
          for (const browser of [current.browser, ...current.retiredBrowsers]) {
            try {
              await browser.close();
            } catch {
              // The transport went with the process.
            }
          }
          if (running === current) running = undefined;
        },
        reattach: async () => {
          const attached = await attachToWindow(current.endpoint);
          current.retiredBrowsers.push(current.browser);
          current.browser = attached.browser;
          current.context = attached.context;
          current.window = attached.window;
          errorReaders.push(collectRuntimeErrors(attached.window));
          return attached.window;
        },
      };
    });

    if (running && testInfo.status !== testInfo.expectedStatus) {
      // A file, not a body: CI's `github` reporter prints only the first line
      // of a body attachment, while the diagnostics upload keeps this folder.
      const logPath = testInfo.outputPath('source-electron-process.log');
      await fs.promises.writeFile(logPath, running.processLog());
      await testInfo.attach('source-electron-process.log', {
        path: logPath,
        contentType: 'text/plain',
      });
    }
    await running?.close();

    // A test that already failed reports its own cause; adding renderer noise
    // on top buries it. The guard only speaks when nothing else did.
    if (testInfo.errors.length > 0) return;
    const unexpected = unexpectedRuntimeErrors(
      errorReaders.flatMap((read) => [...read()]),
      runtimeErrorAllowances,
    );
    if (unexpected.length === 0) return;
    throw new Error(formatRuntimeErrors(unexpected));
  },
});

/**
 * Reload only once the open document is saved. The bytes can reach disk while
 * the session still reports `saving`, and the shell's beforeunload guard stays
 * armed until it settles. Electron vetoes that reload in main, which surfaces
 * as "No dialog is showing" and a reload that never completes.
 */
export async function expectSavedBeforeReload(window: Page): Promise<void> {
  await expect(window.locator('.db-shell')).toHaveAttribute('data-document-status', 'saved');
}

/**
 * A first launch opens behind the welcome screen, which covers the editor and
 * its toolbar. Take the tour, as a person would, before using either.
 */
export async function tourWelcome(window: Page): Promise<void> {
  const gateway = window.locator('.db-welcome-gateway');
  await expect(gateway).toBeVisible({ timeout: 30_000 });
  await window.getByRole('button', { name: 'Tour the welcome document' }).click();
  await expect(gateway).toHaveCount(0);
}

export { expect };
