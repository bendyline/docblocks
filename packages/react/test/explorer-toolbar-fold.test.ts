import { expect } from 'chai';
import { createElement, Fragment } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryFileSystemProvider } from '@bendyline/docblocks/filesystem';
import { FileExplorer } from '../src/FileExplorer/FileExplorer.js';
import {
  actionsRowWidth,
  foldedActionCount,
  type ToolbarFoldMetrics,
} from '../src/FileExplorer/toolbar-fold.js';
import { act } from './helpers/renderHook.js';

describe('files toolbar fold', () => {
  // A phone drawer's toolbar: two 40px sort buttons in a group, a divider,
  // three actions, a 2px gap.
  const metrics = (available: number): ToolbarFoldMetrics => ({
    available,
    button: 40,
    gap: 2,
    fixedWidth: 82 + 5,
    fixedCount: 2,
    count: 3,
  });

  it('measures the row with and without the More button', () => {
    // 87 fixed, three buttons, four gaps.
    expect(actionsRowWidth(metrics(0), 0)).to.equal(87 + 120 + 8);
    // One action and More.
    expect(actionsRowWidth(metrics(0), 2)).to.equal(87 + 80 + 6);
    // More alone.
    expect(actionsRowWidth(metrics(0), 3)).to.equal(87 + 40 + 4);
  });

  it('folds nothing while the row fits', () => {
    expect(foldedActionCount(metrics(215))).to.equal(0);
    expect(foldedActionCount(metrics(400))).to.equal(0);
  });

  it('never folds a single action, which would save no room', () => {
    // Just short of the full row: folding one would leave it as wide.
    expect(foldedActionCount(metrics(214))).to.equal(2);
  });

  it('folds as few as fit, and all of them when nothing else does', () => {
    expect(foldedActionCount(metrics(173))).to.equal(2);
    expect(foldedActionCount(metrics(172))).to.equal(3);
    expect(foldedActionCount(metrics(50))).to.equal(3);
  });

  it('leaves a lone action alone, since folding it gains nothing', () => {
    expect(foldedActionCount({ ...metrics(10), count: 1 })).to.equal(0);
  });
});

/** Widths the stubbed layout reports, by class. */
const WIDTHS: Record<string, number> = {
  'db-explorer-btn': 40,
  'db-explorer-sort-actions': 82,
  'db-explorer-action-divider': 1,
  'stub-picker': 48,
  'stub-settings': 40,
};

describe('FileExplorer toolbar overflow', () => {
  let toolbarWidth = 400;
  let resize: (() => void) | null = null;
  const originalRect = Element.prototype.getBoundingClientRect;
  const originalObserver = globalThis.ResizeObserver;

  before(() => {
    Element.prototype.getBoundingClientRect = function stubbedRect(this: Element) {
      let width = 0;
      if (this.classList.contains('db-explorer-toolbar')) width = toolbarWidth;
      for (const [name, size] of Object.entries(WIDTHS)) {
        if (this.classList.contains(name)) width = size;
      }
      return new DOMRect(0, 0, width, width > 0 ? 40 : 0);
    };
    globalThis.ResizeObserver = class {
      constructor(callback: ResizeObserverCallback) {
        resize = () => callback([], this as unknown as ResizeObserver);
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
  });

  after(() => {
    Element.prototype.getBoundingClientRect = originalRect;
    globalThis.ResizeObserver = originalObserver;
  });

  async function renderExplorer() {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    await act(async () => {
      root.render(
        createElement(FileExplorer, {
          provider: new MemoryFileSystemProvider('work', 'Work'),
          workspaceName: 'Work',
          onImportFiles: () => {},
          toolbarStart: createElement(
            Fragment,
            null,
            createElement('button', { type: 'button', className: 'stub-picker' }, 'Pick'),
            createElement('button', { type: 'button', className: 'stub-settings' }, 'Settings'),
          ),
        }),
      );
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    const labels = () =>
      [...container.querySelectorAll('.db-explorer-actions > .db-explorer-btn')].map((button) =>
        button.getAttribute('aria-label'),
      );
    return {
      container,
      labels,
      async unmount() {
        await act(async () => root.unmount());
        container.remove();
      },
    };
  }

  it('keeps every action in the row when it fits', async () => {
    toolbarWidth = 400;
    const view = await renderExplorer();
    try {
      expect(view.labels()).to.deep.equal(['New Folder', 'New File', 'Import files']);
      expect(view.container.querySelector('[aria-label="More file actions"]')).to.equal(null);
    } finally {
      await view.unmount();
    }
  });

  it('folds Import and New Folder into a More menu, keeping New File in the row', async () => {
    // 88 for the picker and settings leaves 172: the sort group, the divider,
    // New File and More need 163; with New Folder too, 203.
    toolbarWidth = 260;
    const view = await renderExplorer();
    try {
      expect(view.labels()).to.deep.equal(['New File']);
      const more = view.container.querySelector<HTMLButtonElement>(
        '.db-explorer-more > [aria-label="More file actions"]',
      )!;
      expect(more.getAttribute('aria-haspopup')).to.equal('menu');
      expect(more.getAttribute('aria-expanded')).to.equal('false');

      await act(async () => more.click());
      expect(more.getAttribute('aria-expanded')).to.equal('true');
      const menu = view.container.querySelector('[role="menu"]')!;
      const items = [...menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')];
      // In row order, not fold order.
      expect(items.map((item) => item.textContent)).to.deep.equal(['New Folder', 'Import files…']);

      await act(async () => items[0]!.click());
      expect(view.container.querySelector('[role="menu"]')).to.equal(null);
      expect(view.container.querySelector('.db-new-item-row--directory')).to.not.equal(null);
    } finally {
      await view.unmount();
    }
  });

  it('unfolds when the sidebar widens, closing an open menu', async () => {
    toolbarWidth = 200;
    const view = await renderExplorer();
    try {
      // Nothing fits beside the sort group but More.
      expect(view.labels()).to.deep.equal([]);
      await act(async () =>
        view.container
          .querySelector<HTMLButtonElement>('[aria-label="More file actions"]')!
          .click(),
      );
      expect(view.container.querySelectorAll('[role="menuitem"]')).to.have.length(3);

      toolbarWidth = 400;
      await act(async () => resize?.());
      expect(view.labels()).to.deep.equal(['New Folder', 'New File', 'Import files']);
      expect(view.container.querySelector('.db-explorer-more')).to.equal(null);
      expect(view.container.querySelector('[role="menu"]')).to.equal(null);
    } finally {
      await view.unmount();
    }
  });
});
