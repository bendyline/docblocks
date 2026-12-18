import { expect, test } from './helpers/test.js';
import { openInitializedSite } from './helpers/site.js';
import {
  closeViewMenu,
  openBlockTypePicker,
  openInsertMenu,
  openViewMenu,
  selectUseMode,
  selectWriteMode,
  viewButton,
} from './helpers/toolbar.js';
import {
  buildSharedDocumentUrl,
  createSharedDocumentArchive,
} from '../packages/react/src/Export/shared-document.js';
import { WELCOME_DOCUMENT_CONTENT } from '../packages/react/src/DocBlocksShell/welcome-document.js';
import { parseMarkdown } from '@bendyline/squisq/markdown';
import { markdownDocToXlsx } from '@bendyline/squisq-formats/xlsx';
import { createDocument, documentTitleField, newDocumentGallery } from './helpers/new-document.js';

test.describe('SEO bootstrap shell', () => {
  test('resembles the app chrome before React mounts', async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem('docblocks:themePreference', 'dark');
    });
    await page.route('**/src/main.tsx*', (route) => route.abort());
    await page.goto('/');

    await expect(page.locator('html')).toHaveAttribute('data-db-theme', 'dark');
    const bootstrap = page.locator('.db-seo-bootstrap');
    const sidebar = page.locator('.db-seo-bootstrap-sidebar');
    const toolbar = page.locator('.db-seo-bootstrap-toolbar');
    const document = page.locator('.db-seo-bootstrap-document');
    await expect(bootstrap).toBeVisible();
    await expect(sidebar).toBeVisible();
    await expect(toolbar).toBeVisible();
    await expect(document.getByRole('heading', { level: 1 })).toHaveText(
      'Turn notes into next steps.',
    );

    const metrics = await bootstrap.evaluate((element) => {
      const sidebar = element.querySelector<HTMLElement>('.db-seo-bootstrap-sidebar');
      const toolbar = element.querySelector<HTMLElement>('.db-seo-bootstrap-toolbar');
      const document = element.querySelector<HTMLElement>('.db-seo-bootstrap-document');
      const headline = document?.querySelector<HTMLElement>('h1');
      if (!sidebar || !toolbar || !document || !headline) {
        throw new Error('Static app-shell landmarks were not found');
      }
      const sidebarBox = sidebar.getBoundingClientRect();
      const toolbarBox = toolbar.getBoundingClientRect();
      const documentBox = document.getBoundingClientRect();
      return {
        display: getComputedStyle(element).display,
        sidebarWidth: Math.round(sidebarBox.width),
        toolbarHeight: Math.round(toolbarBox.height),
        documentStartsAfterSidebar: documentBox.left >= sidebarBox.right,
        background: getComputedStyle(element).backgroundColor,
        headlineFontSize: getComputedStyle(headline).fontSize,
      };
    });

    expect(metrics.display).toBe('grid');
    // The app's default sidebar width, so the mounted shell does not jump.
    expect(metrics.sidebarWidth).toBe(320);
    // The toolbar the app opens with: the document's name and one Write view
    // button, not the Write / Source / Slideshow tabs it replaced.
    await expect(toolbar.locator('.db-seo-bootstrap-title')).toHaveText('Welcome');
    await expect(toolbar.locator('.db-seo-bootstrap-view')).toHaveText('Write');
    await expect(toolbar).not.toContainText('Slideshow');
    expect(metrics.toolbarHeight).toBe(48);
    expect(metrics.documentStartsAfterSidebar).toBe(true);
    expect(metrics.background).toBe('rgb(26, 24, 18)');
    expect(metrics.headlineFontSize).toBe('16px');
  });
});

test.describe('Static product routes', () => {
  test('serves a directory index without exposing index.html in the URL', async ({ page }) => {
    await page.goto('/desktop/?source=e2e');

    await expect(page).toHaveURL(/\/desktop\/\?source=e2e$/);
    await expect(page.locator('.hero-product')).toHaveText('Turn notes into next steps.');
  });

  // Trademark specimens: the USPTO reads a stacked "DOC / BLOCKS" logo as two
  // words, and will not pick DOCBLOCKS out of a phrase such as "DocBlocks
  // Desktop". Each product page needs the name alone on one line.
  for (const route of ['/apps/', '/web/', '/desktop/', '/vscode/', '/cli/']) {
    test(`shows DocBlocks on its own line on ${route}`, async ({ page }) => {
      await page.goto(route);

      await expect(page.getByRole('heading', { level: 1 })).toHaveText('DocBlocks');
      const wordmarkAspect = await page.locator('.site-header .brand img').evaluate((img) => {
        const { width, height } = img.getBoundingClientRect();
        return width / height;
      });
      expect(wordmarkAspect).toBeGreaterThan(5);
    });
  }
});

test.describe('DocBlocks App', () => {
  test.beforeEach(async ({ page }) => {
    await openInitializedSite(page);
  });

  test('loads and shows the shell', async ({ page }) => {
    const shell = page.locator('.db-shell');
    await expect(shell).toBeVisible();
    await expect(page).toHaveTitle('DocBlocks — Notes, plans and checklists');
    await expect(page.locator('main.db-shell-editor-area')).toBeVisible();
  });

  test('renders Mermaid diagrams through the Vite dev server', async ({ page }) => {
    const archive = await createSharedDocumentArchive(
      '# Mermaid diagram\n\n```mermaid\ngraph TD\n  A[DocBlocks] --> B[Squisq]\n```\n',
      'mermaid.md',
    );
    const sharedUrl = buildSharedDocumentUrl(page.url(), archive, null);

    await page.evaluate((url) => {
      window.history.pushState(null, '', url);
      window.dispatchEvent(new PopStateEvent('popstate'));
    }, sharedUrl);

    // The shared page is for reading. Check the interactive diagram nodes
    // in the editable copy, just as a recipient would.
    await page.getByRole('button', { name: 'Save a copy to edit' }).click();
    await page
      .getByRole('dialog', { name: 'Save a copy' })
      .getByRole('button', { name: 'Save copy' })
      .click();
    const diagram = page.locator('[aria-label="flowchart-v2 diagram editor"]');
    await expect(diagram).toBeVisible({ timeout: 15_000 });
    await expect(
      diagram.getByRole('button', { name: 'DocBlocks, rect Mermaid node' }),
    ).toBeVisible();
    await expect(diagram.getByRole('button', { name: 'Squisq, rect Mermaid node' })).toBeVisible();
    await expect(page.locator('.squisq-mermaid-render-error')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Copy code to clipboard' })).toHaveCount(0);
  });

  for (const preview of [
    { label: 'Page', sharedMode: 'page', iframe: false },
    { label: 'Document', sharedMode: 'document', iframe: true },
  ] as const) {
    test(`copies ordinary fenced code from the ${preview.label} preview`, async ({ page }) => {
      const code = 'npm run all';
      const archive = await createSharedDocumentArchive(
        `# Build\n\n\`\`\`shell\n${code}\n\`\`\`\n`,
        'build.md',
      );
      const sharedUrl = buildSharedDocumentUrl(page.url(), archive, preview.sharedMode);
      await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], {
        origin: new URL(page.url()).origin,
      });

      await page.evaluate((url) => {
        window.history.pushState(null, '', url);
        window.dispatchEvent(new PopStateEvent('popstate'));
      }, sharedUrl);

      // Popstate starts shared-archive decoding asynchronously. Wait until
      // the transient document has replaced the welcome document before
      // interacting with its toolbar, or this click can target the obsolete
      // editor and be lost when the shared document mounts. It keeps the
      // sender's file name rather than becoming "shared.md".
      await expect(page.locator('.db-tree-row[data-path$="build.md"]')).toHaveAttribute(
        'aria-selected',
        'true',
        { timeout: 15_000 },
      );
      // The shared link already requests this mode. Verify it is applied
      // without issuing a second, potentially competing view change.
      await expect(viewButton(page)).toHaveAccessibleName('View: ' + preview.label, {
        timeout: 15000,
      });
      const copyButton = preview.iframe
        ? page.frameLocator('iframe').getByRole('button', { name: 'Copy code to clipboard' })
        : page.getByRole('button', { name: 'Copy code to clipboard' });
      await expect(copyButton).toBeVisible({ timeout: 15_000 });
      await copyButton.click();
      await expect(copyButton).toHaveText('Copied');
      await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(code);
    });
  }

  test('has a sidebar with workspace picker', async ({ page }) => {
    const sidebar = page.locator('.db-shell-sidebar');
    await expect(sidebar).toBeVisible();

    const picker = page.locator('.db-workspace-picker-btn');
    await expect(picker).toBeVisible();
  });

  test('shows the document pane when the sidebar is dragged closed', async ({ page }) => {
    const editor = page.locator('[contenteditable="true"]').first();
    await expect(editor).toBeVisible({ timeout: 10_000 });

    const resizer = page.getByRole('separator', { name: 'Resize sidebar' });
    const box = await resizer.boundingBox();
    if (!box) throw new Error('Sidebar resizer not found');

    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(100, box.y + box.height / 2);

    const collapsePreview = page.locator('.db-sidebar-collapse-preview');
    await expect(collapsePreview).toBeVisible();
    await expect(collapsePreview).toContainText('Release to hide files');
    await expect(collapsePreview.locator('svg')).toBeVisible();

    // Crossing back over the threshold cancels the preview; crossing it once
    // more restores the affordance before the pointer is released.
    await page.mouse.move(box.x + 20, box.y + box.height / 2);
    await expect(collapsePreview).not.toBeVisible();
    await page.mouse.move(100, box.y + box.height / 2);
    await expect(collapsePreview).toBeVisible();
    await page.mouse.up();

    await expect(page.locator('.db-shell-sidebar')).not.toBeVisible();
    await expect(editor).toBeVisible();
    const showFilesButton = page.getByRole('button', { name: 'Show file list' });
    await expect(showFilesButton).toBeVisible();
    await expect(showFilesButton.locator('.db-mobile-files-icon svg')).toBeVisible();
  });

  test('shows the app menu button', async ({ page }) => {
    const menuBtn = page.locator('.db-app-menu-btn');
    await expect(menuBtn).toBeVisible();
  });

  test('app menu opens and shows About', async ({ page }) => {
    await page.locator('.db-app-menu-btn').click();
    const dropdown = page.locator('.db-app-menu-dropdown');
    await expect(dropdown).toBeVisible();

    await expect(dropdown.getByText('About')).toBeVisible();
  });

  test('app menu closes on outside click', async ({ page }) => {
    await page.locator('.db-app-menu-btn').click();
    await expect(page.locator('.db-app-menu-dropdown')).toBeVisible();

    // Click outside the menu
    await page.locator('.db-shell-sidebar-footer').click();
    await expect(page.locator('.db-app-menu-dropdown')).not.toBeVisible();
  });

  test('shell popovers close on Escape and return focus to their triggers', async ({ page }) => {
    const appMenu = page.locator('.db-app-menu-btn');
    await appMenu.click();
    await expect(page.locator('.db-app-menu-dropdown')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('.db-app-menu-dropdown')).not.toBeVisible();
    await expect(appMenu).toBeFocused();

    const workspacePicker = page.locator('.db-workspace-picker-btn');
    await workspacePicker.click();
    await expect(page.locator('.db-workspace-dropdown')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('.db-workspace-dropdown')).not.toBeVisible();
    await expect(workspacePicker).toBeFocused();

    const exportMenu = page.getByRole('button', { name: 'Export and share' });
    await exportMenu.click();
    await expect(page.locator('.db-toolbar-menu-dropdown')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('.db-toolbar-menu-dropdown')).not.toBeVisible();
    await expect(exportMenu).toBeFocused();
  });

  test('applies and persists Write canvas typography settings', async ({ page }) => {
    await page.locator('.db-app-menu-btn').click();
    await page.getByRole('menuitem', { name: 'Settings' }).click();

    const dialog = page.getByRole('dialog', { name: 'Settings' });
    const dialogLayout = await dialog.evaluate((element) => {
      const dialogRect = element.getBoundingClientRect();
      const accentRects = Array.from(
        element.querySelectorAll<HTMLElement>('.db-settings-accent'),
        (accent) => accent.getBoundingClientRect(),
      );
      return {
        width: Math.round(dialogRect.width),
        top: Math.round(dialogRect.top),
        bottom: Math.round(dialogRect.bottom),
        viewportHeight: window.innerHeight,
        accentRows: new Set(accentRects.map((rect) => Math.round(rect.top))).size,
        accentsInsideDialog: accentRects.every(
          (rect) => rect.left >= dialogRect.left && rect.right <= dialogRect.right,
        ),
      };
    });
    expect(dialogLayout.width).toBeGreaterThanOrEqual(550);
    expect(dialogLayout.top).toBeGreaterThanOrEqual(16);
    expect(dialogLayout.bottom).toBeLessThanOrEqual(dialogLayout.viewportHeight - 16);
    expect(dialogLayout.accentRows).toBe(2);
    expect(dialogLayout.accentsInsideDialog).toBe(true);

    const textSize = dialog.getByRole('slider', { name: 'Text size' });
    const lineSpacing = dialog.getByRole('slider', { name: 'Line spacing' });
    await expect(textSize).toHaveValue('16');
    await expect(lineSpacing).toHaveValue('1.7');

    await textSize.fill('20');
    await lineSpacing.fill('2');
    await expect(dialog.getByText('20px', { exact: true })).toBeVisible();
    await expect(dialog.getByText('2\u00d7', { exact: true })).toBeVisible();
    await expect
      .poll(() =>
        page.locator('.squisq-editor-shell').evaluate((element) => ({
          textSize: getComputedStyle(element).getPropertyValue('--squisq-write-text-size').trim(),
          lineSpacing: getComputedStyle(element)
            .getPropertyValue('--squisq-write-line-spacing')
            .trim(),
        })),
      )
      .toEqual({ textSize: '20px', lineSpacing: '2' });
    expect(await page.evaluate(() => localStorage.getItem('docblocks:writeCanvasSettings'))).toBe(
      JSON.stringify({ textSize: 20, lineSpacing: 2, fontScheme: 'theme' }),
    );

    await page.reload();
    await expect(page.locator('.squisq-editor-shell')).toBeVisible({ timeout: 15_000 });
    await expect
      .poll(() =>
        page.locator('.squisq-editor-shell').evaluate((element) => ({
          textSize: getComputedStyle(element).getPropertyValue('--squisq-write-text-size').trim(),
          lineSpacing: getComputedStyle(element)
            .getPropertyValue('--squisq-write-line-spacing')
            .trim(),
        })),
      )
      .toEqual({ textSize: '20px', lineSpacing: '2' });
  });

  test('keeps Settings reachable and reflows accents in a compact viewport', async ({ page }) => {
    await page.setViewportSize({ width: 460, height: 460 });
    await page.locator('.db-app-menu-btn').click();
    await page.getByRole('menuitem', { name: 'Settings' }).click();

    const layout = await page.getByRole('dialog', { name: 'Settings' }).evaluate((element) => {
      const dialogRect = element.getBoundingClientRect();
      const panel = element.querySelector<HTMLElement>('.db-settings-panel:not([hidden])');
      const accentRects = Array.from(
        element.querySelectorAll<HTMLElement>('.db-settings-accent'),
        (accent) => accent.getBoundingClientRect(),
      );
      if (!panel) throw new Error('Settings section panel was not found');
      return {
        left: Math.round(dialogRect.left),
        right: Math.round(dialogRect.right),
        top: Math.round(dialogRect.top),
        bottom: Math.round(dialogRect.bottom),
        accentRows: new Set(accentRects.map((rect) => Math.round(rect.top))).size,
        panelScrolls: panel.scrollHeight > panel.clientHeight,
        sectionPicker: element.querySelector('.db-settings-section-picker select') !== null,
        tablist: element.querySelector('[role="tablist"]') !== null,
      };
    });

    // A compact window has no margin to spare, so the wide Settings dialog
    // becomes a sheet that fills it.
    expect(layout).toMatchObject({ left: 0, right: 460, top: 0, bottom: 460 });
    expect(layout.accentRows).toBe(3);
    // Too narrow for the tab rail: sections come from a dropdown instead.
    expect(layout.sectionPicker).toBe(true);
    expect(layout.tablist).toBe(false);
    expect(layout.panelScrolls).toBe(true);
  });

  test('moves a shared temporary document into a workspace and closes the temporary workspace', async ({
    page,
  }) => {
    const archive = await createSharedDocumentArchive(
      '# Moved shared document\n\nContent that should survive the move.\n',
      'shared.md',
    );
    const sharedUrl = buildSharedDocumentUrl(page.url(), archive, null);
    await page.evaluate((url) => {
      window.history.pushState(null, '', url);
      window.dispatchEvent(new PopStateEvent('popstate'));
    }, sharedUrl);

    await expect(page.locator('.db-workspace-picker-label')).toHaveText('Shared document');
    await expect(viewButton(page)).toHaveAccessibleName('View: Page');
    await page.getByRole('button', { name: 'Save a copy to edit' }).click();

    const moveForm = page.getByRole('dialog', { name: 'Save a copy' });
    await expect(moveForm).toBeVisible();
    await moveForm.getByLabel('Save in').selectOption({ label: 'My Documents' });
    await moveForm.getByRole('button', { name: 'Save copy', exact: true }).click();

    await expect(page.locator('.db-workspace-picker-label')).toHaveText('My Documents');
    await expect(page).toHaveURL(/#default\/shared\.md$/);
    await expect(page.getByRole('heading', { name: 'Moved shared document' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Save a copy to edit' })).toHaveCount(0);

    await page.locator('.db-workspace-picker-btn').click();
    await expect(page.locator('.db-workspace-heading', { hasText: 'Shared document' })).toHaveCount(
      0,
    );
  });

  test('exports the active document as an exact Markdown download', async ({ page }) => {
    await page.getByRole('button', { name: 'Export and share' }).click();
    await page.getByRole('menuitem', { name: 'Export document...' }).click();

    const dialog = page.getByRole('dialog', { name: 'Export Document' });
    await dialog.getByRole('radio', { name: 'Markdown' }).click();
    const downloadPromise = page.waitForEvent('download');
    await dialog.getByRole('button', { name: 'Save MD to Downloads', exact: true }).click();
    const download = await downloadPromise;

    expect(download.suggestedFilename()).toBe('Welcome.md');
    const downloadPath = await download.path();
    if (!downloadPath) throw new Error('Browser export did not produce a downloadable file');
    const bytes = await import('node:fs/promises').then((fs) => fs.readFile(downloadPath));
    expect(bytes.toString('utf8')).toBe(WELCOME_DOCUMENT_CONTENT);
  });

  test('leads the files toolbar with the named workspace picker, on one row', async ({ page }) => {
    const header = page.locator('.db-shell-sidebar-header');
    const toolbar = page.locator('.db-file-explorer > .db-explorer-toolbar');
    const picker = toolbar.getByRole('button', { name: /^Switch workspace, current:/ });
    const settings = toolbar.getByRole('button', { name: 'Workspace settings', exact: true });
    const label = toolbar.locator('.db-workspace-picker-label');
    const labelCutShort = () =>
      label.evaluate((element) => element.scrollWidth > element.clientWidth);

    // The default 320px sidebar has room for the workspace's name beside the
    // file actions.
    await expect(picker).toHaveAccessibleName('Switch workspace, current: My Documents');
    await expect(label).toBeVisible();
    await expect(label).toHaveText('My Documents');
    expect(await labelCutShort()).toBe(false);
    await expect(toolbar.locator('.db-workspace-picker-compact-icon')).toBeHidden();
    await expect(settings).toBeVisible();
    await expect(toolbar.locator('.db-explorer-workspace-name')).toHaveCount(0);

    // Both left the header for the toolbar, ahead of the file actions; the
    // places (Home, Tasks, ...) sit in the header above the toolbar.
    await expect(header.locator('.db-workspace-picker, .db-ws-settings')).toHaveCount(0);
    const layout = () =>
      toolbar.evaluate((element) => {
        const left = (selector: string) =>
          element.querySelector(selector)!.getBoundingClientRect().left;
        const nav = document.querySelector('.db-shell-nav');
        return {
          picker: left('.db-workspace-picker-btn'),
          settings: left('.db-ws-settings-btn'),
          actions: left('.db-explorer-actions'),
          rows: new Set(
            [...element.querySelectorAll('button')]
              .filter((button) => button.getBoundingClientRect().width > 0)
              .map((button) => Math.round(button.getBoundingClientRect().top)),
          ).size,
          navAbove: nav
            ? nav.getBoundingClientRect().bottom <= element.getBoundingClientRect().top
            : true,
        };
      });
    const order = await layout();
    expect(order.picker).toBeLessThan(order.settings);
    expect(order.settings).toBeLessThan(order.actions);
    expect(order.rows).toBe(1);
    expect(order.navAbove).toBe(true);

    // A name too long for the room is cut short; the actions keep the row.
    await picker.click();
    await page
      .locator('.db-workspace-dropdown')
      .getByRole('button', { name: 'New Workspace' })
      .click();
    await page.getByLabel('Workspace name').fill('Quarterly planning notes and drafts');
    await page.getByRole('button', { name: 'Create', exact: true }).click();
    await expect(label).toHaveText('Quarterly planning notes and drafts');
    expect(await labelCutShort()).toBe(true);
    expect((await layout()).rows).toBe(1);
  });

  test('has toolbar with new file and new folder buttons', async ({ page }) => {
    const toolbar = page.locator('.db-explorer-toolbar');
    await expect(toolbar).toBeVisible();

    const buttons = toolbar.locator('.db-explorer-btn');
    // Two sort controls, +D, +F and Import. Clipboard capture is Quick Jot's.
    await expect(buttons).toHaveCount(5);
    // Search sits in the header, right after Home: it can cover every workspace.
    await expect(toolbar.getByRole('button', { name: /^Search/ })).toHaveCount(0);
    const places = page.getByRole('navigation', { name: 'Home and lists' });
    await expect(
      places.getByRole('button', { name: 'Search', exact: true }).locator('svg.lucide-search'),
    ).toBeVisible();
    const placeNames = await places
      .getByRole('button')
      .evaluateAll((elements) => elements.map((element) => element.getAttribute('aria-label')));
    expect(placeNames.slice(0, 2)).toEqual(['Home', 'Search']);
    await expect(
      toolbar.getByRole('button', { name: 'Import files' }).locator('svg.lucide-file-up'),
    ).toBeVisible();
    const newFileButton = toolbar.getByRole('button', { name: 'New File' });
    const newFolderButton = toolbar.getByRole('button', { name: 'New Folder' });
    // Shell glyphs are Lucide outlines at one stroke weight (icons.tsx). New
    // File and New Folder wear a corner sparkle, so neither reads as Import.
    const newFileIcon = newFileButton.locator('svg.lucide-file-sparkle');
    await expect(newFileIcon).toBeVisible();
    await expect(newFileIcon).toHaveAttribute('stroke-width', '1.75');
    await expect(newFolderButton.locator('svg.lucide-folder-sparkle')).toBeVisible();
    await expect(toolbar.getByRole('button', { name: 'New document from clipboard' })).toHaveCount(
      0,
    );

    await expect(page.locator('.db-ws-settings-btn svg.lucide-settings-2')).toBeVisible();
  });

  test('shows support links in the footer', async ({ page }) => {
    const footer = page.locator('.db-shell-sidebar-footer');
    await expect(footer).toBeVisible();

    const docsLink = footer.getByRole('link', { name: 'Docs' });
    await expect(docsLink).toHaveAttribute('href', 'https://docblocks.com/docs/');

    // The same name as the app menu's backup action, drawn as a real button.
    const backup = footer.getByRole('button', { name: 'Back up all workspaces' });
    await expect(backup).toBeVisible();
    await expect(backup).toHaveText('Back up');
    expect(
      await backup.evaluate((element) => element.scrollWidth <= element.clientWidth),
      'the browser-document safety action should not be visually truncated',
    ).toBe(true);
    const backupBox = await backup.boundingBox();
    expect(backupBox?.height ?? 0, 'the backup action is a usable target').toBeGreaterThanOrEqual(
      22,
    );

    const termsLink = footer.getByRole('link', { name: 'Terms' });
    await expect(termsLink).toHaveAttribute('href', 'https://docblocks.com/terms/');

    const reportIssueLink = footer.getByRole('link', { name: 'Report issue' });
    const reportIssueHref = await reportIssueLink.getAttribute('href');
    if (!reportIssueHref) throw new Error('Report issue link did not have an href');
    const reportIssueUrl = new URL(reportIssueHref);
    const issueBody = reportIssueUrl.searchParams.get('body');
    expect(reportIssueUrl.origin).toBe('https://github.com');
    expect(reportIssueUrl.pathname).toBe('/bendyline/docblocks/issues/new');
    expect(issueBody).toMatch(/^- Date: \d{4}-\d{2}-\d{2}$/m);
    expect(issueBody).toMatch(/^- DocBlocks: \d+\.\d+\.\d+ web$/m);
    expect(issueBody).toContain('- User agent: Mozilla/5.0');

    const statusBar = page.locator('.squisq-status-bar');
    await expect(statusBar).toBeVisible();
    const [footerBox, statusBarBox] = await Promise.all([
      footer.boundingBox(),
      statusBar.boundingBox(),
    ]);
    if (!footerBox || !statusBarBox) throw new Error('Footer alignment elements not found');

    // The two chrome regions should share a continuous top border. Their text
    // uses different font sizes, so comparing line-box centers is not stable.
    expect(Math.abs(footerBox.y - statusBarBox.y)).toBeLessThanOrEqual(1);
  });
});

test.describe('File operations', () => {
  test.beforeEach(async ({ page }) => {
    await openInitializedSite(page);
  });

  test('can create a new file', async ({ page }) => {
    await createDocument(page, 'test-doc');

    // File should appear in tree
    const treeRow = page.locator('.db-tree-row', { hasText: 'test-doc' });
    await expect(treeRow).toBeVisible({ timeout: 5_000 });
  });

  test('New File starts from the gallery and names the document in its title field', async ({
    page,
  }) => {
    await page.getByRole('button', { name: 'New File', exact: true }).click();
    const gallery = newDocumentGallery(page);
    await expect(gallery.getByRole('button', { name: 'Blank', exact: true })).toBeFocused();
    await gallery.getByRole('button', { name: 'Report', exact: true }).click();

    // It opens at once under its starting name, selected so typing replaces it.
    const title = documentTitleField(page);
    await expect(title).toBeFocused({ timeout: 15_000 });
    await expect(title).toHaveValue('Report');
    await expect(page.locator('.db-tree-row', { hasText: 'Report' })).toBeVisible();
    await page.keyboard.type('Quarterly results');
    await page.keyboard.press('Enter');

    // The file and its title follow the name; the caret goes to the sample line.
    const editor = page.getByRole('textbox', { name: 'Edit /Quarterly results.md', exact: true });
    await expect(editor).toBeFocused({ timeout: 15_000 });
    await expect(page).toHaveTitle('Quarterly results - DocBlocks');
    await expect(editor.getByRole('heading', { level: 1 })).toHaveText('Quarterly results');
    await page.keyboard.type('Revenue grew every quarter.');
    await expect(editor.locator('p').first()).toHaveText('Revenue grew every quarter.');
    await expect(editor.getByRole('heading', { name: 'Key figures' })).toBeVisible();
  });

  test('a document that is only its title is named after its edited title', async ({ page }) => {
    await page.getByRole('button', { name: 'New File', exact: true }).click();
    await newDocumentGallery(page).getByRole('button', { name: 'Blank', exact: true }).click();
    const title = documentTitleField(page);
    await expect(title).toBeFocused({ timeout: 15_000 });
    // Keep the starting name; the caret goes beneath the title.
    await page.keyboard.press('Escape');
    const untitled = page.getByRole('textbox', { name: 'Edit /Untitled.md', exact: true });
    await expect(untitled).toBeFocused({ timeout: 15_000 });

    // Retitle it in the document, then carry straight on with the first line.
    // The first Backspace leaves the empty line for the end of the title; the
    // rest clear it. (Clicking or arrowing into the title lands unreliably
    // beside its block badges.)
    for (let index = 0; index <= 'Untitled'.length; index += 1) {
      await page.keyboard.press('Backspace');
    }
    await page.keyboard.type('Trip notes', { delay: 20 });
    await page.keyboard.press('Enter');
    await page.keyboard.type('Two days by the water.', { delay: 20 });

    // Renaming reopened it under the title's name, keeping every key.
    const editor = page.getByRole('textbox', { name: 'Edit /Trip notes.md', exact: true });
    await expect(editor.getByRole('heading', { level: 1 })).toHaveText('Trip notes', {
      timeout: 15_000,
    });
    await expect(editor.locator('p')).toHaveText(['Two days by the water.']);
    await expect(editor).toBeFocused();
    await expect(title).toHaveValue('Trip notes');
    await expect(page.locator('.db-tree-row', { hasText: 'Untitled' })).toHaveCount(0);

    // With a body, the name is its own: renaming leaves the title alone.
    await title.click();
    await title.fill('Holiday');
    await title.press('Enter');
    const renamed = page.getByRole('textbox', { name: 'Edit /Holiday.md', exact: true });
    await expect(renamed.getByRole('heading', { level: 1 })).toHaveText('Trip notes', {
      timeout: 15_000,
    });
  });

  test('renaming a document that is only its title retitles it', async ({ page }) => {
    await page.getByRole('button', { name: 'New File', exact: true }).click();
    await newDocumentGallery(page).getByRole('button', { name: 'Blank', exact: true }).click();
    const title = documentTitleField(page);
    await expect(title).toBeFocused({ timeout: 15_000 });
    await page.keyboard.press('Escape');
    await expect(page.getByRole('textbox', { name: 'Edit /Untitled.md', exact: true })).toBeFocused(
      { timeout: 15_000 },
    );

    // Named later, not as it was created: the title still follows.
    await title.click();
    await title.fill('Shopping list');
    await title.press('Enter');
    const editor = page.getByRole('textbox', { name: 'Edit /Shopping list.md', exact: true });
    await expect(editor.getByRole('heading', { level: 1 })).toHaveText('Shopping list', {
      timeout: 15_000,
    });
    await expect(page).toHaveTitle('Shopping list - DocBlocks');
  });

  test('can create a folder', async ({ page }) => {
    await page.getByRole('button', { name: 'New Folder' }).click();

    const input = page.locator('.db-new-item-input');
    await expect(input).toBeVisible();
    await input.fill('my-folder');
    await page.locator('.db-new-item-add').click();

    const treeRow = page.locator('.db-tree-row', { hasText: 'my-folder' });
    await expect(treeRow).toBeVisible({ timeout: 5_000 });
  });

  test('renders a dropped CSV as an outside-in block grid', async ({ page }) => {
    await page.locator('.db-file-explorer').evaluate((target) => {
      const transfer = new DataTransfer();
      transfer.items.add(
        new File(['Name,Value\nAlpha,100\nBeta,200\n'], 'pg_catalog.csv', {
          type: 'text/csv',
        }),
      );
      target.dispatchEvent(
        new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer }),
      );
    });

    const row = page.locator('.db-tree-row[data-path="pg_catalog.csv"]');
    await expect(row).toBeVisible({ timeout: 20_000 });
    await row.click();

    await expect(page.getByTestId('block-card-view')).toBeVisible({ timeout: 20_000 });
    const card = page.locator('.squisq-data-card');
    await expect(card).toBeVisible({ timeout: 20_000 });
    await expect(card.locator('.squisq-data-card-name')).toHaveText('pg_catalog.csv');
    // The card mounts before the lazy grid bundle and its data worker are
    // ready. Keep checking the actual loaded rows, with the same bounded
    // startup allowance as the card rather than the default five seconds.
    await expect(page.locator('.squisq-grid-status')).toContainText('2 rows', { timeout: 20_000 });
    await expect(page.locator('.squisq-grid-body [role="row"]').first()).toContainText('Alpha');
  });

  test('renders a dropped XLSX as an outside-in block grid', async ({ page }) => {
    const workbook = await markdownDocToXlsx(
      parseMarkdown(
        [
          '# Inventory',
          '',
          '| SKU | Stock |',
          '| --- | ---: |',
          '| A-1 | 12 |',
          '| B-2 | 7 |',
        ].join('\n'),
      ),
    );
    await page.locator('.db-file-explorer').evaluate(
      (target, bytes) => {
        const transfer = new DataTransfer();
        transfer.items.add(
          new File([new Uint8Array(bytes)], 'inventory_export.xlsx', {
            type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          }),
        );
        target.dispatchEvent(
          new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer }),
        );
      },
      Array.from(new Uint8Array(workbook)),
    );

    const workbookRow = page.locator('.db-tree-row[data-path="inventory_export.xlsx"]');
    await expect(workbookRow).toBeVisible({ timeout: 20_000 });
    await workbookRow.click();
    await expect(page.getByTestId('block-card-view')).toBeVisible({ timeout: 20_000 });
    const card = page.locator('.squisq-data-card');
    await expect(card.locator('.squisq-data-card-name')).toHaveText('inventory_export.xlsx', {
      timeout: 20_000,
    });
    await expect(page.locator('.squisq-grid-status')).toContainText('2 rows');
    await expect(page.locator('.squisq-grid-body [role="row"]').first()).toContainText('A-1');
  });

  test('can drag a file into a folder and back to the workspace root', async ({ page }) => {
    // Resolves once the named document has the caret. Until it has, the
    // file list is still settling: the form a New Folder click opens can
    // close under the test as the creation finishes.
    await createDocument(page, 'drag-me');

    await page.getByRole('button', { name: 'New Folder' }).click();
    await page.locator('.db-new-item-input').fill('drop-here');
    await page.locator('.db-new-item-add').click();

    const fileRow = page.locator('.db-tree-row', { hasText: 'drag-me' });
    const folderRow = page.locator('.db-tree-row', { hasText: 'drop-here' });
    await expect(folderRow).toBeVisible();
    await fileRow.click();
    await fileRow.dragTo(folderRow);

    const folderNode = folderRow.locator('..');
    await expect(
      folderNode.locator('.db-tree-children .db-tree-row', { hasText: 'drag-me' }),
    ).toBeVisible();
    await expect
      .poll(() => decodeURIComponent(new URL(page.url()).hash))
      .toContain('/drop-here/drag-me.md');

    await fileRow.dragTo(page.locator('.db-tree'), { targetPosition: { x: 8, y: 200 } });
    await expect(
      folderNode.locator('.db-tree-children .db-tree-row', { hasText: 'drag-me' }),
    ).toHaveCount(0);
    await expect(
      page.locator('.db-tree > .db-tree-node > .db-tree-row', { hasText: 'drag-me' }),
    ).toBeVisible();
    await expect.poll(() => decodeURIComponent(new URL(page.url()).hash)).toMatch(/\/drag-me\.md$/);
  });
});

test.describe('Folder context menu theming', () => {
  test('uses DocBlocks colors and font when portaled outside the dark shell', async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem('docblocks:themePreference', 'dark');
    });
    await openInitializedSite(page);
    await expect(page.locator('.db-shell[data-theme="dark"]')).toBeVisible({ timeout: 10_000 });

    await page.getByRole('button', { name: 'New Folder' }).click();
    await page.locator('.db-new-item-input').fill('menu-theme-folder');
    await page.locator('.db-new-item-add').click();

    const treeRow = page.locator('.db-tree-row', { hasText: 'menu-theme-folder' });
    await expect(treeRow).toBeVisible({ timeout: 5_000 });
    await treeRow.hover();
    await treeRow.locator('.db-tree-more').click();

    const menu = page.locator('.db-tree-context');
    await expect(menu).toBeVisible();

    const colors = await menu.evaluate((element) => {
      const resolveColor = (property: string): string => {
        const probe = document.createElement('span');
        probe.style.color = `var(${property})`;
        document.body.appendChild(probe);
        const color = getComputedStyle(probe).color;
        probe.remove();
        return color;
      };

      const normalItem = element.querySelector<HTMLElement>('.db-tree-context-item');
      const dangerItem = element.querySelector<HTMLElement>('.db-tree-context-item--danger');
      const shell = document.querySelector<HTMLElement>('.db-shell');
      return {
        background: getComputedStyle(element).backgroundColor,
        normalText: normalItem ? getComputedStyle(normalItem).color : '',
        dangerText: dangerItem ? getComputedStyle(dangerItem).color : '',
        itemFont: normalItem ? getComputedStyle(normalItem).fontFamily : '',
        expectedBackground: resolveColor('--db-bg-raised'),
        expectedNormalText: resolveColor('--db-text-secondary'),
        expectedDangerText: resolveColor('--db-danger'),
        // <body> sets no font, so a portaled menu that inherits one renders
        // in the browser's serif rather than the shell's chrome face.
        expectedFont: shell ? getComputedStyle(shell).fontFamily : '',
      };
    });

    expect(colors.background).toBe(colors.expectedBackground);
    expect(colors.normalText).toBe(colors.expectedNormalText);
    expect(colors.dangerText).toBe(colors.expectedDangerText);
    expect(colors.itemFont).toBe(colors.expectedFont);
  });
});

test.describe('Welcome gateway', () => {
  test('first run explains the product and the tour opens the welcome document in Write', async ({
    page,
  }) => {
    await openInitializedSite(page, { keepWelcome: true });

    // Fresh storage → the welcome screen covers the editor, which has already
    // opened the welcome document in Write underneath it.
    const gateway = page.locator('.db-welcome-gateway');
    await expect(gateway).toBeVisible({ timeout: 10_000 });
    await expect(gateway.getByRole('heading', { level: 1 })).toHaveText(
      'Turn notes into next steps.',
    );
    await expect(page.locator('.db-shell-editor-content')).toHaveAttribute('inert', '');

    await page.getByRole('button', { name: 'Tour the welcome document' }).click();
    await expect(gateway).not.toBeVisible();

    // The same document is now editable, and the tour put the caret in it.
    const editor = page.locator('[contenteditable="true"]').first();
    await expect(editor).toBeFocused({ timeout: 10_000 });
    await expect(viewButton(page)).toHaveAttribute('data-active-view', 'wysiwyg');
    await expect(viewButton(page)).toHaveAccessibleName('View: Write');
    await expect(editor).toContainText('Welcome to DocBlocks');
  });

  test('the tour names the menu paths for document Source and Slideshow', async ({ page }) => {
    await openInitializedSite(page, { keepWelcome: true });
    await page.getByRole('button', { name: 'Tour the welcome document' }).click();

    const editor = page.locator('.ProseMirror');
    await expect(editor).toContainText('Open Write in the top toolbar and choose Source');
    await expect(editor).toContainText('Open Write in the top toolbar and choose Slideshow');
    await selectWriteMode(page, 'Source');
    await expect(page.getByTestId('raw-editor')).toBeVisible();
    await selectWriteMode(page, 'Write');
    await selectUseMode(page, 'Slideshow');
    await expect(page.getByRole('button', { name: /Choose slide, current/ })).toBeVisible();
  });

  test('first run offers to create a document and stays up if that is cancelled', async ({
    page,
  }) => {
    await openInitializedSite(page, { keepWelcome: true });
    const gateway = page.locator('.db-welcome-gateway');
    await expect(gateway).toBeVisible({ timeout: 10_000 });

    await gateway.getByRole('button', { name: 'More templates' }).click();
    const dialog = page.getByRole('dialog', { name: 'New document' });
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(gateway).toBeVisible();

    await gateway.getByRole('button', { name: 'More templates' }).click();
    await createDocument(page, 'first-draft', { openGallery: true });
    await expect(gateway).not.toBeVisible();
    await expect(page.locator('.db-tree-row', { hasText: 'first-draft' })).toHaveAttribute(
      'aria-selected',
      'true',
    );

    // The caret waits on an empty line beneath the title: the first keys
    // typed are the body, not lost and not appended to the heading.
    const editor = page.locator('.ProseMirror');
    await expect(editor).toBeFocused();
    await page.keyboard.type('The first line.');
    await expect(editor.getByRole('heading', { level: 1 })).toHaveText('first-draft');
    await expect(editor.locator('p')).toHaveText('The first line.');
  });

  test('dismissal persists across reload', async ({ page }) => {
    await openInitializedSite(page, { keepWelcome: true });

    const gateway = page.locator('.db-welcome-gateway');
    await expect(gateway).toBeVisible({ timeout: 10_000 });
    await page.locator('.db-welcome-gateway-dismiss').click();
    await expect(gateway).not.toBeVisible();

    await page.reload();
    await expect(page.locator('.db-shell')).toBeVisible({ timeout: 10_000 });
    // Give the shell a moment to auto-select the welcome doc, then confirm
    // the gateway stayed dismissed.
    await page.waitForTimeout(1_500);
    await expect(gateway).not.toBeVisible();
  });
});

test.describe('Squisq overflow menu theming', () => {
  test.use({ viewport: { width: 1024, height: 768 } });

  test('uses DocBlocks dark-theme surfaces and text colors', async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem('docblocks:themePreference', 'dark');
    });
    await openInitializedSite(page);
    await expect(page.locator('.db-shell[data-theme="dark"]')).toBeVisible({ timeout: 10_000 });

    await expect(page.locator('[contenteditable="true"]').first()).toBeVisible({
      timeout: 10_000,
    });

    const trigger = page.locator('.squisq-toolbar-overflow-trigger');
    await expect(trigger).toBeVisible();
    await trigger.click();

    const menu = page.locator('.squisq-toolbar-overflow-menu');
    await expect(menu).toBeVisible();
    await expect(menu.locator('.squisq-toolbar-overflow-item').first()).toBeVisible();

    const colors = await menu.evaluate((element) => {
      const shell = document.querySelector<HTMLElement>('.db-shell');
      if (!shell) throw new Error('DocBlocks shell not found');

      const probe = document.createElement('div');
      probe.style.cssText = [
        'position:absolute',
        'visibility:hidden',
        'background:var(--db-bg-raised)',
        'border:1px solid var(--db-border)',
        'color:var(--db-text-secondary)',
      ].join(';');
      shell.appendChild(probe);

      const menuStyle = getComputedStyle(element);
      const probeStyle = getComputedStyle(probe);
      const firstItem = element.querySelector<HTMLElement>(
        '.squisq-toolbar-overflow-item:not(.squisq-toolbar-overflow-item--active):not(.squisq-toolbar-overflow-item--danger)',
      );
      const result = {
        menuBackground: menuStyle.backgroundColor,
        menuBorder: menuStyle.borderTopColor,
        itemColor: firstItem ? getComputedStyle(firstItem).color : '',
        expectedBackground: probeStyle.backgroundColor,
        expectedBorder: probeStyle.borderTopColor,
        expectedText: probeStyle.color,
      };
      probe.remove();
      return result;
    });

    expect(colors.menuBackground).toBe(colors.expectedBackground);
    expect(colors.menuBorder).toBe(colors.expectedBorder);
    expect(colors.itemColor).toBe(colors.expectedText);
  });

  test('uses the active DocBlocks palette for the portaled Convert/Insert menu', async ({
    page,
  }) => {
    await page.addInitScript(() => {
      localStorage.setItem('docblocks:themePreference', 'dark');
      localStorage.setItem('docblocks:accentColor', 'rust');
    });
    await openInitializedSite(page);
    await expect(page.locator('.db-shell[data-theme="dark"][data-accent="rust"]')).toBeVisible({
      timeout: 10_000,
    });

    await expect(page.locator('[contenteditable="true"]').first()).toBeVisible({
      timeout: 10_000,
    });

    await openInsertMenu(page);

    const insertMenu = page.locator('.squisq-insert-menu').first();
    await expect(insertMenu).toBeVisible();

    const colors = await insertMenu.evaluate((element) => {
      const probe = document.createElement('div');
      probe.style.cssText = [
        'position:absolute',
        'visibility:hidden',
        'background:var(--db-bg-raised)',
        'border:1px solid var(--db-border)',
        'color:var(--db-text-secondary)',
      ].join(';');
      const mutedProbe = document.createElement('span');
      mutedProbe.style.color = 'var(--db-text-muted)';
      const hoverProbe = document.createElement('span');
      hoverProbe.style.background = 'var(--db-bg-hover)';
      probe.append(mutedProbe, hoverProbe);
      document.body.appendChild(probe);

      const menuStyle = getComputedStyle(element);
      const firstItem = element.querySelector<HTMLElement>('.squisq-toolbar-overflow-item');
      const header = element.querySelector<HTMLElement>('.squisq-insert-menu-header');
      const probeStyle = getComputedStyle(probe);
      const result = {
        menuBackground: menuStyle.backgroundColor,
        menuBorder: menuStyle.borderTopColor,
        itemColor: firstItem ? getComputedStyle(firstItem).color : '',
        headerColor: header ? getComputedStyle(header).color : '',
        expectedBackground: probeStyle.backgroundColor,
        expectedBorder: probeStyle.borderTopColor,
        expectedText: probeStyle.color,
        expectedMuted: getComputedStyle(mutedProbe).color,
        expectedHover: getComputedStyle(hoverProbe).backgroundColor,
      };
      probe.remove();
      return result;
    });

    expect(colors.menuBackground).toBe(colors.expectedBackground);
    expect(colors.menuBorder).toBe(colors.expectedBorder);
    expect(colors.itemColor).toBe(colors.expectedText);
    expect(colors.headerColor).toBe(colors.expectedMuted);

    const firstItem = insertMenu.locator('.squisq-toolbar-overflow-item').first();
    await firstItem.hover();
    await expect(firstItem).toHaveCSS('background-color', colors.expectedHover);
  });
});

test.describe('Squisq View menu theming', () => {
  test('uses the active DocBlocks palette when portaled outside the shell', async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem('docblocks:themePreference', 'dark');
      localStorage.setItem('docblocks:accentColor', 'purple');
    });
    await openInitializedSite(page);
    await expect(page.locator('.db-shell[data-theme="dark"][data-accent="purple"]')).toBeVisible({
      timeout: 10_000,
    });

    await expect(page.locator('[contenteditable="true"]').first()).toBeVisible({
      timeout: 10_000,
    });

    // The View menu: its view rows, pane toggles and headings against the palette.
    const menu = await openViewMenu(page);
    const label = 'View menu';

    const colors = await menu.evaluate((element) => {
      const probe = document.createElement('div');
      probe.style.cssText = [
        'position:absolute',
        'visibility:hidden',
        'background:var(--db-bg-raised)',
        'border:1px solid var(--db-border)',
        'color:var(--db-text-secondary)',
      ].join(';');
      const hoverProbe = document.createElement('span');
      hoverProbe.style.background = 'var(--db-bg-hover)';
      const selectedProbe = document.createElement('span');
      selectedProbe.style.cssText = [
        'background:var(--db-accent-tint-strong)',
        'color:var(--db-accent-deep)',
      ].join(';');
      const accentProbe = document.createElement('span');
      accentProbe.style.color = 'var(--db-accent-hover)';
      const selectedIconProbe = document.createElement('span');
      selectedIconProbe.style.background = 'var(--db-accent-soft-25)';
      const mutedProbe = document.createElement('span');
      mutedProbe.style.color = 'var(--db-text-muted)';
      probe.append(hoverProbe, selectedProbe, accentProbe, selectedIconProbe, mutedProbe);
      document.body.appendChild(probe);

      const menuStyle = getComputedStyle(element);
      const normalItem = element.querySelector<HTMLElement>(
        '.squisq-view-mode-menu-item:not(.squisq-view-mode-menu-item--selected)',
      );
      const selectedItem = element.querySelector<HTMLElement>(
        '.squisq-view-mode-menu-item--selected',
      );
      const selectedIcon = selectedItem?.querySelector<HTMLElement>('.squisq-view-mode-menu-icon');
      const check = selectedItem?.querySelector<HTMLElement>('.squisq-view-mode-menu-check');
      const toggle = element.querySelector<HTMLElement>('.squisq-view-menu-row');
      const heading = element.querySelector<HTMLElement>('.squisq-view-menu-heading');
      const probeStyle = getComputedStyle(probe);
      const result = {
        menuBackground: menuStyle.backgroundColor,
        menuBorder: menuStyle.borderTopColor,
        normalText: normalItem ? getComputedStyle(normalItem).color : '',
        selectedBackground: selectedItem ? getComputedStyle(selectedItem).backgroundColor : '',
        selectedText: selectedItem ? getComputedStyle(selectedItem).color : '',
        selectedIconBackground: selectedIcon ? getComputedStyle(selectedIcon).backgroundColor : '',
        selectedIconText: selectedIcon ? getComputedStyle(selectedIcon).color : '',
        checkText: check ? getComputedStyle(check).color : '',
        toggleText: toggle ? getComputedStyle(toggle).color : '',
        headingText: heading ? getComputedStyle(heading).color : '',
        expectedBackground: probeStyle.backgroundColor,
        expectedBorder: probeStyle.borderTopColor,
        expectedNormalText: probeStyle.color,
        expectedHover: getComputedStyle(hoverProbe).backgroundColor,
        expectedSelectedBackground: getComputedStyle(selectedProbe).backgroundColor,
        expectedSelectedText: getComputedStyle(selectedProbe).color,
        expectedAccent: getComputedStyle(accentProbe).color,
        expectedSelectedIconBackground: getComputedStyle(selectedIconProbe).backgroundColor,
        expectedMuted: getComputedStyle(mutedProbe).color,
      };
      probe.remove();
      return result;
    });

    expect(colors.menuBackground, label).toBe(colors.expectedBackground);
    expect(colors.menuBorder, label).toBe(colors.expectedBorder);
    expect(colors.normalText, label).toBe(colors.expectedNormalText);
    expect(colors.selectedBackground, label).toBe(colors.expectedSelectedBackground);
    expect(colors.selectedText, label).toBe(colors.expectedSelectedText);
    expect(colors.selectedIconBackground, label).toBe(colors.expectedSelectedIconBackground);
    expect(colors.selectedIconText, label).toBe(colors.expectedAccent);
    expect(colors.checkText, label).toBe(colors.expectedAccent);
    expect(colors.toggleText, label).toBe(colors.expectedNormalText);
    expect(colors.headingText, label).toBe(colors.expectedMuted);

    // By exact name: Timeline's description mentions blocks too.
    const normalItem = menu.getByRole('menuitemradio', { name: 'Blocks', exact: true });
    await normalItem.hover();
    await expect(normalItem).toHaveCSS('background-color', colors.expectedHover);
    await closeViewMenu(page);
  });
});

test.describe('Simple diagram theming', () => {
  test.use({ viewport: { width: 1280, height: 1000 } });

  test('uses the active DocBlocks accent and scene surfaces', async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem('docblocks:themePreference', 'dark');
      localStorage.setItem('docblocks:accentColor', 'rust');
    });
    await openInitializedSite(page);

    // The seeded welcome document already contains an editable Scene and opens
    // in Write, so use it without racing Monaco's lazy Source-view mount.
    await expect(page.locator('[contenteditable="true"]').first()).toBeVisible({
      timeout: 10_000,
    });
    const scene = page.locator('.squisq-scene-shell').first();
    const card = scene.locator('[data-layer-id^="node-card-"]').first();
    await expect(card).toBeVisible({ timeout: 10_000 });
    await card.scrollIntoViewIfNeeded();
    const cardBox = await card.boundingBox();
    if (!cardBox) throw new Error('Diagram card bounds were not found');
    await page.mouse.click(cardBox.x + 8, cardBox.y + 8);
    await expect(scene.locator('.squisq-scene-selection-outline')).toBeVisible();
    const handle = scene.locator('.squisq-scene-selection-handle').first();
    await expect(handle).toBeVisible();
    const handleStroke = await handle.evaluate((element) => getComputedStyle(element).stroke);
    // Exact: the Arrange button's name ("…so connections flow…") also contains "connect".
    await scene.getByRole('button', { name: 'Connect', exact: true }).click();
    const fitButton = scene.getByRole('button', { name: 'Fit diagram' });
    await fitButton.click();
    await expect(fitButton).toHaveAttribute('aria-pressed', 'true');

    const colors = await scene.evaluate((element) => {
      const shell = document.querySelector<HTMLElement>('.db-shell');
      const root = element.querySelector<HTMLElement>('.squisq-scene-root');
      const toolbar = element.querySelector<HTMLElement>('.squisq-scene-block-tools');
      const connect = Array.from(element.querySelectorAll<HTMLButtonElement>('button')).find(
        (button) => button.textContent?.trim() === 'Connect',
      );
      const fit = element.querySelector<HTMLButtonElement>(
        '.squisq-scene-view-fit[data-active="true"]',
      );
      const selection = element.querySelector<SVGElement>('.squisq-scene-selection-outline');
      if (!shell || !root || !toolbar || !connect || !fit || !selection) {
        const missing = [
          !shell && 'shell',
          !root && 'root',
          !toolbar && 'toolbar',
          !connect && 'connect',
          !fit && 'fit',
          !selection && 'selection',
        ].filter(Boolean);
        throw new Error(`Diagram theme probes were not found: ${missing.join(', ')}`);
      }

      const accentProbe = document.createElement('div');
      accentProbe.style.cssText = [
        'position:absolute',
        'visibility:hidden',
        'background:var(--db-accent)',
        'border:1px solid var(--db-accent-hover)',
        'color:var(--db-text-on-accent)',
      ].join(';');
      const surfaceProbe = document.createElement('div');
      surfaceProbe.style.cssText = [
        'position:absolute',
        'visibility:hidden',
        'background:var(--db-editor-canvas)',
        'border:1px solid var(--db-border-strong)',
      ].join(';');
      const raisedProbe = document.createElement('div');
      raisedProbe.style.cssText =
        'position:absolute;visibility:hidden;background:var(--db-bg-subtle)';
      shell.append(accentProbe, surfaceProbe, raisedProbe);

      const accentStyle = getComputedStyle(accentProbe);
      const surfaceStyle = getComputedStyle(surfaceProbe);
      const result = {
        connectBackground: getComputedStyle(connect).backgroundColor,
        connectBorder: getComputedStyle(connect).borderTopColor,
        connectColor: getComputedStyle(connect).color,
        fitBackground: getComputedStyle(fit).backgroundColor,
        selectionStroke: getComputedStyle(selection).stroke,
        canvasBackground: getComputedStyle(root).backgroundColor,
        canvasBorder: getComputedStyle(root).borderTopColor,
        toolbarBackground: getComputedStyle(toolbar).backgroundColor,
        expectedAccent: accentStyle.backgroundColor,
        expectedAccentHover: accentStyle.borderTopColor,
        expectedAccentText: accentStyle.color,
        expectedCanvas: surfaceStyle.backgroundColor,
        expectedBorder: surfaceStyle.borderTopColor,
        expectedRaised: getComputedStyle(raisedProbe).backgroundColor,
      };
      accentProbe.remove();
      surfaceProbe.remove();
      raisedProbe.remove();
      return result;
    });

    expect(colors.connectBackground).toBe(colors.expectedAccent);
    expect(colors.connectBorder).toBe(colors.expectedAccentHover);
    expect(colors.connectColor).toBe(colors.expectedAccentText);
    expect(colors.fitBackground).toBe(colors.expectedAccent);
    expect(colors.selectionStroke).toBe(colors.expectedAccent);
    expect(handleStroke).toBe(colors.expectedAccent);
    expect(colors.canvasBackground).toBe(colors.expectedCanvas);
    expect(colors.canvasBorder).toBe(colors.expectedBorder);
    expect(colors.toolbarBackground).toBe(colors.expectedRaised);
  });
});

test.describe('Video export dialog theming', () => {
  test('offers MP4 video export but not the removed ffmpeg-backed GIF export', async ({ page }) => {
    await openInitializedSite(page);
    // Hosted video players cannot opt into the app's embedder policy, and no
    // shipped feature needs SharedArrayBuffer, so the editor stays unisolated.
    expect(await page.evaluate(() => globalThis.crossOriginIsolated)).toBe(false);

    await page.getByRole('button', { name: 'Export and share' }).click();

    // Animated GIF was the only feature the GPL-2.0 ffmpeg.wasm core provided.
    // No surface supplies an `ffmpegWasm` config, so the entry must not render.
    await expect(page.getByRole('menuitem', { name: 'Export animated gif...' })).toHaveCount(0);

    // MP4 export is unaffected: it runs on WebCodecs plus MIT mp4-muxer.
    await expect(page.getByRole('menuitem', { name: 'Export video...' })).toBeVisible();
  });

  test('uses the active DocBlocks accent palette', async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem('docblocks:themePreference', 'dark');
      localStorage.setItem('docblocks:accentColor', 'green');
    });
    await openInitializedSite(page);
    await expect(page.locator('.db-shell[data-theme="dark"][data-accent="green"]')).toBeVisible({
      timeout: 10_000,
    });
    await expect(page.locator('[contenteditable="true"]').first()).toBeVisible({
      timeout: 10_000,
    });

    await page.getByRole('button', { name: 'Export and share' }).click();
    await page.getByRole('menuitem', { name: 'Export video...' }).click();

    const overlay = page.locator('[data-color-scheme="dark"]', { hasText: 'Export Video' });
    await expect(overlay).toBeVisible({ timeout: 30_000 });
    const colors = await overlay.evaluate((element) => {
      const shell = document.querySelector<HTMLElement>('.db-shell');
      const panel = element.querySelector<HTMLElement>('[data-squisq-video-export-modal]');
      const select = element.querySelector('select');
      const primary = Array.from(element.querySelectorAll('button')).find(
        (button) => button.textContent?.trim() === 'Export Video',
      );
      if (!shell || !panel || !(select instanceof HTMLSelectElement) || !primary) {
        throw new Error('Video export theme probes were not found');
      }

      const probe = document.createElement('div');
      probe.style.cssText = [
        'position:fixed',
        'visibility:hidden',
        'background:var(--db-bg-raised)',
        'color:var(--db-text)',
        'border:1px solid var(--db-border-strong)',
      ].join(';');
      const controlProbe = document.createElement('div');
      controlProbe.style.cssText = 'background:var(--db-bg-subtle)';
      const accentProbe = document.createElement('div');
      accentProbe.style.cssText = [
        'background:var(--db-accent)',
        'color:var(--db-text-on-accent)',
      ].join(';');
      shell.append(probe, controlProbe, accentProbe);

      const panelStyle = getComputedStyle(panel);
      const selectStyle = getComputedStyle(select);
      const primaryStyle = getComputedStyle(primary);
      const probeStyle = getComputedStyle(probe);
      const controlProbeStyle = getComputedStyle(controlProbe);
      const accentProbeStyle = getComputedStyle(accentProbe);
      const result = {
        panelBackground: panelStyle.backgroundColor,
        panelBorder: panelStyle.borderTopColor,
        panelColor: panelStyle.color,
        panelColorScheme: panelStyle.colorScheme,
        selectBackground: selectStyle.backgroundColor,
        primaryBackground: primaryStyle.backgroundColor,
        primaryColor: primaryStyle.color,
        expectedBackground: probeStyle.backgroundColor,
        expectedBorder: probeStyle.borderTopColor,
        expectedText: probeStyle.color,
        expectedControl: controlProbeStyle.backgroundColor,
        expectedAccent: accentProbeStyle.backgroundColor,
        expectedAccentText: accentProbeStyle.color,
      };
      probe.remove();
      controlProbe.remove();
      accentProbe.remove();
      return result;
    });

    expect(colors.panelColorScheme).toContain('dark');
    expect(colors.panelBackground).toBe(colors.expectedBackground);
    expect(colors.panelBorder).toBe(colors.expectedBorder);
    expect(colors.panelColor).toBe(colors.expectedText);
    expect(colors.selectBackground).toBe(colors.expectedControl);
    expect(colors.primaryBackground).toBe(colors.expectedAccent);
    expect(colors.primaryColor).toBe(colors.expectedAccentText);
  });
});

test.describe('Squisq block type picker theming', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('uses the active DocBlocks accent in the portaled picker', async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem('docblocks:themePreference', 'dark');
      localStorage.setItem('docblocks:accentColor', 'green');
    });
    await openInitializedSite(page);
    await expect(page.locator('.db-shell[data-theme="dark"][data-accent="green"]')).toBeVisible({
      timeout: 10_000,
    });

    await expect(page.locator('[contenteditable="true"]').first()).toBeVisible({
      timeout: 10_000,
    });

    const dialog = await openBlockTypePicker(page);

    const colors = await dialog.evaluate((element) => {
      const shell = document.querySelector<HTMLElement>('.db-shell');
      const selected = element.querySelector<HTMLElement>(
        '.squisq-template-gallery-card--selected',
      );
      const newBlockType = element.querySelector<HTMLElement>('.squisq-template-gallery-new-plus');
      if (!shell || !selected || !newBlockType) {
        throw new Error('Block type picker accent probes were not found');
      }

      const probe = document.createElement('div');
      probe.style.cssText =
        'position:absolute;visibility:hidden;border:1px solid var(--db-accent-hover)';
      shell.appendChild(probe);

      const result = {
        expectedAccent: getComputedStyle(probe).borderTopColor,
        selectedBorder: getComputedStyle(selected).borderTopColor,
        newBlockTypeColor: getComputedStyle(newBlockType).color,
      };
      probe.remove();
      return result;
    });

    expect(colors.selectedBorder).toBe(colors.expectedAccent);
    expect(colors.newBlockTypeColor).toBe(colors.expectedAccent);
  });
});

test.describe('Squisq custom layout theming', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('uses the active DocBlocks accent in the portaled layout manager', async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem('docblocks:themePreference', 'dark');
      localStorage.setItem('docblocks:accentColor', 'green');
    });
    await openInitializedSite(page);
    await expect(page.locator('.db-shell[data-theme="dark"][data-accent="green"]')).toBeVisible({
      timeout: 10_000,
    });

    await expect(page.locator('[contenteditable="true"]').first()).toBeVisible({
      timeout: 10_000,
    });
    await page.getByRole('button', { name: 'Custom layouts' }).click();

    const dialog = page.getByRole('dialog', { name: 'Custom layouts' });
    await expect(dialog).toBeVisible();

    const colors = await dialog.evaluate((element) => {
      const shell = document.querySelector<HTMLElement>('.db-shell');
      const newLayout = element.querySelector<HTMLElement>('.squisq-layout-manager-new--active');
      const primary = element.querySelector<HTMLElement>('.squisq-template-designer-btn--primary');
      const paletteTitle = element.querySelector<HTMLElement>(
        '.squisq-template-designer-palette-title',
      );
      if (!shell || !newLayout || !primary || !paletteTitle) {
        throw new Error('Custom layout accent probes were not found');
      }

      const probe = document.createElement('div');
      probe.style.cssText = [
        'position:absolute',
        'visibility:hidden',
        'background:var(--db-accent)',
        'border:1px solid var(--db-accent-tint-strong)',
        'color:var(--db-text-on-accent)',
        'outline:1px solid var(--db-accent-hover)',
      ].join(';');
      shell.appendChild(probe);

      const result = {
        expectedAccent: getComputedStyle(probe).backgroundColor,
        expectedAccentSoft: getComputedStyle(probe).borderTopColor,
        expectedAccentText: getComputedStyle(probe).color,
        expectedAccentHover: getComputedStyle(probe).outlineColor,
        newLayoutBackground: getComputedStyle(newLayout).backgroundColor,
        primaryBackground: getComputedStyle(primary).backgroundColor,
        primaryColor: getComputedStyle(primary).color,
        paletteTitleColor: getComputedStyle(paletteTitle).color,
      };
      probe.remove();
      return result;
    });

    expect(colors.newLayoutBackground).toBe(colors.expectedAccentSoft);
    expect(colors.primaryBackground).toBe(colors.expectedAccent);
    expect(colors.primaryColor).toBe(colors.expectedAccentText);
    expect(colors.paletteTitleColor).toBe(colors.expectedAccentHover);
  });
});

test.describe('Workspace picker', () => {
  test.beforeEach(async ({ page }) => {
    await openInitializedSite(page);
  });

  test('shows current workspace', async ({ page }) => {
    const picker = page.locator('.db-workspace-picker-btn');
    await expect(picker).toBeVisible();
    await expect(picker).toContainText(/(My Documents|notes|No workspace)/);
  });

  test('opens workspace dropdown', async ({ page }) => {
    await page.locator('.db-workspace-picker-btn').click();
    const dropdown = page.locator('.db-workspace-dropdown');
    await expect(dropdown).toBeVisible();
  });

  test('dropdown has new workspace option', async ({ page }) => {
    await page.locator('.db-workspace-picker-btn').click();
    const dropdown = page.locator('.db-workspace-dropdown');
    const newWorkspace = dropdown.getByRole('button', { name: 'New Workspace' });
    await expect(newWorkspace).toBeVisible();
    await expect(newWorkspace.locator('svg.lucide-folder-sparkle')).toBeVisible();
  });

  test('dropdown closes on outside click', async ({ page }) => {
    await page.locator('.db-workspace-picker-btn').click();
    await expect(page.locator('.db-workspace-dropdown')).toBeVisible();

    // The toolbar's left padding: outside the dropdown and clear of any button.
    await page
      .locator('.db-file-explorer > .db-explorer-toolbar')
      .click({ position: { x: 2, y: 2 } });
    await expect(page.locator('.db-workspace-dropdown')).not.toBeVisible();
  });

  test('keeps the New Workspace form inside the sidebar without scrolling it', async ({ page }) => {
    // Regression: the 300px form ran past the sidebar's edge, and focusing its
    // field scrolled the clipped sidebar ~67px sideways, cutting off the logo,
    // the file names and the footer.
    await page.locator('.db-workspace-picker-btn').click();
    await page
      .locator('.db-workspace-dropdown')
      .getByRole('button', { name: 'New Workspace' })
      .click();
    const field = page.getByLabel('Workspace name');
    await expect(field).toBeFocused();

    const layout = await page.evaluate(() => {
      const sidebar = document.querySelector<HTMLElement>('.db-shell-sidebar')!;
      const bounds = sidebar.getBoundingClientRect();
      const dropdown = document.querySelector('.db-workspace-dropdown')!.getBoundingClientRect();
      return {
        scrollLeft: sidebar.scrollLeft,
        dropdownInside: dropdown.left >= bounds.left && dropdown.right <= bounds.right,
      };
    });
    expect(layout.scrollLeft).toBe(0);
    expect(layout.dropdownInside).toBe(true);
    await expect(page.getByRole('button', { name: 'Create', exact: true })).toBeInViewport();
  });

  test('removes a workspace that is not active from its row menu', async ({ page }) => {
    const picker = page.locator('.db-workspace-picker-btn');
    const dropdown = page.locator('.db-workspace-dropdown');
    const label = page.locator('.db-workspace-picker-label');
    const activeName = (await label.textContent()) ?? '';

    // Create a second workspace, then switch back so it is not the active one.
    await picker.click();
    await dropdown.getByRole('button', { name: 'New Workspace' }).click();
    await page.getByLabel('Workspace name').fill('Scratch space');
    await page.getByRole('button', { name: 'Create', exact: true }).click();
    await expect(label).toHaveText('Scratch space');
    await picker.click();
    await dropdown.getByRole('button', { name: activeName, exact: true }).click();
    await expect(label).toHaveText(activeName);

    // A right-click opens the row's menu. Cancelling the confirmation keeps it.
    await picker.click();
    const row = dropdown.locator('.db-workspace-dropdown-row', { hasText: 'Scratch space' });
    await row.locator('.db-workspace-dropdown-item').click({ button: 'right' });
    await page.getByRole('menu', { name: 'Actions for Scratch space' }).waitFor();
    await page.getByRole('menuitem', { name: 'Remove workspace…' }).click();
    const confirm = page.getByRole('dialog', { name: 'Remove workspace' });
    await expect(confirm).toContainText('Remove “Scratch space”?');
    await confirm.getByRole('button', { name: 'Cancel' }).click();
    await picker.click();
    await expect(row).toBeVisible();

    // The ⋯ button opens the same menu; confirming removes only that workspace.
    await row.getByRole('button', { name: 'More actions for Scratch space' }).click();
    await page.getByRole('menuitem', { name: 'Remove workspace…' }).click();
    await confirm.getByRole('button', { name: 'Remove', exact: true }).click();
    await expect(confirm).not.toBeVisible();
    await expect(label).toHaveText(activeName);
    await picker.click();
    await expect(dropdown).toBeVisible();
    await expect(row).toHaveCount(0);
    await expect(dropdown.getByRole('button', { name: activeName, exact: true })).toBeVisible();
  });
});
