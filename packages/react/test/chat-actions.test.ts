import { expect } from 'chai';
import { MemoryFileSystemProviderV2 } from '@bendyline/docblocks/filesystem/memory';
import {
  MemoryFileSystemProvider,
  parseWorkspacePath,
  type FileSystemProvider,
} from '@bendyline/docblocks/filesystem';
import { readDocumentProperties } from '@bendyline/docblocks/properties';
import { listVersions, readVersion } from '@bendyline/squisq/versions';
import { FileSystemContentContainer } from '@bendyline/docblocks/filesystem';
import { parseMarkdown } from '@bendyline/squisq/markdown';
import {
  ACTION_LIMITS,
  actionsRequest,
  applyProposedAction,
  describeAction,
  parseProposedActions,
  type ProposedAction,
} from '@bendyline/docblocks-engine/ai/chat-actions';
import { createProposalStore } from '@bendyline/docblocks-engine/ai/ask-proposals';
import { createPageActions } from '../src/Home/page-actions.js';
import { keepDocumentVersion } from '../src/Home/keep-version.js';
import { createProviderTaskGateway } from '../src/Tasks/task-operations.js';

const p = parseWorkspacePath;
const encode = (text: string) => new TextEncoder().encode(text);
const decode = (data: Uint8Array) => new TextDecoder().decode(data);
const reply = (actions: unknown[]) => JSON.stringify({ actions });

describe('Ask suggestions: the request', () => {
  it('asks for structured actions without searching knowledge again', () => {
    const request = actionsRequest({
      question: 'What do I need to do for the garden?',
      answer: 'Buy compost and call the landscaper.',
      facts: 'Today is Monday, 23 November 2026.',
    });
    expect(request.responseFormat?.name).to.equal('docblocks_actions');
    expect(request.searchKnowledge).to.equal(false);
    expect(request.messages[1]!.content).to.include('Today is Monday');
  });

  it('leaves the task facts out when there are none', () => {
    const request = actionsRequest({ question: 'q', answer: 'a', facts: null });
    expect(request.messages[1]!.content).not.to.include('Task facts');
  });

  it('never asks for a change to an existing note', () => {
    // Edits are proposed during a turn with tools, as a diff the person accepts.
    const request = actionsRequest({ question: 'q', answer: 'a', facts: null });
    const kinds = JSON.stringify(request.responseFormat?.schema);
    expect(kinds).to.include('create_note');
    expect(kinds).not.to.match(/append_to_document|set_properties/);
    expect(request.messages[0]!.content).not.to.match(/append_to_document|set_properties/);
  });
});

describe('Ask suggestions: reading the reply', () => {
  it('reads tasks, notes and journal lines, cleaning each field', () => {
    const actions = parseProposedActions(
      reply([
        { type: 'create_task', title: '  Buy   compost ', due: '2026-11-24', category: 'Garden' },
        { type: 'create_note', title: 'Garden plan', markdown: '## Beds\n\n- Tomatoes\n' },
        { type: 'add_journal_entry', text: 'Planned the\ngarden' },
      ]),
    );
    expect(actions).to.deep.equal([
      { kind: 'create-task', title: 'Buy compost', due: '2026-11-24', category: 'Garden' },
      { kind: 'create-note', title: 'Garden plan', markdown: '## Beds\n\n- Tomatoes' },
      { kind: 'add-journal-entry', text: 'Planned the garden' },
    ]);
  });

  it('finds the JSON inside a fenced block or prose', () => {
    const text = `Here you go:\n\`\`\`json\n${reply([{ type: 'create_task', title: 'Call Priya' }])}\n\`\`\``;
    expect(parseProposedActions(text)).to.deep.equal([
      { kind: 'create-task', title: 'Call Priya' },
    ]);
  });

  it('drops what cannot be offered: unknown kinds, missing fields, bad dates, duplicates', () => {
    const actions = parseProposedActions(
      reply([
        { type: 'delete_document', path: 'Projects/Garden.md' },
        { type: 'create_task' },
        { type: 'create_note', title: 'No body' },
        { type: 'create_task', title: 'Water', due: 'next week' },
        { type: 'create_task', title: 'Water', due: 'next week' },
        'not an object',
      ]),
    );
    // An unreadable due date is left off rather than the task being dropped.
    expect(actions).to.deep.equal([{ kind: 'create-task', title: 'Water' }]);
  });

  it('returns nothing for a reply that holds no action list', () => {
    expect(parseProposedActions('I could not think of anything.')).to.deep.equal([]);
    expect(parseProposedActions('{"actions": "none"}')).to.deep.equal([]);
    expect(parseProposedActions('{broken')).to.deep.equal([]);
  });

  it('never offers a change to an existing note, whatever the reply asks for', () => {
    const actions = parseProposedActions(
      reply([
        { type: 'set_properties', path: 'Projects/Garden.md', due: '2026-12-01' },
        { type: 'append_to_document', path: 'Projects/Garden.md', markdown: 'More.' },
        { type: 'create_task', title: 'Water' },
      ]),
    );
    expect(actions).to.deep.equal([{ kind: 'create-task', title: 'Water' }]);
  });

  it('says what each kind will do', () => {
    expect(
      describeAction({ kind: 'create-task', title: 'Water', due: '2026-12-01', category: 'Home' }),
    ).to.equal('New task “Water”, due 2026-12-01 (Home)');
    expect(describeAction({ kind: 'create-note', title: 'Plan', markdown: 'x' })).to.equal(
      'New note “Plan” in Unfiled',
    );
  });

  it('caps how many are offered', () => {
    const many = Array.from({ length: 40 }, (_, n) => ({ type: 'create_task', title: `T${n}` }));
    expect(parseProposedActions(reply(many))).to.have.length(ACTION_LIMITS.maxActions);
  });
});

describe('Ask suggestions: the conversation state', () => {
  const entry = (action: ProposedAction) => ({ action, state: 'offered' as const, path: null });

  it('keeps proposals per answer, and a reset forgets them', () => {
    const store = createProposalStore();
    store.set(1, { status: 'ready', entries: [entry({ kind: 'add-journal-entry', text: 'x' })] });
    store.updateEntry(1, 0, { state: 'done' });
    const turn = store.getSnapshot().turns.get(1);
    expect(turn?.status === 'ready' && turn.entries[0]!.state).to.equal('done');
    const controller = new AbortController();
    store.set(2, { status: 'thinking', controller });
    store.reset();
    expect(controller.signal.aborted).to.equal(true);
    expect(store.getSnapshot().turns.size).to.equal(0);
  });

  it('starts a card once: never one skipped, done or running', () => {
    const store = createProposalStore();
    store.set(1, {
      status: 'ready',
      entries: [
        entry({ kind: 'add-journal-entry', text: 'a' }),
        entry({ kind: 'add-journal-entry', text: 'b' }),
        entry({ kind: 'add-journal-entry', text: 'c' }),
      ],
    });
    expect(store.claim(1, 0)).to.deep.equal({ kind: 'add-journal-entry', text: 'a' });
    // A second click, or "Do all" reaching it, finds it already running.
    expect(store.claim(1, 0)).to.equal(null);
    store.updateEntry(1, 1, { state: 'skipped' });
    expect(store.claim(1, 1)).to.equal(null);
    // One that failed may be tried again.
    store.updateEntry(1, 2, { state: 'failed' });
    expect(store.claim(1, 2)?.kind).to.equal('add-journal-entry');
    expect(store.claim(9, 0)).to.equal(null);
  });
});

describe('Ask suggestions: carrying them out', () => {
  let sequence = 0;

  async function setUp(files: Record<string, string> = {}, keepVersion?: () => Promise<void>) {
    const v2 = new MemoryFileSystemProviderV2(`chat-${++sequence}`, 'Chat');
    for (const [path, text] of Object.entries(files)) {
      await v2.writeFile(p(path), encode(text), { createParents: true });
    }
    const reports: string[] = [];
    const kept: { path: string; source: string }[] = [];
    const actions = createPageActions({
      gateway: createProviderTaskGateway({ v2 } as unknown as FileSystemProvider),
      storage: v2,
      kindFolders: () => [],
      documentPaths: () => [],
      today: () => '2026-11-23',
      now: () => new Date(2026, 10, 23, 9, 5),
      confirmDelete: async () => true,
      report: (kind, message) => reports.push(`${kind}: ${message}`),
      changed: () => undefined,
      openDocument: () => undefined,
      openFolder: () => undefined,
      keepVersion: async (path, source) => {
        await keepVersion?.();
        kept.push({ path, source });
      },
    });
    const read = async (path: string) => {
      const file = await v2.readFile(p(path));
      return file ? decode(file.data) : null;
    };
    return { v2, actions, reports, kept, read };
  }

  it('creates a task in the tasks folder with its due date and category', async () => {
    const { actions, read } = await setUp();
    const applied = await applyProposedAction(
      { kind: 'create-task', title: 'Buy compost', due: '2026-11-24', category: 'Garden' },
      actions,
    );
    expect(applied?.path).to.equal('Tasks/Active/Buy compost.md');
    const source = (await read('Tasks/Active/Buy compost.md'))!;
    expect(readDocumentProperties(parseMarkdown(source).frontmatter ?? {})).to.deep.include({
      due: '2026-11-24',
      category: 'Garden',
    });
  });

  it('never replaces a document: a note with a taken name gets a number', async () => {
    const { actions, read } = await setUp({
      'Unfiled/.docblocks/folder.json': '{"version":1,"kind":"unfiled"}',
      'Unfiled/Garden plan.md': 'Mine.\n',
    });
    const applied = await applyProposedAction(
      { kind: 'create-note', title: 'Garden plan', markdown: '## Beds' },
      actions,
    );
    expect(applied?.path).to.equal('Unfiled/Garden plan (2).md');
    expect(await read('Unfiled/Garden plan.md')).to.equal('Mine.\n');
    expect(await read('Unfiled/Garden plan (2).md')).to.equal('## Beds\n');
  });

  it("adds a line to today's journal entry, with nothing to open", async () => {
    const { actions, read } = await setUp();
    const applied = await applyProposedAction(
      { kind: 'add-journal-entry', text: 'Planned the garden' },
      actions,
    );
    expect(applied).to.deep.equal({ path: null });
    expect(await read('Journal/2026/2026-11-23.md')).to.include('- 09:05 Planned the garden');
  });
});

describe('Changing a note on Ask’s behalf', () => {
  let sequence = 0;

  async function setUp(files: Record<string, string>, keepVersion?: () => Promise<void>) {
    const v2 = new MemoryFileSystemProviderV2(`edit-${++sequence}`, 'Edit');
    for (const [path, text] of Object.entries(files)) {
      await v2.writeFile(p(path), encode(text), { createParents: true });
    }
    const reports: string[] = [];
    const kept: { path: string; source: string }[] = [];
    const actions = createPageActions({
      gateway: createProviderTaskGateway({ v2 } as unknown as FileSystemProvider),
      storage: v2,
      kindFolders: () => [],
      documentPaths: () => [],
      today: () => '2026-11-23',
      now: () => new Date(2026, 10, 23, 9, 5),
      confirmDelete: async () => true,
      report: (kind, message) => reports.push(`${kind}: ${message}`),
      changed: () => undefined,
      openDocument: () => undefined,
      openFolder: () => undefined,
      keepVersion: async (path, source) => {
        await keepVersion?.();
        kept.push({ path, source });
      },
    });
    const read = async (path: string) => {
      const file = await v2.readFile(p(path));
      return file ? decode(file.data) : null;
    };
    return { actions, reports, kept, read };
  }

  it('keeps a version of the note before writing the change', async () => {
    const before = '# Garden\n\nBeds.\n';
    const { actions, kept, read } = await setUp({ 'Projects/Garden.md': before });
    const written = await actions.editDocument(
      'Projects/Garden.md',
      (source) => `${source}\n- Compost\n`,
      'change “Garden”',
    );
    expect(written).to.deep.equal({ versionKept: true });
    expect(kept).to.deep.equal([{ path: 'Projects/Garden.md', source: before }]);
    expect(await read('Projects/Garden.md')).to.equal('# Garden\n\nBeds.\n\n- Compost\n');
  });

  it('does not write when the version could not be kept', async () => {
    const { actions, reports, read } = await setUp({ 'Projects/Garden.md': 'Beds.\n' }, () =>
      Promise.reject(new Error('The disk is full.')),
    );
    const written = await actions.editDocument(
      'Projects/Garden.md',
      (source) => `${source}X\n`,
      'change “Garden”',
    );
    expect(written).to.equal(null);
    expect(await read('Projects/Garden.md')).to.equal('Beds.\n');
    expect(reports).to.have.length(1);
    expect(reports[0]).to.include('The disk is full.');
  });

  it('reports a note that is gone instead of creating it', async () => {
    const { actions, reports, read } = await setUp({});
    const written = await actions.editDocument(
      'Projects/Garden.md',
      (source) => `${source}X\n`,
      'change “Garden”',
    );
    expect(written).to.equal(null);
    expect(await read('Projects/Garden.md')).to.equal(null);
    expect(reports).to.have.length(1);
  });
});

describe('Keeping a version before an edit', () => {
  it("writes it to the document's companion folder, where the editor lists versions", async () => {
    const provider = new MemoryFileSystemProvider('versions', 'Versions');
    await provider.writeFile('/Projects/Garden.md', encode('Beds.\n'));
    await keepDocumentVersion(provider, 'Projects/Garden.md', 'Beds.\n', new Date(2026, 10, 23));
    const container = new FileSystemContentContainer(provider, 'Projects/Garden_files', {
      documentMediaPrefix: 'Garden_files',
    });
    const versions = await listVersions(container, 'Garden');
    expect(versions).to.have.length(1);
    expect(await readVersion(container, versions[0]!)).to.equal('Beds.\n');
  });
});
