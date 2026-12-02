import { expect } from 'chai';
import React, { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryFileSystemProviderV2, parseWorkspacePath } from '@bendyline/docblocks/filesystem';
import { createWorkspaceIndex, type WorkspaceIndex } from '@bendyline/docblocks/workspace-index';
import {
  WorkspaceSearchPanel,
  type WorkspaceSearchOpenRequest,
  type WorkspaceSearchScope,
} from '../src/WorkspaceSearch/WorkspaceSearchPanel.js';
import type { OtherWorkspaceIndex } from '../src/WorkspaceIndex/other-workspace-indexes.js';
import { IDLE_WORKSPACE_INDEX_STATUS } from '../src/WorkspaceIndex/useWorkspaceIndex.js';

// The root Mocha/tsx loader does not inherit the package's react-jsx setting.
(globalThis as typeof globalThis & { React: typeof React }).React = React;

function typeInto(element: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(
    Object.getPrototypeOf(element) as object,
    'value',
  )?.set;
  setter?.call(element, value);
  element.dispatchEvent(new Event('input', { bubbles: true }));
}

async function settle(ms = 300): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
}

async function analyzedIndex(
  files: Record<string, string>,
  workspaceId = 'ws',
): Promise<WorkspaceIndex> {
  const provider = new MemoryFileSystemProviderV2('search-panel', 'Search panel');
  for (const [path, text] of Object.entries(files)) {
    await provider.writeFile(parseWorkspacePath(path), new TextEncoder().encode(text), {
      createParents: true,
    });
  }
  const index = createWorkspaceIndex({ workspaceId, source: provider });
  index.start();
  for (let attempt = 0; attempt < 200 && index.getStatus().phase !== 'ready'; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  return index;
}

describe('WorkspaceSearchPanel', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
  });

  async function render(
    index: WorkspaceIndex,
    opened: WorkspaceSearchOpenRequest[],
    hidden = false,
    semantic: { total: number; embedded: number } | null = null,
    scope: WorkspaceSearchScope | null = null,
  ) {
    await act(async () => {
      root.render(
        createElement(WorkspaceSearchPanel, {
          index,
          status: index.getStatus(),
          hidden,
          focusRequest: 1,
          onOpen: (request: WorkspaceSearchOpenRequest) => opened.push(request),
          onShowFiles: () => undefined,
          semantic,
          scope,
        }),
      );
    });
  }

  it('groups highlighted line matches by document and opens the chosen line', async () => {
    const index = await analyzedIndex({
      'alpha.md': '# Alpha\n\nThe Needle is here.\n\nAnother needle.\n',
      'beta.md': '# Beta\n\nNo match.\n',
    });
    const opened: WorkspaceSearchOpenRequest[] = [];
    await render(index, opened);

    const input = container.querySelector<HTMLInputElement>('input[type="search"]')!;
    expect(document.activeElement).to.equal(input);
    await act(async () => typeInto(input, 'needle'));
    await settle();

    const documents = container.querySelectorAll('.db-search-document');
    expect(documents).to.have.length(1);
    expect(documents[0]!.getAttribute('aria-expanded')).to.equal('true');
    const lines = [...container.querySelectorAll<HTMLElement>('.db-search-line')];
    expect(lines.map((line) => line.querySelector('mark')?.textContent)).to.deep.equal([
      'Needle',
      'needle',
    ]);
    expect(container.querySelector('[role="status"]')?.textContent).to.contain(
      '2 results in 1 document',
    );

    await act(async () => lines[1]!.click());
    expect(opened).to.have.length(1);
    expect(opened[0]!.path).to.equal('alpha.md');
    expect(opened[0]!.match?.line).to.equal(5);
    expect(opened[0]!.query).to.equal('needle');
    index.dispose();
  });

  it('narrows with Match case and keeps results while hidden', async () => {
    const index = await analyzedIndex({ 'alpha.md': 'Needle needle NEEDLE\n' });
    const opened: WorkspaceSearchOpenRequest[] = [];
    await render(index, opened);
    const input = container.querySelector<HTMLInputElement>('input[type="search"]')!;
    await act(async () => typeInto(input, 'needle'));
    await settle();
    expect(container.querySelector('.db-search-count')?.textContent).to.equal('3');

    const matchCase = container.querySelector<HTMLButtonElement>('[aria-label="Match case"]')!;
    await act(async () => matchCase.click());
    await settle();
    expect(matchCase.getAttribute('aria-pressed')).to.equal('true');
    expect(container.querySelector('.db-search-count')?.textContent).to.equal('1');

    await render(index, opened, true);
    const panel = container.querySelector<HTMLElement>('.db-search-panel')!;
    expect(panel.hidden).to.equal(true);
    expect(container.querySelector<HTMLInputElement>('input[type="search"]')!.value).to.equal(
      'needle',
    );
    index.dispose();
  });

  it('collapses and expands a document from the keyboard', async () => {
    const index = await analyzedIndex({ 'alpha.md': 'one needle\n\ntwo needle\n' });
    await render(index, []);
    const input = container.querySelector<HTMLInputElement>('input[type="search"]')!;
    await act(async () => typeInto(input, 'needle'));
    await settle();

    const tree = container.querySelector<HTMLElement>('[role="tree"]')!;
    const documentRow = container.querySelector<HTMLElement>('.db-search-document')!;
    expect(documentRow.tabIndex).to.equal(0);
    await act(async () => {
      tree.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    });
    expect(container.querySelectorAll('.db-search-line')).to.have.length(0);
    expect(documentRow.getAttribute('aria-expanded')).to.equal('false');
    await act(async () => {
      tree.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    });
    expect(container.querySelectorAll('.db-search-line')).to.have.length(2);
    index.dispose();
  });

  it('does not offer old matches while a changed query is debouncing', async () => {
    const index = await analyzedIndex({ 'alpha.md': 'needle\n' });
    try {
      await render(index, []);
      const input = container.querySelector<HTMLInputElement>('input[type="search"]')!;
      await act(async () => typeInto(input, 'needle'));
      await settle();
      expect(container.querySelectorAll('.db-search-document')).to.have.length(1);

      await act(async () => typeInto(input, 'something else'));
      expect(container.querySelectorAll('.db-search-document')).to.have.length(0);
      expect(container.querySelector('[role="status"]')?.textContent).to.equal('Searching…');
      await settle();
      expect(container.querySelector('[role="status"]')?.textContent).to.equal('No results.');
    } finally {
      index.dispose();
    }
  });

  it('clears matches from the previous workspace before searching the new one', async () => {
    const first = await analyzedIndex({ 'alpha.md': 'needle\n' });
    const second = await analyzedIndex({ 'beta.md': 'needle\n' });
    try {
      await render(first, []);
      const input = container.querySelector<HTMLInputElement>('input[type="search"]')!;
      await act(async () => typeInto(input, 'needle'));
      await settle();
      expect(container.querySelectorAll('.db-search-document')).to.have.length(1);

      await render(second, []);
      expect(container.querySelectorAll('.db-search-document')).to.have.length(0);
      await settle();
      expect(container.querySelector('.db-search-document')?.textContent).to.include('beta');
    } finally {
      first.dispose();
      second.dispose();
    }
  });

  describe('best matches', () => {
    /** An index whose engine ranks passages: the literal index plus a canned `find`. */
    function rankingIndex(index: WorkspaceIndex, calls: string[]): WorkspaceIndex {
      return Object.assign(Object.create(index) as WorkspaceIndex, {
        getStatus: () => ({ ...index.getStatus(), ranked: true, persistence: 'persistent' }),
        find: async (query: string) => {
          calls.push(query);
          return [
            {
              path: 'garden.md',
              title: 'Garden notes',
              headingPath: ['Garden notes', 'Pests'],
              lineStart: 5,
              lineEnd: 7,
              snippet: 'Aphids gather under the leaves',
              ranges: [[0, 6]] as const,
              score: 3,
            },
            {
              path: 'kitchen.md',
              title: 'Kitchen',
              headingPath: [],
              lineStart: 3,
              lineEnd: 3,
              snippet: 'no aphids in the pantry',
              ranges: [[3, 9]] as const,
              score: 1,
            },
          ];
        },
      });
    }

    it('is not offered when the index cannot rank', async () => {
      const index = await analyzedIndex({ 'garden.md': '# Garden\n' });
      try {
        await render(index, []);
        expect(container.querySelector('button[aria-label="Best matches"]')).to.equal(null);
        expect(container.querySelector('section')?.getAttribute('data-index-persistence')).to.equal(
          'memory',
        );
      } finally {
        index.dispose();
      }
    });

    it('lists ranked passages best first and opens one with Find on its matched word', async () => {
      const literal = await analyzedIndex({
        'garden.md': '# Garden notes\n\n## Pests\n\nAphids gather under the leaves.\n',
        'kitchen.md': '# Kitchen\n\nno aphids in the pantry\n',
      });
      const calls: string[] = [];
      const index = rankingIndex(literal, calls);
      const opened: WorkspaceSearchOpenRequest[] = [];
      try {
        await render(index, opened);
        const section = container.querySelector('section')!;
        expect(section.getAttribute('data-index-persistence')).to.equal('persistent');
        const best = container.querySelector<HTMLButtonElement>(
          'button[aria-label="Best matches"]',
        )!;
        await act(async () => best.click());
        expect(best.getAttribute('aria-pressed')).to.equal('true');
        expect(section.getAttribute('data-search-mode')).to.equal('ranked');
        expect(
          container.querySelector<HTMLButtonElement>('button[aria-label="Match case"]')?.disabled,
        ).to.equal(true);

        const input = container.querySelector<HTMLInputElement>('input[type="search"]')!;
        await act(async () => typeInto(input, 'Aphid trouble'));
        await settle();
        expect(calls).to.deep.equal(['Aphid trouble']);
        expect(
          [...container.querySelectorAll('.db-search-document-title')].map(
            (node) => node.textContent,
          ),
        ).to.deep.equal(['Garden notes', 'Kitchen']);
        expect(container.querySelector('[role="status"]')?.textContent).to.equal(
          '2 passages in 2 documents, best first.',
        );
        // While meaning is still filling in, the status says how far it got.
        await render(index, opened, false, { total: 400, embedded: 100 });
        expect(container.querySelector('[role="status"]')?.textContent).to.equal(
          '2 passages in 2 documents, best first. Matching by meaning in 25% so far.',
        );

        await act(async () =>
          container.querySelectorAll<HTMLElement>('.db-search-line')[1]!.click(),
        );
        expect(opened.at(-1)).to.include({
          path: 'kitchen.md',
          query: 'aphids',
          matchCase: false,
          wholeWord: false,
        });
        expect(opened.at(-1)?.match?.line).to.equal(3);
      } finally {
        literal.dispose();
      }
    });
  });

  describe('all workspaces', () => {
    function other(
      workspaceId: string,
      name: string,
      index: WorkspaceIndex | null,
    ): OtherWorkspaceIndex {
      return {
        workspaceId,
        name,
        index,
        state: index ? 'open' : 'unavailable',
        status: index ? index.getStatus() : IDLE_WORKSPACE_INDEX_STATUS,
      };
    }

    function scopeOf(
      all: boolean,
      others: readonly OtherWorkspaceIndex[],
      changes: boolean[] = [],
    ): WorkspaceSearchScope {
      return { all, onAllChange: (next) => changes.push(next), workspaceName: 'Mine', others };
    }

    it('is offered only when there are other workspaces, and turns on from its toggle', async () => {
      const index = await analyzedIndex({ 'alpha.md': 'needle\n' });
      try {
        await render(index, [], false, null, scopeOf(false, []));
        expect(container.querySelector('button[aria-label="All workspaces"]')).to.equal(null);

        const changes: boolean[] = [];
        await render(index, [], false, null, scopeOf(false, [other('b', 'B', null)], changes));
        const toggle = container.querySelector<HTMLButtonElement>(
          'button[aria-label="All workspaces"]',
        )!;
        expect(toggle.getAttribute('aria-pressed')).to.equal('false');
        // Off, the open workspace alone is searched, as before.
        expect(container.querySelector('section')?.getAttribute('data-search-scope')).to.equal(
          'workspace',
        );
        await act(async () => toggle.click());
        expect(changes).to.deep.equal([true]);
      } finally {
        index.dispose();
      }
    });

    it('groups matches under each workspace, the open one first, and opens them where they are', async () => {
      const mine = await analyzedIndex({ 'alpha.md': 'one needle\n' }, 'mine');
      const theirs = await analyzedIndex({ 'notes/beta.md': '# Beta\n\na needle\n' }, 'theirs');
      const opened: WorkspaceSearchOpenRequest[] = [];
      try {
        const scope = scopeOf(true, [
          other('theirs', 'Theirs', theirs),
          other('locked', 'Locked', null),
        ]);
        await render(mine, opened, false, null, scope);
        const input = container.querySelector<HTMLInputElement>('input[type="search"]')!;
        expect(input.getAttribute('aria-label')).to.equal('Search all workspaces');
        await act(async () => typeInto(input, 'needle'));
        await settle();

        const workspaces = [...container.querySelectorAll<HTMLElement>('.db-search-workspace')];
        expect(
          workspaces.map((row) => row.querySelector('.db-search-workspace-name')?.textContent),
        ).to.deep.equal(['Mine', 'Theirs']);
        expect(workspaces.map((row) => row.getAttribute('aria-level'))).to.deep.equal(['1', '1']);
        expect(
          [...container.querySelectorAll('.db-search-document')].map((row) =>
            row.getAttribute('aria-level'),
          ),
        ).to.deep.equal(['2', '2']);
        expect(container.querySelector('[role="status"]')?.textContent).to.equal(
          '2 results in 2 documents across 2 workspaces. Not searched: “Locked”.',
        );

        const lines = [...container.querySelectorAll<HTMLElement>('.db-search-line')];
        expect(lines.map((line) => line.getAttribute('aria-level'))).to.deep.equal(['3', '3']);
        await act(async () => lines[1]!.click());
        expect(opened.at(-1)).to.include({ workspaceId: 'theirs', path: 'notes/beta.md' });
        expect(opened.at(-1)?.match?.line).to.equal(3);
        await act(async () => lines[0]!.click());
        expect(opened.at(-1)).to.include({ path: 'alpha.md' });
        expect(opened.at(-1)).to.not.have.property('workspaceId');
      } finally {
        mine.dispose();
        theirs.dispose();
      }
    });

    it('counts documents found only by name, so a workspace never shows 0 over its rows', async () => {
      const mine = await analyzedIndex({ 'test.md': 'nothing here\n' }, 'mine');
      const theirs = await analyzedIndex(
        { 'testa.md': 'nothing here\n', 'other.md': 'one test line\n' },
        'theirs',
      );
      try {
        await render(mine, [], false, null, scopeOf(true, [other('theirs', 'Theirs', theirs)]));
        const input = container.querySelector<HTMLInputElement>('input[type="search"]')!;
        await act(async () => typeInto(input, 'test'));
        await settle();

        const workspaces = [...container.querySelectorAll<HTMLElement>('.db-search-workspace')];
        expect(
          workspaces.map((row) => row.querySelector('.db-search-count')?.textContent),
        ).to.deep.equal(['1', '2']);
        expect(
          workspaces[0]!.querySelector('.db-search-count')?.getAttribute('aria-label'),
        ).to.equal('1 match');
        expect(container.querySelector('[role="status"]')?.textContent).to.equal(
          '3 results in 3 documents across 2 workspaces.',
        );
      } finally {
        mine.dispose();
        theirs.dispose();
      }
    });

    it('walks from a document up to its workspace and folds the workspace away', async () => {
      const mine = await analyzedIndex({ 'alpha.md': 'needle\n' }, 'mine');
      const theirs = await analyzedIndex({ 'beta.md': 'needle\n' }, 'theirs');
      try {
        await render(mine, [], false, null, scopeOf(true, [other('theirs', 'Theirs', theirs)]));
        const input = container.querySelector<HTMLInputElement>('input[type="search"]')!;
        await act(async () => typeInto(input, 'needle'));
        await settle();

        const tree = container.querySelector<HTMLElement>('[role="tree"]')!;
        const key = (name: string) =>
          act(async () => {
            tree.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true }));
          });
        // Workspace, then its document: collapse the document, then step up to its workspace.
        await key('ArrowDown');
        await key('ArrowLeft');
        await key('ArrowLeft');
        const first = container.querySelector<HTMLElement>('.db-search-workspace')!;
        expect(document.activeElement).to.equal(first);
        await key('Enter');
        expect(first.getAttribute('aria-expanded')).to.equal('false');
        expect(
          [...container.querySelectorAll('.db-search-document-title')].map(
            (node) => node.textContent,
          ),
        ).to.deep.equal(['beta']);
      } finally {
        mine.dispose();
        theirs.dispose();
      }
    });
  });
});
