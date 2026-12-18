/**
 * Creating a file/folder must not fail silently (SF-7).
 *
 * The form called an async submit un-awaited with no catch, and
 * useFileTree.createFile uses `mode: 'create'`, which rejects with
 * already-exists on a duplicate name. The input just sat there looking
 * idle while the rejection went to the console.
 *
 * The explorer already has a convention for this — handleRename surfaces
 * through a styled `.db-tree-error` with role="alert" — so that is what
 * the new-item form reuses.
 */
import { expect } from 'chai';
import * as React from 'react';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryFileSystemProvider, parseWorkspacePath } from '@bendyline/docblocks/filesystem';
import { FileExplorer } from '../src/FileExplorer/FileExplorer.js';

// The root Mocha/tsx loader does not inherit the package's react-jsx setting.
// Supply the classic JSX runtime expected by its direct source transform.
(globalThis as typeof globalThis & { React: typeof React }).React = React;

/** Write through the prototype setter so React's value tracker sees a change. */
function typeInto(element: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(
    Object.getPrototypeOf(element) as object,
    'value',
  )?.set;
  setter?.call(element, value);
  element.dispatchEvent(new Event('input', { bubbles: true }));
}

function createDeferred(): Readonly<{ promise: Promise<void>; resolve: () => void }> {
  let resolvePromise: (() => void) | undefined;
  const promise = new Promise<void>((resolve) => {
    resolvePromise = resolve;
  });
  return {
    promise,
    resolve: () => resolvePromise?.(),
  };
}

describe('FileExplorer new item failures', () => {
  let container: HTMLElement;
  let root: ReturnType<typeof createRoot>;
  let provider: MemoryFileSystemProvider;
  let selections: Array<{ path: string; kind: 'file' | 'directory' }>;

  beforeEach(async () => {
    selections = [];
    provider = new MemoryFileSystemProvider('mem', 'Memory');
    await provider.v2.writeFile(
      parseWorkspacePath('taken.md'),
      new TextEncoder().encode('# Taken'),
      { mode: 'create' },
    );
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    await act(async () => {
      root.render(
        createElement(FileExplorer, {
          provider,
          onSelect: (path, kind) => selections.push({ path, kind }),
        }),
      );
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    await provider.v2.dispose();
  });

  /** Open the New File form and submit `name`. */
  async function submitNewFile(
    name: string,
    format: 'markdown' | 'docx' | 'xlsx' | 'pdf' | 'web-interactive' | 'web-static' = 'markdown',
  ): Promise<void> {
    const newFile = container.querySelector<HTMLButtonElement>('[aria-label="New File"]');
    if (!newFile) throw new Error('New File button missing');
    await act(async () => newFile.click());
    const input = container.querySelector<HTMLInputElement>('.db-new-item-input');
    if (!input) throw new Error('new item input missing');
    await act(async () => typeInto(input, name));
    const select = container.querySelector<HTMLSelectElement>('.db-new-item-format');
    if (!select) throw new Error('new file type select missing');
    await act(async () => {
      select.value = format;
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    const form = container.querySelector<HTMLFormElement>('.db-new-item-row');
    await act(async () => {
      form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
  }

  it('places sort controls before New Folder and New File in the explorer toolbar', () => {
    const actions = container.querySelector('.db-explorer-actions');
    const labels = [...(actions?.querySelectorAll('button') ?? [])].map((button) =>
      button.getAttribute('aria-label'),
    );
    expect(labels).to.deep.equal([
      'Sort by name',
      'Sort by last modified',
      'New Folder',
      'New File',
    ]);
  });

  it('offers Markdown by default, then formats written in Markdown and saved as another', async () => {
    const newFile = container.querySelector<HTMLButtonElement>('[aria-label="New File"]');
    await act(async () => newFile?.click());

    const select = container.querySelector<HTMLSelectElement>('.db-new-item-format');
    expect(select?.value).to.equal('markdown');
    expect([...select!.options].map((option) => option.textContent)).to.deep.equal([
      'Markdown (.md)',
      'Word document (.docx)',
      'Excel workbook (.xlsx)',
      'PDF (.pdf)',
      'Web page — Interactive (.html)',
      'Web page — Static (.html)',
    ]);
    expect([...select!.querySelectorAll('optgroup')].map((group) => group.label)).to.deep.equal([
      'Written in Markdown, saved as',
    ]);
    // Markdown needs no explanation; the others say how they are edited.
    expect(container.querySelector('.db-new-item-hint')).to.equal(null);

    await act(async () => {
      select!.value = 'pdf';
      select!.dispatchEvent(new Event('change', { bubbles: true }));
    });
    const hint = container.querySelector('.db-new-item-hint');
    expect(hint?.textContent).to.equal('You write in Markdown; each save updates the PDF.');
    expect(select!.getAttribute('aria-describedby')).to.equal(hint?.id);
  });

  it('shows the native workspace button only when its host action is provided', async () => {
    expect(container.querySelector('[aria-label^="Open this folder in "]')).to.equal(null);
    let openCalls = 0;

    await act(async () => {
      root.render(
        createElement(FileExplorer, {
          provider,
          onOpenWorkspaceFolder: () => {
            openCalls += 1;
          },
        }),
      );
    });

    const openButton = container.querySelector<HTMLButtonElement>(
      '[aria-label^="Open this folder in "]',
    );
    expect(openButton).to.not.equal(null);
    expect(openButton?.title).to.equal(openButton?.getAttribute('aria-label'));
    await act(async () => openButton?.click());
    expect(openCalls).to.equal(1);
  });

  it('surfaces a duplicate name instead of sitting there silently', async () => {
    await submitNewFile('taken');

    const alert = container.querySelector('[role="alert"]');
    expect(alert, 'a failed create must be surfaced').to.not.equal(null);
    expect(alert?.textContent).to.include('exists');
  });

  it('keeps the form open with the typed name so it can be corrected', async () => {
    await submitNewFile('taken');

    const input = container.querySelector<HTMLInputElement>('.db-new-item-input');
    expect(input, 'the form must stay open after a failure').to.not.equal(null);
    expect(input?.value, 'the typed name must survive so it can be edited').to.equal('taken');
    expect(input?.getAttribute('aria-invalid')).to.equal('true');
  });

  it('clears the error once the name is edited', async () => {
    await submitNewFile('taken');
    expect(container.querySelector('[role="alert"]')).to.not.equal(null);

    const input = container.querySelector<HTMLInputElement>('.db-new-item-input');
    await act(async () => typeInto(input!, 'untaken'));

    expect(
      container.querySelector('[role="alert"]'),
      'the complaint no longer applies to the new name',
    ).to.equal(null);
    expect(input?.getAttribute('aria-invalid')).to.equal('false');
  });

  it('keeps creation single-flight while the provider write is pending', async () => {
    const writeStarted = createDeferred();
    const releaseWrite = createDeferred();
    const writeFile = provider.v2.writeFile.bind(provider.v2);
    let writeCount = 0;
    provider.v2.writeFile = async (...parameters: Parameters<typeof writeFile>) => {
      writeCount += 1;
      writeStarted.resolve();
      await releaseWrite.promise;
      return writeFile(...parameters);
    };

    const newFile = container.querySelector<HTMLButtonElement>('[aria-label="New File"]');
    const newFolder = container.querySelector<HTMLButtonElement>('[aria-label="New Folder"]');
    if (!newFile || !newFolder) throw new Error('new-item toolbar buttons missing');
    await act(async () => newFile.click());

    const input = container.querySelector<HTMLInputElement>('.db-new-item-input');
    const format = container.querySelector<HTMLSelectElement>('.db-new-item-format');
    const form = container.querySelector<HTMLFormElement>('.db-new-item-row');
    if (!input || !format || !form) throw new Error('new-file form missing');
    await act(async () => typeInto(input, 'delayed'));
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    await writeStarted.promise;

    const add = container.querySelector<HTMLButtonElement>('.db-new-item-add');
    expect(newFile.disabled).to.equal(true);
    expect(newFolder.disabled).to.equal(true);
    expect(input.disabled).to.equal(true);
    expect(format.disabled).to.equal(true);
    expect(add?.disabled).to.equal(true);
    expect(form.getAttribute('aria-busy')).to.equal('true');

    await act(async () => {
      add?.click();
      newFolder.click();
    });
    expect(writeCount, 'a pending submit cannot be duplicated').to.equal(1);
    expect(
      container.querySelector<HTMLInputElement>('.db-new-item-input')?.getAttribute('aria-label'),
      'a pending file creation cannot be replaced by a folder form',
    ).to.equal('New file name');

    await act(async () => {
      releaseWrite.resolve();
      await new Promise((resolve) => setTimeout(resolve, 30));
    });

    expect(newFolder.disabled).to.equal(false);
    expect(container.querySelector('.db-new-item-input')).to.equal(null);
    const rows = [...container.querySelectorAll<HTMLElement>('[role="treeitem"]')];
    expect(rows.map((row) => row.dataset.path)).to.include('delayed.md');

    await act(async () => newFolder.click());
    expect(
      container.querySelector<HTMLInputElement>('.db-new-item-input')?.getAttribute('aria-label'),
    ).to.equal('New folder name');
  });

  it('closes the form and creates the file when the name is free', async () => {
    await submitNewFile('fresh');

    expect(container.querySelector('[role="alert"]')).to.equal(null);
    expect(container.querySelector('.db-new-item-input'), 'a success closes the form').to.equal(
      null,
    );
    const rows = [...container.querySelectorAll<HTMLElement>('[role="treeitem"]')];
    expect(rows.map((row) => row.dataset.path)).to.include('fresh.md');
  });

  it('selects and opens a newly created file', async () => {
    await submitNewFile('fresh');

    expect(selections).to.deep.equal([{ path: 'fresh.md', kind: 'file' }]);
    const createdRow = container.querySelector<HTMLElement>('[data-path="fresh.md"]');
    expect(createdRow?.getAttribute('aria-selected')).to.equal('true');
  });

  it('creates a selected static Web page with a hidden editable companion', async () => {
    await submitNewFile('guide.md', 'web-static');

    expect(await provider.readFile('guide.html')).to.contain('<h1>guide</h1>');
    expect(await provider.readFile('guide.html')).not.to.contain('<script');
    expect(await provider.readFile('guide_files/guide.md')).to.contain(
      'squisq-html-output: static',
    );
    expect(selections).to.deep.equal([{ path: 'guide.html', kind: 'file' }]);
    const visiblePaths = [...container.querySelectorAll<HTMLElement>('[role="treeitem"]')].map(
      (row) => row.dataset.path,
    );
    expect(visiblePaths).to.include('guide.html');
    expect(visiblePaths).not.to.include('guide_files');
  });

  it('recovers: a corrected name creates after a failure', async () => {
    await submitNewFile('taken');
    const input = container.querySelector<HTMLInputElement>('.db-new-item-input');
    await act(async () => typeInto(input!, 'corrected'));
    const form = container.querySelector<HTMLFormElement>('.db-new-item-row');
    await act(async () => {
      form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await new Promise((resolve) => setTimeout(resolve, 30));
    });

    expect(container.querySelector('.db-new-item-input')).to.equal(null);
    const rows = [...container.querySelectorAll<HTMLElement>('[role="treeitem"]')];
    expect(rows.map((row) => row.dataset.path)).to.include('corrected.md');
  });
});

/**
 * New Folder creates inside the selected folder, and a folder stays selected
 * after it is collapsed. The new folder used to land out of sight inside that
 * collapsed folder; adding it again then said only "Directory already
 * exists." with nothing on screen to show where.
 */
describe('FileExplorer new folder inside a selected folder', () => {
  let container: HTMLElement;
  let root: ReturnType<typeof createRoot>;
  let provider: MemoryFileSystemProvider;

  beforeEach(async () => {
    provider = new MemoryFileSystemProvider('mem', 'Memory');
    await provider.v2.createDirectory(parseWorkspacePath('Unfiled'), { mode: 'create' });
    await provider.v2.writeFile(
      parseWorkspacePath('Unfiled/waiting.md'),
      new TextEncoder().encode('# Waiting'),
      { mode: 'create' },
    );
    await provider.v2.writeFile(parseWorkspacePath('top.md'), new TextEncoder().encode('# Top'), {
      mode: 'create',
    });
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    await act(async () => {
      root.render(createElement(FileExplorer, { provider }));
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    await provider.v2.dispose();
  });

  function row(path: string): HTMLElement | null {
    return container.querySelector<HTMLElement>(`[role="treeitem"][data-path="${path}"]`);
  }

  /** Click a row and let its listing load. */
  async function clickRow(path: string): Promise<void> {
    await act(async () => {
      row(path)!.click();
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
  }

  /** Select Unfiled the way people do: open it, then close it again. */
  async function selectCollapsedUnfiled(): Promise<void> {
    await clickRow('Unfiled');
    await clickRow('Unfiled');
    expect(row('Unfiled')?.getAttribute('aria-selected')).to.equal('true');
    expect(row('Unfiled')?.getAttribute('aria-expanded')).to.equal('false');
  }

  async function submitNewFolder(name: string): Promise<void> {
    const newFolder = container.querySelector<HTMLButtonElement>('[aria-label="New Folder"]');
    if (!newFolder) throw new Error('New Folder button missing');
    if (!container.querySelector('.db-new-item-input')) await act(async () => newFolder.click());
    const input = container.querySelector<HTMLInputElement>('.db-new-item-input');
    if (!input) throw new Error('new item input missing');
    await act(async () => typeInto(input, name));
    const form = container.querySelector<HTMLFormElement>('.db-new-item-row');
    await act(async () => {
      form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
  }

  it('says which folder the new folder goes in', async () => {
    await selectCollapsedUnfiled();
    const newFolder = container.querySelector<HTMLButtonElement>('[aria-label="New Folder"]');
    await act(async () => newFolder!.click());

    const place = container.querySelector('.db-new-item-place');
    expect(place?.textContent).to.equal('New folder goes in Unfiled');
    const input = container.querySelector<HTMLInputElement>('.db-new-item-input');
    expect(input?.getAttribute('aria-describedby')).to.equal(place?.id);
  });

  it('says nothing about place when the folder goes at the top', async () => {
    const newFolder = container.querySelector<HTMLButtonElement>('[aria-label="New Folder"]');
    await act(async () => newFolder!.click());

    expect(container.querySelector('.db-new-item-place')).to.equal(null);
    const input = container.querySelector<HTMLInputElement>('.db-new-item-input');
    expect(input?.hasAttribute('aria-describedby')).to.equal(false);
  });

  it('opens the collapsed folder and selects the new one', async () => {
    await selectCollapsedUnfiled();
    await submitNewFolder('stores');

    expect(await provider.exists('Unfiled/stores')).to.equal(true);
    expect(row('Unfiled')?.getAttribute('aria-expanded')).to.equal('true');
    expect(row('Unfiled/stores'), 'the new folder is on screen').to.not.equal(null);
    expect(row('Unfiled/stores')?.getAttribute('aria-selected')).to.equal('true');
  });

  it('says where a clashing name is and shows it, keeping the folder selected', async () => {
    await provider.v2.createDirectory(parseWorkspacePath('Unfiled/stores'), { mode: 'create' });
    await selectCollapsedUnfiled();
    await submitNewFolder('stores');

    expect(container.querySelector('[role="alert"]')?.textContent).to.equal(
      '“stores” already exists in Unfiled.',
    );
    expect(row('Unfiled/stores'), 'the one already there is on screen').to.not.equal(null);
    expect(row('Unfiled')?.getAttribute('aria-selected')).to.equal('true');
    expect(row('Unfiled/stores')?.getAttribute('aria-selected')).to.equal('false');

    // A corrected name still goes in Unfiled, not inside the folder it clashed with.
    await submitNewFolder('stores 2');
    expect(await provider.exists('Unfiled/stores 2')).to.equal(true);
    expect(await provider.exists('Unfiled/stores/stores 2')).to.equal(false);
  });

  it('names the top of the workspace when the clash is there', async () => {
    await provider.v2.createDirectory(parseWorkspacePath('stores'), { mode: 'create' });
    await submitNewFolder('stores');

    expect(container.querySelector('[role="alert"]')?.textContent).to.equal(
      '“stores” already exists at the top of this workspace.',
    );
  });
});

/**
 * In the shell, New File hands creation to the host (`onCreateDocument`), which
 * opens the document with the caret placed and keeps what is typed while it
 * opens. The form used to write the file and only select it: nothing had
 * focus, and the first words typed into the new document were lost.
 */
describe('FileExplorer new file handed to the host', () => {
  let container: HTMLElement;
  let root: ReturnType<typeof createRoot>;
  let provider: MemoryFileSystemProvider;
  let calls: Array<{ path: string; format: string; activeTag: string | undefined }>;
  let selections: string[];
  let formatsUsed: string[];
  let treeChanges: number;
  let reject: Error | null;

  beforeEach(async () => {
    calls = [];
    selections = [];
    formatsUsed = [];
    treeChanges = 0;
    reject = null;
    provider = new MemoryFileSystemProvider('mem', 'Memory');
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    await act(async () => {
      root.render(
        createElement(FileExplorer, {
          provider,
          onSelect: (path) => selections.push(path),
          onNewFileFormatUsed: (format) => formatsUsed.push(format),
          onTreeChange: () => {
            treeChanges += 1;
          },
          onCreateDocument: async (path, format) => {
            calls.push({ path, format, activeTag: document.activeElement?.tagName });
            if (reject) throw reject;
          },
        }),
      );
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    await provider.v2.dispose();
  });

  async function submit(name: string, format = 'markdown'): Promise<HTMLInputElement> {
    const newFile = container.querySelector<HTMLButtonElement>('[aria-label="New File"]');
    await act(async () => newFile!.click());
    const input = container.querySelector<HTMLInputElement>('.db-new-item-input')!;
    await act(async () => typeInto(input, name));
    const select = container.querySelector<HTMLSelectElement>('.db-new-item-format')!;
    await act(async () => {
      select.value = format;
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    // Enter in the name box: focus is still in the field when the form submits.
    input.focus();
    const form = container.querySelector<HTMLFormElement>('.db-new-item-row');
    await act(async () => {
      form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
    return input;
  }

  it('hands the named file and its type to the host instead of writing it', async () => {
    await submit('notes', 'docx');

    expect(calls.map(({ path, format }) => ({ path, format }))).to.deep.equal([
      { path: 'notes.docx', format: 'docx' },
    ]);
    expect(await provider.exists('notes.docx'), 'the host writes the file').to.equal(false);
    expect(container.querySelector('.db-new-item-input'), 'the form closes').to.equal(null);
  });

  it('leaves selecting, recording the type and refreshing to the host', async () => {
    await submit('notes');

    expect(selections).to.deep.equal([]);
    expect(formatsUsed).to.deep.equal([]);
    expect(treeChanges).to.equal(0);
  });

  it('takes focus out of the name box before the document opens', async () => {
    await submit('notes');

    // The host holds keys for the new document only while no form field has
    // focus; left in the name box, the next keys would have gone there.
    expect(calls[0]?.activeTag).not.to.equal('INPUT');
  });

  it('shows why the host could not create the file and keeps the name', async () => {
    reject = new Error('A document with that name already exists.');
    const input = await submit('notes');

    expect(container.querySelector('[role="alert"]')?.textContent).to.equal(
      'A document with that name already exists.',
    );
    expect(input.isConnected).to.equal(true);
    expect(input.value).to.equal('notes');
  });
});
