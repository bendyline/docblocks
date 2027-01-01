/**
 * End-to-end smoke + key-flow tests for the DocBlocks Electron app.
 *
 * These tests launch the built app (dist/main/main.cjs), attach to its
 * renderer over CDP, and drive the first-launch bootstrap, menu commands,
 * and the IPC path-traversal guard.
 *
 * Runtime expectations: the test runner must have already produced a
 * fresh `npm run build` beforehand (the playwright config assumes the
 * caller handles that — see package.json test:e2e script).
 */

import { test, expect, tourWelcome } from './fixtures.js';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { MemoryContentContainer } from '@bendyline/squisq/storage';
import { containerToZip, zipToContainer } from '@bendyline/squisq-formats/container';
import { getPartBinary, openPackage } from '@bendyline/squisq-formats/ooxml';
import { deriveWorkspaceId } from '../main/workspace-id.js';
import {
  openDocumentAction,
  selectWriteMode,
  showWriteView,
  viewButton,
} from '../../../e2e/helpers/toolbar.js';

test('boots and renders the shell', async ({ launchApp }) => {
  const { window } = await launchApp();
  await window.waitForSelector('.db-shell', { timeout: 30_000 });
  await expect(window.locator('.db-shell')).toBeVisible();
  await expect(window).toHaveTitle('Welcome - DocBlocks');
});

test('loads supported hosted-video frames without rewriting their responses', async ({
  launchApp,
}) => {
  const { window } = await launchApp();
  await window.waitForSelector('.db-shell', { timeout: 30_000 });
  const playerUrl = 'https://www.youtube-nocookie.com/embed/gus8wVPU5lo';
  await window.route(playerUrl, async (route) => {
    await route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><html><body><p>Hosted player ready</p></body></html>',
    });
  });

  await window.evaluate((src) => {
    const frame = document.createElement('iframe');
    frame.title = 'Hosted player probe';
    frame.src = src;
    document.body.append(frame);
  }, playerUrl);

  await expect(
    window.frameLocator('iframe[title="Hosted player probe"]').getByText('Hosted player ready'),
  ).toBeVisible();
});

test('supports hosted players and offers MP4 but not GIF export', async ({ launchApp }) => {
  const { window } = await launchApp();
  await window.waitForSelector('.db-shell', { timeout: 30_000 });

  // Hosted video players cannot opt into the app's embedder policy, and no
  // shipped feature needs SharedArrayBuffer, so the renderer stays unisolated.
  expect(await window.evaluate(() => globalThis.crossOriginIsolated)).toBe(false);

  await tourWelcome(window);
  await openDocumentAction(window, 'Export');

  // The GPL-2.0 ffmpeg.wasm core is no longer packaged in the renderer, so no
  // host supplies an `ffmpegWasm` config and the GIF entry must not render.
  await expect(window.getByRole('menuitem', { name: 'Export animated gif...' })).toHaveCount(0);

  // MP4 export is unaffected: WebCodecs plus MIT mp4-muxer.
  await expect(window.getByRole('menuitem', { name: 'Export video...' })).toBeVisible();
});

test('uses the editor toolbar as the custom titlebar', async ({ launchApp }) => {
  const { window } = await launchApp();
  const toolbar = window.locator('.squisq-toolbar');
  await expect(toolbar).toBeVisible({ timeout: 30_000 });
  await tourWelcome(window);

  const chrome = await toolbar.evaluate((element) => {
    const style = getComputedStyle(element);
    const editorHeader = element.closest('.squisq-editor-header');
    const sidebarHeader = document.querySelector('.db-shell-sidebar-header');
    const editorHeaderRect = editorHeader?.getBoundingClientRect();
    const sidebarHeaderRect = sidebarHeader?.getBoundingClientRect();
    const shell = element.closest('.db-shell');
    return {
      devicePixelRatio: globalThis.devicePixelRatio,
      toolbarHeight: element.getBoundingClientRect().height,
      editorHeaderHeight: editorHeaderRect?.height,
      sidebarHeaderHeight: sidebarHeaderRect?.height,
      wrapped: shell?.classList.contains('db-shell--desktop-toolbar-wrapped') ?? false,
      headerBottomDelta:
        editorHeaderRect && sidebarHeaderRect
          ? editorHeaderRect.bottom - sidebarHeaderRect.bottom
          : null,
      appRegion:
        style.getPropertyValue('-webkit-app-region') || style.getPropertyValue('app-region'),
    };
  });
  const physicalPixel = 1 / chrome.devicePixelRatio;
  // At fractional Windows display scales, Chromium snaps CSS edges to the
  // physical-pixel grid (for example, 41px can measure as 41.333px at 150%).
  // Keep the contract tighter than one physical pixel so a real 1px layout
  // regression still fails.
  const expectedHeaderHeight = chrome.wrapped ? 84 : 42;
  const expectedToolbarHeight = chrome.wrapped ? 84 : 41;
  expect(Math.abs(chrome.toolbarHeight - expectedToolbarHeight)).toBeLessThan(physicalPixel);
  expect(Math.abs((chrome.editorHeaderHeight ?? Infinity) - expectedHeaderHeight)).toBeLessThan(
    physicalPixel,
  );
  expect(Math.abs((chrome.sidebarHeaderHeight ?? Infinity) - expectedHeaderHeight)).toBeLessThan(
    physicalPixel,
  );
  expect(Math.abs(chrome.headerBottomDelta ?? Infinity)).toBeLessThan(physicalPixel);
  expect(chrome.appRegion).toBe('drag');

  // The view button sits centred in the compact 42px titlebar band rather
  // than riding against its top or bottom edge.
  const viewMetrics = await viewButton(toolbar).evaluate((element) => {
    const rect = element.getBoundingClientRect();
    const band = element.closest('.squisq-toolbar-view-tabs')?.getBoundingClientRect();
    return band ? rect.top + rect.height / 2 - (band.top + band.height / 2) : null;
  });
  expect(viewMetrics).not.toBeNull();
  // Chromium can place boxes on quarter pixels, so allow the centres to
  // differ slightly.
  expect(Math.abs(viewMetrics ?? Infinity)).toBeLessThanOrEqual(1.5);

  // The sidebar titlebar ends with a desktop-only dotted grip so its
  // draggable space is visually discoverable.
  // A drag region never receives hover, so the grip yields to the page while
  // the pointer is elsewhere and re-arms when the pointer reaches it. CDP input
  // skips the OS caption hit test, so this pins the renderer's half of that
  // hand-off; a press on the armed grip moving the window is native behavior.
  const sidebarHeader = window.locator('.db-shell-sidebar-header');
  const gripElement = sidebarHeader.locator('.db-window-drag-grip');
  const gripTooltip = window.locator('.db-window-drag-grip-tooltip');
  const gripAppRegion = () =>
    gripElement.evaluate((element) => {
      const style = getComputedStyle(element);
      return style.getPropertyValue('-webkit-app-region') || style.getPropertyValue('app-region');
    });
  await window.mouse.move(8, 200);
  await expect(gripElement).toHaveClass(/db-window-drag-grip--detect-hover/);
  expect(await gripAppRegion()).toBe('no-drag');
  await gripElement.hover();
  await expect(gripTooltip).toHaveText('Use this grippie to drag and move your window around.');
  await expect(gripTooltip).toBeVisible();
  await expect(gripElement).not.toHaveClass(/db-window-drag-grip--detect-hover/);
  const grip = await gripElement.evaluate((element) => {
    const style = getComputedStyle(element);
    const headerRect = element.getBoundingClientRect();
    const gutterTarget = document.elementFromPoint(
      headerRect.right - 4,
      headerRect.top + headerRect.height / 2,
    );
    const gutterGrip = gutterTarget?.closest('.db-window-drag-grip');
    const gutterStyle = gutterGrip ? getComputedStyle(gutterGrip) : null;
    return {
      width: style.width,
      paddingRight: style.paddingRight,
      backgroundImage: style.backgroundImage,
      cursor: style.cursor,
      appRegion:
        style.getPropertyValue('-webkit-app-region') || style.getPropertyValue('app-region'),
      gutterIsGrip: gutterGrip === element,
      gutterAppRegion:
        gutterStyle?.getPropertyValue('-webkit-app-region') ||
        gutterStyle?.getPropertyValue('app-region'),
    };
  });
  expect(grip.width).toBe('20px');
  expect(grip.paddingRight).toBe('8px');
  expect(grip.backgroundImage).toContain('radial-gradient');
  expect(grip.cursor).toBe('grab');
  expect(grip.appRegion).toBe('drag');
  expect(grip.gutterIsGrip).toBe(true);
  expect(grip.gutterAppRegion).toBe('drag');
  // Moving over the page again closes the hint and yields the grip once more.
  await window.mouse.move(8, 200);
  await expect(gripTooltip).toHaveCount(0);
  expect(await gripAppRegion()).toBe('no-drag');

  // Squisq's flexible actions lane owns the empty space between its final
  // formatting control and the fixed document controls. That exact gap must
  // remain draggable even though the lane clips overflowing action buttons.
  await showWriteView(toolbar);
  const actionsLane = toolbar.locator('.squisq-toolbar-actions');
  const actionsGap = await actionsLane.evaluate((element) => {
    const style = getComputedStyle(element);
    const visibleButton = [...element.querySelectorAll<HTMLElement>('.squisq-toolbar-button')].find(
      (button) => getComputedStyle(button).visibility !== 'hidden',
    );
    const buttonStyle = visibleButton ? getComputedStyle(visibleButton) : null;
    return {
      flexGrow: style.flexGrow,
      overflow: style.overflow,
      cursor: style.cursor,
      appRegion:
        style.getPropertyValue('-webkit-app-region') || style.getPropertyValue('app-region'),
      buttonAppRegion:
        buttonStyle?.getPropertyValue('-webkit-app-region') ||
        buttonStyle?.getPropertyValue('app-region'),
    };
  });
  expect(actionsGap.flexGrow).toBe('1');
  expect(actionsGap.overflow).toBe('hidden');
  expect(actionsGap.cursor).toBe('grab');
  expect(actionsGap.appRegion).toBe('drag');
  expect(actionsGap.buttonAppRegion).toBe('no-drag');

  // Interactive controls inside the drag region must remain clickable. The
  // app menu is the header's control; the workspace picker and its settings
  // lead the files toolbar below the titlebar.
  const appMenuButton = sidebarHeader.locator('.db-app-menu-btn');
  await appMenuButton.click();
  await expect(appMenuButton).toHaveAttribute('aria-expanded', 'true');
  await window.keyboard.press('Escape');
  await expect(appMenuButton).toHaveAttribute('aria-expanded', 'false');
  // Source is chosen with a click from the View menu, whose button then
  // carries its name.
  await selectWriteMode(window, 'Source');
  await expect(viewButton(toolbar)).toHaveAttribute('data-active-view', 'raw');
  await expect(viewButton(toolbar)).toHaveAccessibleName('View: Source');

  // macOS owns its global application menu outside the BrowserWindow;
  // Windows/Linux should have no in-window File/Edit/View menu row.
  if (process.platform !== 'darwin') {
    await expect(window.locator('.db-shell [role="menubar"]')).toHaveCount(0);
  }
});

test('keeps the block type dialog below the custom titlebar', async ({ launchApp }) => {
  const { window } = await launchApp();
  await window.evaluate(() => globalThis.resizeTo(972, 600));
  await expect.poll(() => window.evaluate(() => globalThis.innerWidth)).toBeLessThan(1_000);
  await expect(window.locator('.db-shell')).toHaveClass(/db-shell--desktop-toolbar-wrapped/);
  const gateway = window.locator('.db-welcome-gateway');
  await expect(gateway).toBeVisible({ timeout: 30_000 });
  await window.locator('.db-welcome-gateway-cta').click();

  const heading = window.locator('.squisq-wysiwyg-editor h1').first();
  await expect(heading).toBeVisible({ timeout: 30_000 });
  await heading.click();

  const inlineTrigger = window.locator('.squisq-template-picker-trigger').first();
  await expect(inlineTrigger).toHaveCount(1);
  if (!(await inlineTrigger.isVisible())) {
    await window.locator('.squisq-toolbar-overflow-trigger').click();
  }
  const trigger = window.locator('.squisq-template-picker-trigger:visible').first();
  await expect(trigger).toBeVisible();
  await trigger.click();

  const dialog = window.locator('.squisq-template-gallery-dialog');
  const panel = dialog.locator('.squisq-template-gallery-dialog-panel');
  await expect(panel).toBeVisible();

  const geometry = await dialog.evaluate((element) => {
    const dialogRect = element.getBoundingClientRect();
    const panelRect = element
      .querySelector('.squisq-template-gallery-dialog-panel')
      ?.getBoundingClientRect();
    const editorHeaderRect = document
      .querySelector('.squisq-editor-header')
      ?.getBoundingClientRect();
    return {
      dialogTop: dialogRect.top,
      dialogBottom: dialogRect.bottom,
      dialogWidth: dialogRect.width,
      panelTop: panelRect?.top,
      panelWidth: panelRect?.width,
      panelHeight: panelRect?.height,
      titlebarBottom: editorHeaderRect?.bottom,
      viewportWidth: globalThis.innerWidth,
      viewportHeight: globalThis.innerHeight,
    };
  });

  expect(geometry.titlebarBottom).not.toBeUndefined();
  expect(geometry.panelTop).not.toBeUndefined();
  expect(geometry.dialogTop).toBeGreaterThanOrEqual(geometry.titlebarBottom ?? Infinity);
  expect(geometry.panelTop).toBeGreaterThan(geometry.titlebarBottom ?? Infinity);
  expect(geometry.dialogBottom).toBeLessThanOrEqual(geometry.viewportHeight);
  expect(geometry.panelWidth ?? 0).toBeGreaterThan(geometry.dialogWidth * 0.85);
  expect(geometry.panelHeight ?? 0).toBeGreaterThan(geometry.viewportHeight * 0.75);
});

test('aligns the sidebar footer with the editor status bar', async ({ launchApp }) => {
  const { window } = await launchApp();
  const statusBar = window.locator('.squisq-status-bar');
  await expect(statusBar).toBeVisible({ timeout: 30_000 });

  const chrome = await statusBar.evaluate((element) => {
    const statusBarRect = element.getBoundingClientRect();
    const sidebarFooter = document.querySelector('.db-shell-sidebar-footer');
    const sidebarFooterRect = sidebarFooter?.getBoundingClientRect();
    return {
      devicePixelRatio: globalThis.devicePixelRatio,
      statusBarHeight: statusBarRect.height,
      sidebarFooterHeight: sidebarFooterRect?.height,
      topDelta: sidebarFooterRect ? statusBarRect.top - sidebarFooterRect.top : null,
      bottomDelta: sidebarFooterRect ? statusBarRect.bottom - sidebarFooterRect.bottom : null,
      statusBarBorderColor: getComputedStyle(element).borderTopColor,
      sidebarFooterBorderColor: sidebarFooter
        ? getComputedStyle(sidebarFooter).borderTopColor
        : null,
    };
  });

  const physicalPixel = 1 / chrome.devicePixelRatio;
  expect(Math.abs(chrome.statusBarHeight - (chrome.sidebarFooterHeight ?? Infinity))).toBeLessThan(
    physicalPixel,
  );
  expect(Math.abs(chrome.topDelta ?? Infinity)).toBeLessThan(physicalPixel);
  expect(Math.abs(chrome.bottomDelta ?? Infinity)).toBeLessThan(physicalPixel);
  expect(chrome.statusBarBorderColor).toBe(chrome.sidebarFooterBorderColor);
});

test('keeps only the issue report in the sidebar footer', async ({ launchApp }) => {
  const { window } = await launchApp();
  const footer = window.locator('.db-shell-sidebar-footer');
  await expect(footer.getByRole('link', { name: 'Report issue' })).toBeVisible({
    timeout: 30_000,
  });
  // Docs and Terms are the browser build's site links; the app menu has Docs.
  await expect(footer.getByRole('link', { name: 'Docs' })).toHaveCount(0);
  await expect(footer.getByRole('link', { name: 'Terms' })).toHaveCount(0);
});

test('default workspace folder exists on disk after first launch', async ({
  launchApp,
  workspaceDir,
}) => {
  const { window } = await launchApp();
  await window.waitForSelector('.db-shell', { timeout: 30_000 });
  // Main process creates the folder synchronously during getDefault().
  expect(fs.existsSync(workspaceDir)).toBe(true);
  expect(fs.statSync(workspaceDir).isDirectory()).toBe(true);
});

test('workspace dropdown shows the full folder path', async ({ launchApp, workspaceDir }) => {
  // A folder name long enough to take the menu to its width cap on every
  // platform. The menu then reaches past the sidebar, which is what the
  // stacking check below needs; Linux's short temp paths left it inside.
  const folder = path.join(workspaceDir, 'Quarterly planning notes for the whole product team');
  fs.mkdirSync(folder, { recursive: true });
  const { window } = await launchApp([], { DOCBLOCKS_E2E_DEFAULT_ROOT: folder });
  await window.waitForSelector('.db-shell', { timeout: 30_000 });
  const canonicalWorkspaceDir = fs.realpathSync.native(folder);
  // First launch settles behind the welcome screen. Opening the menu before
  // then raced the first workspace load and lost the active row.
  const gateway = window.locator('.db-welcome-gateway');
  await expect(gateway).toBeVisible({ timeout: 30_000 });

  await window.locator('.db-workspace-picker-btn').click();
  const activeWorkspace = window.locator('.db-workspace-dropdown-item--active');
  await expect(activeWorkspace.locator('.db-workspace-path')).toHaveText(canonicalWorkspaceDir);
  await expect(activeWorkspace.locator('.db-workspace-path')).toHaveAttribute(
    'title',
    canonicalWorkspaceDir,
  );

  // The welcome screen covers the editor pane, and the menu crosses into that
  // pane. The part past the sidebar must stay on top; at an equal z-index the
  // screen covered it from the sidebar's edge onward. The picker leads the
  // files toolbar, so a menu at its cap overhangs by its own left inset only
  // (8px at the minimum sidebar width): probe the middle of that strip.
  await expect(gateway).toBeVisible();
  const overhang = await window.evaluate(() => {
    const dropdown = document.querySelector('.db-workspace-dropdown');
    const sidebar = document.querySelector('.db-shell-sidebar');
    if (!dropdown || !sidebar) throw new Error('dropdown or sidebar missing');
    const menu = dropdown.getBoundingClientRect();
    const sidebarRight = sidebar.getBoundingClientRect().right;
    const x = (sidebarRight + menu.right) / 2;
    const hit = document.elementFromPoint(x, menu.top + menu.height / 2);
    return { crosses: menu.right > sidebarRight + 2, onTop: dropdown.contains(hit) };
  });
  expect(overhang).toEqual({ crosses: true, onTop: true });
});

test('seeds Welcome.md on first launch', async ({ launchApp, workspaceDir }) => {
  const { window } = await launchApp();
  await window.waitForSelector('.db-shell', { timeout: 30_000 });
  const welcome = path.join(workspaceDir, 'Welcome.md');
  // The shell seeds the welcome doc asynchronously. Poll the behavior this
  // test owns instead of coupling readiness to mutable rendered copy.
  await expect.poll(() => fs.existsSync(welcome), { timeout: 15_000 }).toBe(true);
  expect(fs.readFileSync(welcome, 'utf8')).toContain('# Welcome to DocBlocks {[title');
});

test('export dialog exposes a remembered native target control', async ({ launchApp }) => {
  const { window } = await launchApp();
  await window.waitForSelector('.db-shell', { timeout: 30_000 });
  await tourWelcome(window);
  await openDocumentAction(window, 'Export');
  await window.getByRole('menuitem', { name: 'Export document...' }).click();

  const exportTarget = window.getByLabel('Export to');
  await expect(exportTarget).toBeVisible();
  await expect(exportTarget).toHaveValue(/Welcome\.pdf$/);
  await expect(window.getByRole('button', { name: 'Choose export location' })).toBeVisible();
});

test('exports Markdown, opens it in DocBlocks, and remembers the open preference', async ({
  launchApp,
  userDataDir,
  workspaceDir,
}) => {
  const target = path.join(userDataDir, 'exported-about.md');
  prepareRememberedExportTarget(userDataDir, workspaceDir, target);
  const { window } = await launchApp();
  await window.waitForSelector('.db-shell', { timeout: 30_000 });
  await tourWelcome(window);

  await openDocumentAction(window, 'Export');
  await window.getByRole('menuitem', { name: 'Export document...' }).click();
  const dialog = window.getByRole('dialog', { name: 'Export Document' });
  await dialog.getByRole('radio', { name: 'Markdown' }).click();
  await expect(dialog.getByLabel('Export to')).toHaveValue(target);
  const openAfterSave = dialog.getByRole('checkbox', { name: 'Open in app after saving' });
  await expect(openAfterSave).not.toBeChecked();
  await openAfterSave.check();
  const checkboxBox = await openAfterSave.boundingBox();
  const saveBox = await dialog.getByRole('button', { name: 'Save MD', exact: true }).boundingBox();
  expect(checkboxBox!.y + checkboxBox!.height).toBeLessThanOrEqual(saveBox!.y);
  await dialog.getByRole('button', { name: 'Save MD', exact: true }).click();

  await expect.poll(() => fs.existsSync(target), { timeout: 20_000 }).toBe(true);
  const exported = fs.readFileSync(target, 'utf8');
  expect(exported.length).toBeGreaterThan(100);
  expect(exported).toContain('# Welcome to DocBlocks {[title');
  await expect(window).toHaveTitle('exported-about - DocBlocks');

  await window.reload();
  await openDocumentAction(window, 'Export');
  await window.getByRole('menuitem', { name: 'Export document...' }).click();
  await expect(window.getByRole('checkbox', { name: 'Open in app after saving' })).toBeChecked();
});

test('exports Word with the welcome diagram drawn as a picture, not ASCII art', async ({
  launchApp,
  userDataDir,
  workspaceDir,
}) => {
  const target = path.join(userDataDir, 'exported-about.docx');
  prepareRememberedExportTarget(userDataDir, workspaceDir, target, 'docx');
  const { window } = await launchApp();
  await window.waitForSelector('.db-shell', { timeout: 30_000 });
  await tourWelcome(window);

  await openDocumentAction(window, 'Export');
  await window.getByRole('menuitem', { name: 'Export document...' }).click();
  const dialog = window.getByRole('dialog', { name: 'Export Document' });
  await dialog.getByRole('radio', { name: 'Word' }).click();
  await expect(dialog.getByLabel('Export to')).toHaveValue(target);
  await dialog.getByRole('button', { name: 'Save DOCX', exact: true }).click();

  await expect.poll(() => fs.existsSync(target), { timeout: 30_000 }).toBe(true);
  const pkg = await openPackage(new Uint8Array(fs.readFileSync(target)).slice().buffer);
  // Drawn in this renderer: a real PNG of a real size.
  const png = new Uint8Array(
    (await getPartBinary(pkg, 'word/media/image1.png')) ?? new ArrayBuffer(0),
  );
  expect([...png.subarray(0, 4)]).toEqual([0x89, 0x50, 0x4e, 0x47]);
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  expect(view.getUint32(16)).toBeGreaterThan(200);
  const documentXml = new TextDecoder().decode(
    (await getPartBinary(pkg, 'word/document.xml')) ?? new ArrayBuffer(0),
  );
  expect(documentXml).toContain('One document, many ways to share it');
  expect(documentXml).not.toMatch(/[┌┐└┘│─]/u);
});

test('content persists across relaunch', async ({ launchApp, workspaceDir }) => {
  // First launch: write a file directly (avoids brittle UI typing).
  const first = await launchApp();
  await first.window.waitForSelector('.db-shell', { timeout: 30_000 });
  const target = path.join(workspaceDir, 'e2e-test.md');
  fs.writeFileSync(target, '# Hello from e2e\nsome body text\n', 'utf8');
  await first.close();

  // Second launch: the file should still be there and the shell should
  // render against the same workspace.
  const second = await launchApp();
  await second.window.waitForSelector('.db-shell', { timeout: 30_000 });
  expect(fs.existsSync(target)).toBe(true);
  expect(fs.readFileSync(target, 'utf8')).toContain('Hello from e2e');
});

test('window close waits for the active document session to flush', async ({
  launchApp,
  workspaceDir,
}) => {
  const { window } = await launchApp();
  await window.waitForSelector('.db-shell', { timeout: 30_000 });

  await tourWelcome(window);
  const editor = window.locator('[contenteditable="true"]').first();
  await expect(editor).toBeVisible({ timeout: 15_000 });
  const sentinel = `close-flush-${Date.now()}`;
  await editor.click();
  await window.keyboard.press('Control+End');
  await window.keyboard.press('Enter');
  await window.keyboard.insertText(sentinel);
  await expect(editor).toContainText(sentinel);

  // Exercise the guarded BrowserWindow close path directly. Production macOS
  // builds remain active after the final window closes, but automation mode
  // exits so a headless application cannot strand the Playwright worker.
  const windowClosed = window.waitForEvent('close');
  await requestWindowClose(window);
  await windowClosed;
  const welcome = path.join(workspaceDir, 'Welcome.md');
  expect(fs.readFileSync(welcome, 'utf8')).toContain(sentinel);
});

test('quick close flushes a loose OS-opened file through its origin target', async ({
  launchApp,
  userDataDir,
}) => {
  const externalFile = path.join(userDataDir, 'quick-close.md');
  fs.writeFileSync(externalFile, '# Loose origin\n', 'utf8');
  const { close, window } = await launchApp([externalFile]);
  const editor = window.locator('[contenteditable="true"]').first();
  await expect(editor).toContainText('Loose origin', { timeout: 30_000 });
  // First-run startup may raise the welcome screen before the OS request
  // lands; the opened file must still end up uncovered.
  await expect(window.locator('.db-welcome-gateway')).toHaveCount(0);

  const sentinel = `loose-close-${Date.now()}`;
  await editor.click();
  await window.keyboard.press('Control+End');
  await window.keyboard.press('Enter');
  await window.keyboard.insertText(sentinel);
  await expect(editor).toContainText(sentinel);

  await close();
  expect(fs.readFileSync(externalFile, 'utf8')).toContain(sentinel);
});

test('a loose OS-opened file shows the media beside it, and nothing outside', async ({
  launchApp,
  userDataDir,
}) => {
  const folder = path.join(userDataDir, 'loose-media');
  const pixel = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64',
  );
  fs.mkdirSync(path.join(folder, 'shots', 'journey'), { recursive: true });
  fs.mkdirSync(path.join(folder, 'report_files'), { recursive: true });
  fs.writeFileSync(path.join(folder, 'shots', 'journey', 'beside.png'), pixel);
  fs.writeFileSync(path.join(folder, 'report_files', 'sidecar.png'), pixel);
  fs.writeFileSync(path.join(userDataDir, 'outside.png'), pixel);
  fs.symlinkSync(path.join(userDataDir, 'outside.png'), path.join(folder, 'shots', 'linked.png'));
  const report = path.join(folder, 'report.md');
  fs.writeFileSync(
    report,
    [
      '# Loose media',
      '',
      '<img src="shots/journey/beside.png" alt="beside" width="40">',
      '',
      '![sidecar](report_files/sidecar.png)',
      '',
      '![escape](../outside.png)',
      '',
      '![linked](shots/linked.png)',
      '',
    ].join('\n'),
    'utf8',
  );

  const { window } = await launchApp([report]);
  await expect(window.locator('[contenteditable="true"]').first()).toContainText('Loose media', {
    timeout: 30_000,
  });
  const figures = window.locator('figure[data-image-state]');
  await expect(figures).toHaveCount(4);
  // Beside the document, as other tools write it, and in its own sidecar.
  await expect(figures.nth(0)).toHaveAttribute('data-image-state', 'ready');
  await expect(figures.nth(1)).toHaveAttribute('data-image-state', 'ready');
  // Above the folder, and through a link that leaves it.
  await expect(figures.nth(2)).toHaveAttribute('data-image-state', 'error');
  await expect(figures.nth(3)).toHaveAttribute('data-image-state', 'error');
});

test('an approved window close cannot be vetoed again by renderer beforeunload', async ({
  launchApp,
}) => {
  const { window } = await launchApp();
  await expect(window.locator('.squisq-status-item').first()).toBeVisible({ timeout: 30_000 });
  // Electron handles the veto in main, rather than showing a JavaScript
  // dialog. Stop Playwright's automatic dialog dismissal racing that handler.
  window.on('dialog', () => {});
  // The session is saved, so the main-owned handshake approves this close.
  // A conflict (including Close Without Saving) or a stale React effect can
  // leave the browser guard installed even after that approval.
  await window.evaluate(() => {
    globalThis.addEventListener('beforeunload', (event) => {
      event.preventDefault();
      event.returnValue = '';
    });
  });
  const closed = window.waitForEvent('close', { timeout: 5_000 });
  await requestWindowClose(window);
  await closed;
});

test('quick close repacks a DBK origin before acknowledging window destruction', async ({
  launchApp,
  userDataDir,
}) => {
  const externalBundle = path.join(userDataDir, 'quick-bundle.dbk');
  const source = new MemoryContentContainer();
  await source.writeFile(
    'quick-bundle.md',
    new TextEncoder().encode('# Bundle origin\n'),
    'text/markdown',
  );
  const sourceBlob = await containerToZip(source);
  fs.writeFileSync(externalBundle, Buffer.from(await sourceBlob.arrayBuffer()));

  const { close, window } = await launchApp([externalBundle]);
  const editor = window.locator('[contenteditable="true"]').first();
  await expect(editor).toContainText('Bundle origin', { timeout: 30_000 });

  const sentinel = `bundle-close-${Date.now()}`;
  await editor.click();
  await window.keyboard.press('Control+End');
  await window.keyboard.press('Enter');
  await window.keyboard.insertText(sentinel);
  await expect(editor).toContainText(sentinel);

  await close();
  const committed = await zipToContainer(fs.readFileSync(externalBundle));
  const committedDocument = await committed.readFile('quick-bundle.md');
  expect(new TextDecoder().decode(committedDocument ?? undefined)).toContain(sentinel);
});

test('keeping a local DBK conflict saves durable content without replaying the stale memory baseline', async ({
  launchApp,
  userDataDir,
}) => {
  const externalBundle = path.join(userDataDir, 'conflicted-bundle.dbk');
  const documentName = 'conflicted-bundle.md';
  await writeDbkDocument(externalBundle, documentName, '# Baseline A\n');

  const { close, window } = await launchApp([externalBundle]);
  const editor = window.locator('[contenteditable="true"]').first();
  await expect(editor).toContainText('Baseline A', { timeout: 30_000 });

  // Change the origin to B without changing the transient provider, then
  // create local branch C. The first autosave must enter conflict.
  await writeDbkDocument(externalBundle, documentName, '# External B\n');
  const sentinel = `Local C ${Date.now()}`;
  await editor.click();
  await window.keyboard.press('Control+End');
  await window.keyboard.press('Enter');
  await window.keyboard.insertText(sentinel);

  await window.getByRole('button', { name: 'Resolve', exact: true }).click({ timeout: 15_000 });
  const keepMine = window.getByRole('button', { name: 'Keep mine' });
  await expect(keepMine).toBeVisible({ timeout: 15_000 });
  await keepMine.click();

  await expect(window.getByText('Your version was saved.')).toBeVisible({ timeout: 15_000 });
  await expect(keepMine).toBeHidden();
  await expect
    .poll(async () => readDbkDocument(externalBundle, documentName), { timeout: 15_000 })
    .toContain(sentinel);
  await close();
});

test('renderer cannot read files outside the workspace root', async ({
  launchApp,
  workspaceDir,
}) => {
  fs.writeFileSync(path.join(workspaceDir, 'inside.md'), '# Inside\n');
  const { window } = await launchApp();
  await window.waitForSelector('.db-shell', { timeout: 30_000 });

  // Drive the traversal probe through the exposed host API so we exercise
  // the IPC boundary (not just the renderer's own path parsing): a real,
  // registered workspace, where only the path is wrong.
  const result = await window.evaluate(async () => {
    type Result = { ok: boolean; value?: { data: ArrayBuffer } | null; error?: { code: string } };
    const host = (
      window as unknown as {
        docBlocksHost?: {
          workspaces: { getDefault(): Promise<{ id: string }> };
          fsV2: {
            open(request: {
              instanceId: string;
              providerId: string;
              label: string;
            }): Promise<{ ok: boolean }>;
            readFile(instanceId: string, path: string): Promise<Result>;
            dispose(instanceId: string): Promise<unknown>;
          };
        };
      }
    ).docBlocksHost;
    if (!host) return { inside: false, outside: 'no-host' };
    const workspace = await host.workspaces.getDefault();
    const instanceId = `traversal-${Date.now()}`;
    const opened = await host.fsV2.open({ instanceId, providerId: workspace.id, label: 'Probe' });
    if (!opened.ok) return { inside: false, outside: 'not-opened' };
    try {
      const inside = await host.fsV2.readFile(instanceId, 'inside.md');
      let outside: string;
      try {
        const escaped = await host.fsV2.readFile(instanceId, '../../etc/passwd');
        outside = escaped.ok ? 'read' : `refused:${escaped.error?.code ?? 'unknown'}`;
      } catch (error: unknown) {
        outside = `refused:${error instanceof Error ? error.message : String(error)}`;
      }
      return { inside: inside.ok && inside.value !== null, outside };
    } finally {
      await host.fsV2.dispose(instanceId);
    }
  });

  expect(result.inside, `in-workspace read: ${JSON.stringify(result)}`).toBe(true);
  expect(result.outside, `path-traversal probe: ${JSON.stringify(result)}`).toMatch(/^refused:/u);
});

async function requestWindowClose(window: import('@playwright/test').Page): Promise<void> {
  await window.evaluate(() => {
    const host = (
      globalThis as {
        docBlocksHost?: { lifecycle?: { requestWindowClose(): void } };
      }
    ).docBlocksHost;
    if (!host?.lifecycle) throw new Error('Desktop lifecycle API is unavailable.');
    host.lifecycle.requestWindowClose();
  });
}

async function writeDbkDocument(filePath: string, documentName: string, content: string) {
  const container = new MemoryContentContainer();
  await container.writeFile(documentName, new TextEncoder().encode(content), 'text/markdown');
  const blob = await containerToZip(container);
  fs.writeFileSync(filePath, Buffer.from(await blob.arrayBuffer()));
}

async function readDbkDocument(filePath: string, documentName: string): Promise<string> {
  try {
    const container = await zipToContainer(fs.readFileSync(filePath));
    const content = await container.readFile(documentName);
    return new TextDecoder().decode(content ?? undefined);
  } catch {
    // Poll through the origin's atomic replacement window.
    return '';
  }
}

function prepareRememberedExportTarget(
  userDataDir: string,
  workspaceDir: string,
  target: string,
  extension = 'md',
): void {
  const workspaceId = deriveWorkspaceId(fs.realpathSync.native(workspaceDir));
  const access = { path: target, confirmedByPicker: true as const };
  const exportTargets: Record<
    string,
    { last: typeof access; byExtension: Record<string, typeof access> }
  > = {};
  for (const selectedFile of ['Welcome.md', '/Welcome.md']) {
    const documentId = JSON.stringify([workspaceId, selectedFile]);
    const key = createHash('sha256').update(documentId).digest('hex');
    exportTargets[key] = { last: access, byExtension: { [extension]: access } };
  }
  fs.writeFileSync(
    path.join(userDataDir, 'settings.json'),
    JSON.stringify({ workspaces: [], exportTargets }),
    'utf8',
  );
}
