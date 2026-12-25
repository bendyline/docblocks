/**
 * Electron main process — window, custom protocol, IPC bootstrap.
 *
 * The renderer is served from a custom `app://` protocol (not file://)
 * so Monaco workers, dynamic imports, and the IndexedDB origin remain
 * stable across updates.
 */

// First: libuv sizes its pool on first use, and every other import may use it.
import './thread-pool.js';
import {
  app,
  BrowserWindow,
  desktopCapturer,
  dialog,
  Menu,
  net,
  powerMonitor,
  protocol,
  screen,
  session,
  shell,
  systemPreferences,
} from 'electron';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
import windowStateKeeper from 'electron-window-state';
import {
  isTrustedRendererUrl,
  noteSwallowed,
  parseExternalHttpUrl,
  rendererEntryUrl,
} from '@bendyline/docblocks/host';

import { registerFsV2Ipc } from './ipc-fs-v2.js';
import { FileSystemV2IpcService } from './filesystem-v2-ipc-service.js';
import { createCloudConflicts } from './cloud-conflicts.js';
import { registerExternalIpc } from './ipc-external.js';
import { ensureDevelopmentWorkspace, registerWorkspaceIpc } from './ipc-workspaces.js';
import { registerShellIpc } from './ipc-shell.js';
import { handleTrustedChannel } from './ipc-authority.js';
import { registerClipboardIpc } from './ipc-clipboard.js';
import { registerExportIpc } from './ipc-export.js';
import { registerFfmpegIpc } from './ipc-ffmpeg.js';
import { registerGitIpc } from './ipc-git.js';
import { detectGit } from './git/detect.js';
import { killAllGitChildren } from './git/exec.js';
import {
  registerUpdaterIpc,
  initAutoUpdater,
  isFinalIntelMacBuild,
  isStoreBuild,
  showIntelMacFinalNoticeOnce,
} from './updater.js';
import { buildMenu } from './menu.js';
import {
  readSettings,
  updateSettings,
  flushSettings,
  takeSettingsRecovery,
  settingsFilePath,
  type SettingsRecovery,
} from './settings.js';
import { getWorkspaceRoots, isPathInside } from './workspace-roots.js';
import { repairWorkspaceIdentities } from './workspace-id.js';
import { handleOpenFileArg, handleOpenUrl } from './open-requests.js';
import { PendingOpenRequests } from './pending-open-requests.js';
import { MainWindowSlot } from './main-window.js';
import { showAndFocusWindow, showWhenReady } from './window-activation.js';
import { registerTray, resolveIconPath, trayVisible } from './tray.js';
import { createNotificationService, type NotificationService } from './ipc-notifications.js';
import { startAccessingBookmark, releaseAllScopedResources } from './security-scoped.js';
import {
  attachWindowCloseGuard,
  prepareWindowsForExit,
  registerWindowLifecycleIpc,
} from './window-lifecycle.js';
import {
  developmentProfileOverride,
  developmentUserDataPath,
  isDevelopmentRuntime,
} from './development-runtime.js';
import {
  automationPrivilegesAllowed,
  automationRequested,
  readAppManifest,
} from './automation-hooks.js';
import { configureLinuxCredentialStorage } from './linux-credential-storage.js';
import { vcRuntimePath } from './vc-runtime-path.js';
import { configureDesktopPermissionPolicy } from './permission-policy.js';
import { listDisplayCaptureSources, pickDisplayCaptureSource } from './display-capture-picker.js';
import { attachEditorContextMenu } from './context-menu.js';
import {
  DESKTOP_DEVELOPMENT_SERVER_URL,
  desktopContentSecurityPolicy,
} from './content-security-policy.js';
import { desktopRendererResponseHeaders } from './renderer-response-headers.js';
import { blocksRendererRedirect } from './renderer-navigation.js';
import {
  ONLINE_VIDEO_REFERRER_URLS,
  onlineVideoRequestHeaders,
} from './online-video-request-headers.js';
import {
  aiAvailabilityArguments,
  aiImagesAvailabilityArguments,
  hostEnvironmentArguments,
  speechAvailabilityArguments,
  embeddingsAvailabilityArguments,
} from '../shared/host-environment.js';
import type { AiImageService } from './ai/ai-image-service.js';
import type { DocBlocksAiHost } from './ai/ai-host.js';
import { createAiHost, createAiImageService, registerAiIpc } from './ipc-ai.js';
import type { SpeechService } from './speech/speech-service.js';
import { createSpeechService, registerSpeechIpc } from './ipc-speech.js';
import {
  createEmbeddingService,
  registerEmbeddingsIpc,
  type EmbeddingService,
} from './ipc-embeddings.js';
import {
  askRendererRecovery,
  installMainDiagnostics,
  registerDiagnosticsIpc,
} from './diagnostics.js';
import { attachRendererRecovery } from './renderer-recovery.js';
import { APP } from './app-identity.js';
import { LIFECYCLE_EVENTS } from '@bendyline/docblocks/host/ipc';

const DEV_SERVER_URL = DESKTOP_DEVELOPMENT_SERVER_URL;
const TITLE_BAR_HEIGHT = 42;
const AI_DISPOSE_TIMEOUT_MS = 2_000;
const isDev = isDevelopmentRuntime(app.isPackaged, process.env.NODE_ENV);
const isAutomation = automationRequested(process.env);
// Skipping the screen-capture picker and allowing the permission-probe window
// also need a build made for automation; see automation-hooks.ts.
const automationPrivileges = automationPrivilegesAllowed({
  requested: isAutomation,
  isPackaged: app.isPackaged,
  manifest: isAutomation && app.isPackaged ? readAppManifest(app.getAppPath()) : null,
});

// Chromium otherwise auto-detects GNOME Keyring/KWallet and can show an unlock
// prompt at startup. DocBlocks never uses an OS credential store on any
// platform: cookies stay unencrypted (electron-builder.yml), Git and gh retain
// ownership of their own credentials outside Electron, and the one credential
// DocBlocks keeps — its Gezel grant — is an owner-only file; see
// ai/ai-credentials.ts.
configureLinuxCredentialStorage(process.platform, app.commandLine);

// Bundled native engines and ONNX Runtime import the Visual C++ runtime, which
// packaged Windows builds carry app-local. Children inherit this PATH.
const vcRuntime = vcRuntimePath(app.isPackaged, process.resourcesPath, process.env.PATH);
if (vcRuntime !== null) process.env.PATH = vcRuntime;

// Development must not share Chromium storage, settings, window state, or the
// single-instance lock with an installed DocBlocks build. Honour an explicit
// command-line profile so automation and one-off debugging can remain isolated.
// `npm run app:new` names a throwaway profile instead, which also holds the
// Documents folder (and so the development workspace) for a true first run.
const throwawayProfile = isDev ? developmentProfileOverride(process.env) : null;
if (throwawayProfile) {
  fs.mkdirSync(throwawayProfile.documents, { recursive: true });
  app.setPath('documents', throwawayProfile.documents);
}
if (isDev && !app.commandLine.hasSwitch('user-data-dir')) {
  app.setPath(
    'userData',
    throwawayProfile?.userData ?? developmentUserDataPath(app.getPath('appData')),
  );
}
// macOS keeps logs in ~/Library/Logs/<app> by default, outside any profile. A
// source or automated run keeps its log beside its own profile instead, so it
// never writes into an installed DocBlocks' log (Windows and Linux already
// keep logs inside userData).
if (isDev || isAutomation) {
  app.setAppLogsPath(path.join(app.getPath('userData'), 'logs'));
}

// Some headless/virtualized Windows environments cannot start Chromium's GPU
// subprocess (0xC0000135). This must run before app.ready; E2E sets the flag so
// a driver/runtime failure becomes a test failure instead of a native crash.
if (process.env.DOCBLOCKS_DISABLE_HARDWARE_ACCELERATION === '1') {
  app.disableHardwareAcceleration();
}

// An async listener's rejection is unhandled, so a failed reopen would leave
// the user clicking the dock icon of a live, windowless app. Unlike startup
// this is not fatal — the process is otherwise healthy — so report and stay up.
const mainWindow = new MainWindowSlot<BrowserWindow>(reopenWindow, (error: unknown) => {
  dialog.showErrorBox(
    'DocBlocks could not open a window',
    error instanceof Error ? (error.stack ?? error.message) : String(error),
  );
});
let aiService: DocBlocksAiHost | null = null;
let aiImageService: AiImageService | null = null;
let speechService: SpeechService | null = null;
let embeddingService: EmbeddingService | null = null;
let notificationService: NotificationService | null = null;
let appExitApproved = false;
let appExitPreparing = false;
const pendingOpenRequests = new PendingOpenRequests();

function drainPendingOpenRequests(win: BrowserWindow): void {
  pendingOpenRequests.drain((request) => {
    if (request.kind === 'url') handleOpenUrl(win, request.url);
    else if (request.kind === 'file') handleOpenFileArg(win, [request.path]);
    else handleOpenFileArg(win, request.argv);
  });
}

// Single-instance lock — second launches forward their argv to the first
// so Windows "Open With" and docblocks:// deep links route to the same window.
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  // `app.quit()` is asynchronous, so a losing instance keeps executing. The
  // ready bootstrap below is therefore gated on the lock: without that gate a
  // second launch races its own quit and can still reach createWindow(),
  // registering duplicate IPC handlers and flashing a stray window. (A plain
  // `return` here is not available — this is an ES module, not a CJS wrapper.)
  app.quit();
}

app.on('second-instance', (_event, argv) => {
  const win = mainWindow.current();
  if (win) {
    // Show as well as focus: relaunching is how a user recovers a window
    // that never appeared.
    showAndFocusWindow(app, win);
    handleOpenFileArg(win, argv);
  } else {
    // A second launch can arrive after the primary acquired its lock but
    // before createWindow assigned mainWindow, or — on macOS — after the user
    // closed the last window and the app stayed running. Preserve the complete
    // argv so launch-file authority is not lost, and bring a window back for it.
    pendingOpenRequests.enqueueArgv(argv);
    mainWindow.ensure();
  }
});

// macOS deep-link / open-with delivery.
app.on('open-file', (event, filePath) => {
  event.preventDefault();
  const win = mainWindow.current();
  if (win) {
    handleOpenFileArg(win, [filePath]);
  } else {
    // Queue until the window is ready.
    pendingOpenRequests.enqueueFile(filePath);
    mainWindow.ensure();
  }
});

app.on('open-url', (event, url) => {
  event.preventDefault();
  const win = mainWindow.current();
  if (win) {
    handleOpenUrl(win, url);
  } else {
    pendingOpenRequests.enqueueUrl(url);
    mainWindow.ensure();
  }
});

// Register docblocks:// as a deep-link protocol handler (also declared in electron-builder.yml).
// Automated runs skip it: a test copy must not take over the user's link handler.
if (!isAutomation) {
  if (process.defaultApp) {
    if (process.argv.length >= 2) {
      app.setAsDefaultProtocolClient(APP.deepLinkScheme, process.execPath, [
        path.resolve(process.argv[1]),
      ]);
    }
  } else {
    app.setAsDefaultProtocolClient(APP.deepLinkScheme);
  }
}

// Privileged schemes must be registered before app.ready.
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'app',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true,
      // Compiled scripts and WebAssembly are kept between launches (in the
      // profile's Code Cache), as for http(s) pages: from the third launch the
      // renderer reached an editable document 70 ms sooner. Chromium caches
      // only custom schemes that ask, and only standard ones.
      codeCache: true,
    },
  },
]);

function registerAppProtocol() {
  const rendererRoot = path.join(__dirname, '..', 'renderer');
  protocol.handle('app', async (request) => {
    // The protocol is registered by scheme, so Electron invokes this handler
    // for app://<any-host>. Only the canonical renderer host is authoritative.
    if (!isTrustedRendererUrl(request.url)) {
      return new Response('Forbidden', { status: 403 });
    }

    const url = new URL(request.url);
    // Strip the leading slash and resolve inside the renderer directory.
    let rel: string;
    try {
      rel = decodeURIComponent(url.pathname).replace(/^\/+/, '');
    } catch {
      return new Response('Bad request', { status: 400 });
    }
    if (rel.includes('\0')) {
      return new Response('Bad request', { status: 400 });
    }
    if (!rel || rel.endsWith('/')) rel = path.join(rel, 'index.html');

    const target = path.join(rendererRoot, rel);
    // Prevent traversal outside the renderer root.
    const resolved = path.resolve(target);
    if (!isPathInside(rendererRoot, resolved)) {
      return new Response('Forbidden', { status: 403 });
    }
    if (!fs.existsSync(resolved)) {
      return new Response('Not found', { status: 404 });
    }
    return net.fetch(pathToFileURL(resolved).toString());
  });
}

/**
 * Cross-check saved window bounds against the current display layout.
 * If the monitor the user last docked against is gone (laptop unplugged
 * from external display), fall back to centered defaults — otherwise
 * `electron-window-state` happily restores a window positioned entirely
 * off-screen where the user can't find it.
 */
function boundsAreVisible(bounds: {
  x?: number;
  y?: number;
  width: number;
  height: number;
}): boolean {
  if (bounds.x === undefined || bounds.y === undefined) return false;
  const b = { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height };
  return screen.getAllDisplays().some((display) => {
    const d = display.workArea;
    const overlap =
      b.x < d.x + d.width && b.x + b.width > d.x && b.y < d.y + d.height && b.y + b.height > d.y;
    return overlap;
  });
}

async function createWindow(startupWorkspaceId?: string): Promise<BrowserWindow> {
  const winState = windowStateKeeper({
    defaultWidth: 1280,
    defaultHeight: 800,
  });

  // Position and size fail independently. The saved position can be unusable
  // (the display it was docked to is gone) while the saved size is still
  // exactly what the user chose -- and dropping both to the 1280x800 default
  // there silently resized a window they had deliberately sized. So drop only
  // the position, letting Electron centre the window, and keep the size --
  // clamped to the display that will actually host it, in case that display is
  // smaller than the one the window was sized on.
  const savedPositionUsable = boundsAreVisible({
    x: winState.x,
    y: winState.y,
    width: winState.width,
    height: winState.height,
  });
  const workArea = screen.getPrimaryDisplay().workAreaSize;
  const restoredWidth = Math.min(winState.width, workArea.width);
  const restoredHeight = Math.min(winState.height, workArea.height);

  const preloadPath = path.join(__dirname, '..', 'preload', 'preload.cjs');
  const linuxIconPath = process.platform === 'linux' ? resolveIconPath() : null;

  const win = new BrowserWindow({
    x: savedPositionUsable ? winState.x : undefined,
    y: savedPositionUsable ? winState.y : undefined,
    width: restoredWidth,
    height: restoredHeight,
    minWidth: 640,
    minHeight: 480,
    show: false,
    title: APP.productName,
    ...(linuxIconPath ? { icon: linuxIconPath } : {}),
    autoHideMenuBar: true,
    titleBarStyle: 'hidden',
    titleBarOverlay: {
      color: '#00000000',
      symbolColor: '#6b7280',
      height: TITLE_BAR_HEIGHT,
    },
    center: !savedPositionUsable,
    backgroundColor: '#1e1e1e',
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      // The preload uses only Electron's sandbox-supported bridge APIs.
      sandbox: true,
      webSecurity: true,
      // Animated GIF/video export captures frames through render-mode paint
      // callbacks. Chromium normally suspends those callbacks when the window
      // is backgrounded or minimized, which can deadlock a long-running export.
      backgroundThrottling: false,
      // `HostEnvironment` is read synchronously by the renderer, so these
      // cannot be fetched over IPC. The sandboxed preload also cannot reach
      // `app.getVersion()`/`app.isPackaged`, and a packaged app defines
      // neither `npm_package_version` nor `NODE_ENV` — leaving the preload to
      // report 0.0.0 and isDev:true to every user. Main owns the truth, so
      // main stamps it onto the renderer's argv.
      additionalArguments: [
        ...hostEnvironmentArguments({
          appVersion: app.getVersion(),
          isDev,
        }),
        ...aiAvailabilityArguments(true),
        ...aiImagesAvailabilityArguments(aiImageService !== null),
        ...speechAvailabilityArguments({
          stt: speechService?.sttAvailable ?? false,
          tts: speechService?.ttsAvailable ?? false,
        }),
        ...embeddingsAvailabilityArguments(embeddingService?.available ?? false),
      ],
    },
  });

  winState.manage(win);
  attachWindowCloseGuard(win);
  attachEditorContextMenu(win);
  // A renderer that dies is loaded again (its unsaved typing comes back from
  // the recovery journal); one that hangs is offered a reload.
  attachRendererRecovery({
    contents: win.webContents,
    ask: (question, signal) => askRendererRecovery(win, question, signal),
    quit: () => app.quit(),
    promptWhenUnresponsive: !isDev && !isAutomation,
  });

  if (isAutomation) {
    win.webContents.on('render-process-gone', (_event, details) => {
      process.stderr.write(
        `[docblocks:e2e] renderer gone: reason=${details.reason} exitCode=${details.exitCode}\n`,
      );
    });
  }

  win.on('closed', () => mainWindow.release(win));

  // A popup never inherits renderer authority. Only canonical HTTP(S) URLs may
  // leave the app, and they always open in the user's default browser.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (automationPrivileges) {
      try {
        const candidate = new URL(url);
        if (
          candidate.protocol === 'app:' &&
          candidate.hostname === APP.rendererHost &&
          candidate.port === '' &&
          candidate.username === '' &&
          candidate.password === '' &&
          candidate.pathname === '/index.html' &&
          candidate.search === '?docblocks-e2e-permission-probe=1' &&
          candidate.hash === ''
        ) {
          // Packaged permission tests need a genuine second WebContents to
          // prove that a canonical URL without main-window ownership is still
          // denied. This exact route is unreachable outside automation builds.
          return { action: 'allow' };
        }
      } catch {
        // Malformed popup targets continue to the deny-by-default policy.
      }
    }
    const externalUrl = parseExternalHttpUrl(url);
    if (externalUrl) {
      void shell.openExternal(externalUrl).catch(() => undefined);
    }
    return { action: 'deny' };
  });

  const developmentOrigin = isDev ? DEV_SERVER_URL : undefined;
  const preventUntrustedNavigation = (event: { preventDefault(): void }, url: string) => {
    if (!isTrustedRendererUrl(url, developmentOrigin)) {
      event.preventDefault();
    }
  };

  win.webContents.on('will-navigate', (event, url) => {
    preventUntrustedNavigation(event, url);
  });

  // Server redirects are a distinct Electron event and otherwise bypass the
  // initial navigation decision. Electron raises it for hosted-video
  // subframes too, which the guard must let through.
  win.webContents.on('will-redirect', (event) => {
    if (blocksRendererRedirect(event, developmentOrigin)) event.preventDefault();
  });

  showWhenReady(win, () => {
    // Drain any pending open requests received before the window existed.
    drainPendingOpenRequests(win);
    notificationService?.windowReady(win);
    handleOpenFileArg(win, process.argv);
  });

  if (isDev) {
    const developmentUrl = new URL(DEV_SERVER_URL);
    if (startupWorkspaceId) developmentUrl.hash = encodeURIComponent(startupWorkspaceId);
    await win.loadURL(developmentUrl.toString());
    win.webContents.openDevTools({ mode: 'detach' });
  } else {
    await win.loadURL(rendererEntryUrl(APP));
  }

  return win;
}

async function prepareApplicationExit(reason: 'app-quit' | 'update-install'): Promise<boolean> {
  if (appExitApproved) return true;
  const prepared = await prepareWindowsForExit(BrowserWindow.getAllWindows(), reason);
  if (!prepared) return false;

  // Settings are not part of the active document transaction, but they still
  // need to reach disk before Electron tears down the process.
  try {
    await flushSettings();
  } catch (error: unknown) {
    // Best effort: a settings failure must not strand a document that was
    // already durably committed and acknowledged by every renderer.
    noteSwallowed('settings.flush', error);
  }

  killAllGitChildren();
  releaseAllScopedResources();
  // Cancel in-flight completions and release the Gezel transport. Bounded: a
  // provider that has stopped answering must not hold the app open.
  aiImageService?.dispose();
  // Kills the semantic search model's utility process, if one is running.
  embeddingService?.dispose();
  if (aiService || speechService) {
    let disposeTimer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      Promise.all([
        aiService?.dispose().catch(() => undefined),
        // Stops the dictation and narration engines' child processes.
        speechService?.dispose().catch(() => undefined),
      ]),
      new Promise<void>((resolve) => {
        disposeTimer = setTimeout(resolve, AI_DISPOSE_TIMEOUT_MS);
      }),
    ]);
    clearTimeout(disposeTimer);
  }
  appExitApproved = true;
  return true;
}

/**
 * Tell the user their settings were abandoned, and where the original went.
 *
 * Presented after the window exists so the warning is a sheet on DocBlocks
 * rather than a bare alert in front of nothing, and deliberately not awaited —
 * a modal the user leaves sitting must not hold up the rest of startup.
 */
function reportSettingsRecovery(win: BrowserWindow, recovery: SettingsRecovery): void {
  const detail =
    recovery.kind === 'unreadable'
      ? [
          'DocBlocks could not read its settings file, so this session started with default settings.',
          'Your settings file has been left untouched — if the problem was temporary, restarting DocBlocks should restore it. Any change you make now will overwrite it.',
          `Location: ${settingsFilePath()}`,
          `Reason: ${recovery.reason}`,
        ]
      : [
          'DocBlocks could not understand its settings file, so this session started with default settings. Your documents are not affected, but registered workspaces may need to be opened again.',
          recovery.quarantinePath
            ? `The original file was not deleted — it was moved to:\n${recovery.quarantinePath}`
            : `The original file could not be moved aside (${recovery.quarantineFailure ?? 'unknown error'}), so it may be overwritten by the next settings change.\nLocation: ${settingsFilePath()}`,
          `Reason: ${recovery.reason}`,
        ];

  void dialog
    .showMessageBox(win, {
      type: 'warning',
      buttons: ['Continue'],
      defaultId: 0,
      title: 'DocBlocks settings were reset',
      message: 'DocBlocks started with default settings.',
      detail: detail.join('\n\n'),
    })
    .catch(() => undefined);
}

/**
 * Last stop for a startup failure. Reaching here means no window exists and
 * none is coming, so the only honest outcomes are to say so and leave.
 */
function reportFatalStartupFailure(error: unknown): void {
  const message = error instanceof Error ? (error.stack ?? error.message) : String(error);
  // showErrorBox is the one dialog API that works with no owner window and no
  // event loop assumptions — the rest of this package's dialog usage is modal
  // on a window that, by definition, does not exist here.
  dialog.showErrorBox(
    'DocBlocks could not start',
    `DocBlocks failed during startup and has to close.\n\n${message}`,
  );
  // Not app.quit(): that fires `before-quit`, which preventDefaults and awaits
  // window/settings teardown this bootstrap may never have set up — a hang on
  // top of a crash. exit() is the truthful response to an unusable process.
  app.exit(1);
}

async function bootstrap(): Promise<void> {
  // First, so everything after it that fails and carries on leaves a record.
  installMainDiagnostics();
  configureDesktopPermissionPolicy({
    session: session.defaultSession,
    getOwner: () => mainWindow.current()?.webContents ?? null,
    developmentOrigin: isDev ? DEV_SERVER_URL : undefined,
    platform: process.platform,
    // macOS only: camera/microphone capture needs a TCC grant that Chromium
    // will not ask for by itself. `systemPreferences` exposes no-op stubs on
    // Windows and Linux, and the policy never calls them there.
    mediaAccess: systemPreferences,
    chooseDisplaySource: (owner, sources) => {
      // Automation cannot operate the native picker menu, which a headless
      // session dismisses at once. Choose a screen, as the policy did before
      // the picker existed, so the packaged smoke still proves the grant.
      // Release packages always show the picker.
      if (automationPrivileges) {
        return Promise.resolve(sources.find((source) => source.id.startsWith('screen:')) ?? null);
      }
      const window = BrowserWindow.fromWebContents(owner);
      return window
        ? pickDisplayCaptureSource(window, sources, (items) => Menu.buildFromTemplate(items))
        : Promise.resolve(null);
    },
    getDisplaySources: async () => {
      try {
        const sources = await listDisplayCaptureSources((options) =>
          desktopCapturer.getSources(options),
        );
        // Automation can only choose a screen, and X11 sometimes lists none.
        // Say so, or a denied packaged smoke has no cause in its process log.
        if (automationPrivileges && !sources.some((source) => source.id.startsWith('screen:'))) {
          process.stderr.write(`[display-capture] no screen among ${sources.length} source(s)\n`);
        }
        return sources;
      } catch (error: unknown) {
        if (automationPrivileges) {
          process.stderr.write(`[display-capture] source lookup failed: ${String(error)}\n`);
        }
        throw error;
      }
    },
  });

  // Strict headers on the top-level DocBlocks renderer only. The default
  // session also carries hosted-video subframes; rewriting their responses
  // with DocBlocks' CSP or same-origin CORP makes Chromium reject them.
  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    const responseHeaders = desktopRendererResponseHeaders(
      details,
      desktopContentSecurityPolicy(isDev),
      isDev ? DEV_SERVER_URL : undefined,
    );
    callback(responseHeaders === null ? {} : { responseHeaders });
  });

  // The app:// renderer sends hosted-video frames no Referer; YouTube refuses
  // those embeds unless the app identifies itself.
  session.defaultSession.webRequest.onBeforeSendHeaders(
    { urls: ONLINE_VIDEO_REFERRER_URLS },
    (details, callback) => {
      const requestHeaders = onlineVideoRequestHeaders(details);
      callback(requestHeaders === null ? {} : { requestHeaders });
    },
  );

  registerAppProtocol();

  // Pre-populate the whitelist with any previously trusted roots from settings.
  // In a MAS build, re-open security-scoped access from the saved bookmark
  // BEFORE registering — otherwise the sandbox denies node:fs on that path.
  // startAccessingBookmark is a no-op outside MAS, so this is inert elsewhere.
  // A broken settings file yields defaults here rather than throwing: losing
  // saved workspaces is recoverable, launching to no window at all is not.
  let settings = await readSettings();
  const settingsRecovery = takeSettingsRecovery();
  const roots = getWorkspaceRoots();
  for (const info of settings.workspaces) {
    startAccessingBookmark(info.bookmark);
  }
  const canonicalWorkspaces = settings.workspaces.map((workspace) => {
    const resolved = path.resolve(workspace.rootPath);
    let rootPath = resolved;
    try {
      rootPath = fs.realpathSync.native(resolved);
    } catch {
      // Offline persisted roots remain registered lexically and fail closed
      // when a filesystem operation later attempts physical resolution.
    }
    return rootPath === workspace.rootPath ? workspace : { ...workspace, rootPath };
  });
  const canonicalized = canonicalWorkspaces.some(
    (workspace, index) => workspace !== settings.workspaces[index],
  );
  const repairedWorkspaces = repairWorkspaceIdentities(canonicalWorkspaces);
  if (canonicalized || repairedWorkspaces.changed) {
    settings = await updateSettings((current) => ({
      ...current,
      workspaces: repairedWorkspaces.records,
    }));
  }
  for (const info of settings.workspaces) {
    roots.register(info.id, info.rootPath);
  }

  // macOS only: versions iCloud set aside when two devices saved a document are
  // collected into its sidecar. Null on other platforms and unstaged checkouts.
  const cloudConflicts = createCloudConflicts({
    platform: process.platform,
    packaged: app.isPackaged,
    resourcesPath: process.resourcesPath,
    appPath: app.getAppPath(),
    systemVersion: process.getSystemVersion(),
  });
  registerFsV2Ipc(
    new FileSystemV2IpcService(undefined, cloudConflicts?.observer),
    handleTrustedChannel,
  );
  // A computer that slept, or sat locked, missed whatever a sync client did
  // meanwhile, and a watcher does not replay it. Tell every window to look
  // again at what it shows, as a phone does when its app returns.
  const announceResume = () => {
    cloudConflicts?.refresh();
    // Reminders that came due while asleep are shown now, before any new set
    // from the renderer could leave them out.
    notificationService?.scheduler.wake();
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) win.webContents.send(LIFECYCLE_EVENTS.resume.name);
    }
  };
  powerMonitor.on('resume', announceResume);
  powerMonitor.on('unlock-screen', announceResume);
  if (cloudConflicts) {
    app.on('browser-window-focus', () => cloudConflicts.refresh());
    const cloudTimer = setInterval(() => {
      if (BrowserWindow.getFocusedWindow()) cloudConflicts.refresh();
    }, 60_000);
    cloudTimer.unref();
    app.on('will-quit', () => {
      clearInterval(cloudTimer);
      cloudConflicts.dispose();
    });
  }
  registerDiagnosticsIpc();
  registerExternalIpc();
  registerWorkspaceIpc();
  registerShellIpc();
  registerClipboardIpc();
  registerExportIpc();
  registerFfmpegIpc();
  registerGitIpc();
  registerWindowLifecycleIpc();
  registerUpdaterIpc(() => prepareApplicationExit('update-install'));
  aiService = createAiHost();
  aiImageService = createAiImageService(aiService);
  registerAiIpc(aiService, aiImageService);
  // Reads preferences and starts AI only after opt-in, without prompting.
  void aiService.start();
  // Engines start lazily on first use; nothing is spawned here.
  speechService = await createSpeechService();
  registerSpeechIpc(speechService);
  // Checks files only; the model's utility process starts on the first batch.
  embeddingService = createEmbeddingService();
  registerEmbeddingsIpc(embeddingService);
  // Re-arms kept reminders and shows any that came due while closed.
  notificationService = await createNotificationService({
    getWindow: () => mainWindow.current(),
    ensureWindow: () => mainWindow.ensure(),
  });
  // Before the window loads: the shell publishes its pinned documents as soon
  // as it mounts, and the tray has to be listening already.
  registerTray(
    { getWindow: () => mainWindow.current(), ensureWindow: () => mainWindow.ensure() },
    settings.tray?.enabled === true,
  );

  // Probe before the renderer loads so its Git UI and the native menu use the
  // same process-lifetime capability. On macOS this never executes the Apple
  // `/usr/bin/git` installer shim.
  const gitAvailable = (await detectGit()) !== null;

  // A source checkout always starts on its dedicated development workspace.
  // The URL hash intentionally wins over renderer last-document state, while
  // OS open-file/deep-link requests still supersede it through the normal
  // launch-request generation path.
  const developmentWorkspace = isDev ? await ensureDevelopmentWorkspace() : undefined;
  const win = await createWindow(developmentWorkspace?.id);
  mainWindow.set(win);
  // The first show can precede the `createWindow()` continuation. Close the
  // narrow interval where an OS event still observed no main window after the
  // first drain and therefore queued one late request.
  drainPendingOpenRequests(win);
  notificationService?.windowReady(win);

  buildMenu(() => mainWindow.current(), gitAvailable, {
    stt: speechService?.sttAvailable ?? false,
    tts: speechService?.ttsAvailable ?? false,
  });
  win.setMenuBarVisibility(false);

  if (settingsRecovery) reportSettingsRecovery(win, settingsRecovery);

  // Store builds (Mac App Store / Microsoft Store) must not self-update — the
  // store delivers updates. Only run the GitHub updater for direct-download builds.
  // Intel Macs are on their final version: explain once instead of updating.
  if (!isDev && !isStoreBuild()) {
    if (isFinalIntelMacBuild()) {
      void showIntelMacFinalNoticeOnce(win).catch((error: unknown) => {
        noteSwallowed('updater.intel-notice', error);
      });
    } else {
      initAutoUpdater();
    }
  }
}

if (gotLock) {
  // Without this catch V8 swallows any rejection from the bootstrap and the
  // user is left staring at a running process with no window and no error.
  // Scoped deliberately to the ready path rather than a blanket
  // process-level handler: registering `process.on('unhandledRejection')`
  // *suppresses* Node's default handling, which would silently downgrade every
  // future hard failure in the app to a log line nobody reads.
  app.whenReady().then(bootstrap).catch(reportFatalStartupFailure);
}

app.on('before-quit', (event) => {
  if (appExitApproved) return;
  event.preventDefault();
  if (appExitPreparing) return;
  appExitPreparing = true;
  void prepareApplicationExit('app-quit').then(
    (prepared) => {
      appExitPreparing = false;
      if (prepared) app.quit();
    },
    () => {
      appExitPreparing = false;
    },
  );
});

app.on('window-all-closed', () => {
  // Normal macOS apps remain active after their final window closes. Test
  // processes must instead terminate deterministically; otherwise a launch
  // failure can leave a headless Electron process (and Playwright worker)
  // alive indefinitely.
  if (process.platform !== 'darwin' || isAutomation) {
    // With the tray icon on and a reminder still to come, keep running so it
    // fires (Windows and Linux; macOS apps stay running anyway).
    if (!isAutomation && trayVisible() && notificationService?.hasPending()) return;
    app.quit();
  }
});

async function reopenWindow(): Promise<void> {
  const gitAvailable = (await detectGit()) !== null;
  const developmentWorkspace = isDev ? await ensureDevelopmentWorkspace() : undefined;
  const win = await createWindow(developmentWorkspace?.id);
  mainWindow.set(win);
  drainPendingOpenRequests(win);
  notificationService?.windowReady(win);
  buildMenu(() => mainWindow.current(), gitAvailable, {
    stt: speechService?.sttAvailable ?? false,
    tts: speechService?.ttsAvailable ?? false,
  });
  win.setMenuBarVisibility(false);
}

app.on('activate', () => mainWindow.ensure());
