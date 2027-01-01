import { expect } from 'chai';
import { MemoryFileSystemProviderV2 } from '@bendyline/docblocks/filesystem/memory';
import { parseWorkspacePath, type FileSystemProvider } from '@bendyline/docblocks/filesystem';
import {
  acceptStagedChange,
  applyNoteEdits,
  createChangeStore,
  lineChanges,
} from '@bendyline/docblocks-engine/ai/ask-changes';
import { createPageActions } from '../src/Home/page-actions.js';
import { createProviderTaskGateway } from '../src/Tasks/task-operations.js';

const p = parseWorkspacePath;
const encode = (text: string) => new TextEncoder().encode(text);
const decode = (data: Uint8Array) => new TextDecoder().decode(data);
/** The workspace the changes are proposed in, as its catalog id names it. */
const WS = 'ws-a';

const TODO = '# Todo\n\n- [ ] buy milk\n  - [ ] oat\n- [ ] call the bank\n- [ ] buy milk again\n';

describe('applying the edits a model proposes', () => {
  it('replaces the one place an edit names', () => {
    const outcome = applyNoteEdits(TODO, [
      { find: '- [ ] call the bank', replace: '- [x] call the bank' },
    ]);
    expect(outcome).to.deep.equal({ ok: true, text: TODO.replace('[ ] call', '[x] call') });
  });

  it('applies several edits in order, each to the result of the last', () => {
    const outcome = applyNoteEdits(TODO, [
      { find: '# Todo', replace: '# Shopping' },
      { find: '# Shopping\n', replace: '# Shopping list\n' },
    ]);
    expect(outcome.ok && outcome.text.startsWith('# Shopping list\n')).to.equal(true);
  });

  it('finds a line the model quoted without its indentation or with trailing spaces', () => {
    const outcome = applyNoteEdits(TODO, [{ find: '- [ ] oat  ', replace: '  - [x] oat' }]);
    expect(outcome).to.deep.equal({ ok: true, text: TODO.replace('  - [ ] oat', '  - [x] oat') });
  });

  it('removes lines an edit empties, rather than leaving them blank', () => {
    const removed = applyNoteEdits(TODO, [{ find: '- [ ] call the bank', replace: '' }]);
    expect(removed).to.deep.equal({ ok: true, text: TODO.replace('- [ ] call the bank\n', '') });
    // Quoted with its line break, or loosely, the line goes just the same.
    expect(applyNoteEdits(TODO, [{ find: '- [ ] call the bank\n', replace: '' }])).to.deep.equal(
      removed,
    );
    expect(applyNoteEdits(TODO, [{ find: '- [ ] oat', replace: '' }])).to.deep.equal({
      ok: true,
      text: TODO.replace('  - [ ] oat\n', ''),
    });
    // Part of a line is only cut out.
    expect(applyNoteEdits(TODO, [{ find: 'the bank', replace: '' }])).to.deep.equal({
      ok: true,
      text: TODO.replace('call the bank', 'call '),
    });
  });

  it('refuses text that is not there, and text that is there more than once', () => {
    const missing = applyNoteEdits(TODO, [{ find: '- [ ] buy bread', replace: 'x' }]);
    expect(missing.ok).to.equal(false);
    expect(!missing.ok && missing.problem).to.contain('no text matching');
    const twice = applyNoteEdits(TODO, [{ find: 'buy milk', replace: 'buy oat milk' }]);
    expect(!twice.ok && twice.problem).to.contain('appears 2 times');
    expect(!twice.ok && twice.problem).to.contain('more of the surrounding text');
  });

  it('says which edit failed, and refuses an empty find', () => {
    const outcome = applyNoteEdits(TODO, [
      { find: '# Todo', replace: '# List' },
      { find: 'nowhere', replace: 'x' },
    ]);
    expect(!outcome.ok && outcome.problem.startsWith('Edit 2: ')).to.equal(true);
    // The first edit was fine, but the call is refused whole, and says so.
    expect(!outcome.ok && outcome.problem).to.contain('None of the 2 edits was made');
    const single = applyNoteEdits(TODO, [{ find: 'nowhere', replace: 'x' }]);
    expect(!single.ok && single.problem).to.not.contain('None of');
    expect(applyNoteEdits(TODO, [{ find: '  ', replace: 'x' }]).ok).to.equal(false);
    expect(applyNoteEdits(TODO, []).ok).to.equal(false);
  });

  it('counts lines added and removed for a card', () => {
    expect(lineChanges('a\nb\nc', 'a\nB\nc\nd')).to.deep.equal({ added: 2, removed: 1 });
    expect(lineChanges('a\na', 'a')).to.deep.equal({ added: 0, removed: 1 });
  });
});

describe('staged changes', () => {
  it('keeps one change per note, folding later edits into it', () => {
    const store = createChangeStore();
    const first = store.stageEdit({
      workspace: WS,
      turnId: 1,
      path: 'Todo.md',
      title: 'Todo',
      base: 'a\n',
      proposed: 'b\n',
    });
    expect(store.proposedText(WS, 'Todo.md')).to.equal('b\n');
    const second = store.stageEdit({
      workspace: WS,
      turnId: 2,
      path: 'Todo.md',
      title: 'Todo',
      base: 'b\n',
      proposed: 'c\n',
    });
    expect(second.id).to.equal(first.id);
    expect(store.getSnapshot().changes).to.have.length(1);
    // The diff still starts from the note as first read.
    expect(store.getSnapshot().changes[0]).to.include({ base: 'a\n', proposed: 'c\n', turnId: 2 });
  });

  it('starts a new change once the earlier one is settled', () => {
    const store = createChangeStore();
    const first = store.stageEdit({
      workspace: WS,
      turnId: 1,
      path: 'Todo.md',
      title: 'Todo',
      base: 'a',
      proposed: 'b',
    });
    store.settle(first.id, { state: 'discarded' });
    expect(store.proposedText(WS, 'Todo.md')).to.equal(null);
    const second = store.stageEdit({
      workspace: WS,
      turnId: 2,
      path: 'Todo.md',
      title: 'Todo',
      base: 'a',
      proposed: 'c',
    });
    expect(second.id).to.not.equal(first.id);
  });

  it('keeps the same path in two workspaces apart', () => {
    const store = createChangeStore();
    const here = store.stageEdit({
      workspace: WS,
      turnId: 1,
      path: 'Todo.md',
      title: 'Todo',
      base: 'a\n',
      proposed: 'b\n',
    });
    // The conversation went on in another workspace that has a Todo.md too.
    expect(store.proposedText('ws-b', 'Todo.md')).to.equal(null);
    const there = store.stageEdit({
      workspace: 'ws-b',
      turnId: 2,
      path: 'Todo.md',
      title: 'Todo',
      base: 'x\n',
      proposed: 'y\n',
    });
    expect(there.id).to.not.equal(here.id);
    expect(store.proposedText(WS, 'Todo.md')).to.equal('b\n');
  });

  it('lets a change be claimed once', () => {
    const store = createChangeStore();
    const change = store.stage({
      kind: 'journal',
      workspace: WS,
      turnId: 1,
      text: 'Called the bank.',
    });
    expect(store.claim(change.id)?.id).to.equal(change.id);
    expect(store.claim(change.id)).to.equal(null);
    store.settle(change.id, { state: 'failed' });
    expect(store.claim(change.id)?.id).to.equal(change.id);
  });

  it('tells subscribers, and forgets everything on reset', () => {
    const store = createChangeStore();
    let calls = 0;
    const stop = store.subscribe(() => {
      calls += 1;
    });
    store.stage({ kind: 'task', workspace: WS, turnId: 1, title: 'Pay rent' });
    store.reset();
    stop();
    store.stage({ kind: 'task', workspace: WS, turnId: 1, title: 'unseen' });
    expect(calls).to.equal(2);
  });
});

describe('accepting a staged change', () => {
  let sequence = 0;

  async function setUp(files: Record<string, string>) {
    const v2 = new MemoryFileSystemProviderV2(`ask-changes-${++sequence}`, 'Ask');
    for (const [path, text] of Object.entries(files)) {
      await v2.writeFile(p(path), encode(text), { createParents: true });
    }
    const reports: string[] = [];
    const kept: string[] = [];
    const actions = createPageActions({
      gateway: createProviderTaskGateway({ v2 } as unknown as FileSystemProvider),
      storage: v2,
      kindFolders: () => [],
      documentPaths: () => [],
      today: () => '2026-12-03',
      now: () => new Date(2026, 11, 3, 9, 5),
      confirmDelete: async () => true,
      report: (kind, message) => reports.push(`${kind}: ${message}`),
      changed: () => undefined,
      openDocument: () => undefined,
      openFolder: () => undefined,
      keepVersion: async (_path, source) => {
        kept.push(source);
      },
    });
    const read = async (path: string) => {
      const file = await v2.readFile(p(path));
      return file ? decode(file.data) : null;
    };
    return { v2, actions, reports, kept, read, store: createChangeStore() };
  }

  it('writes an accepted edit and keeps the earlier text as a version', async () => {
    const { actions, kept, read, store } = await setUp({ 'Todo.md': TODO });
    const proposed = TODO.replace('[ ] call', '[x] call');
    const change = store.stageEdit({
      workspace: WS,
      turnId: 1,
      path: '/Todo.md',
      title: 'Todo',
      base: TODO,
      proposed,
    });
    await acceptStagedChange(store, change.id, { workspace: WS, runner: actions });
    expect(await read('/Todo.md')).to.equal(proposed);
    expect(kept).to.deep.equal([TODO]);
    expect(store.getSnapshot().changes[0]).to.include({
      state: 'accepted',
      resultPath: '/Todo.md',
      versionKept: true,
    });
  });

  it('keeps what the person typed elsewhere in the note since it was read', async () => {
    const { v2, actions, read, store } = await setUp({ 'Todo.md': TODO });
    const proposed = TODO.replace('[ ] call', '[x] call');
    const change = store.stageEdit({
      workspace: WS,
      turnId: 1,
      path: '/Todo.md',
      title: 'Todo',
      base: TODO,
      proposed,
    });
    const typed = `${TODO}\n- [ ] water the plants\n`;
    await v2.writeFile(p('/Todo.md'), encode(typed));
    await acceptStagedChange(store, change.id, { workspace: WS, runner: actions });
    const written = await read('/Todo.md');
    expect(written).to.contain('- [x] call the bank');
    expect(written).to.contain('- [ ] water the plants');
  });

  it('stops, writing nothing, when the person changed the same lines', async () => {
    const { v2, actions, kept, read, store } = await setUp({ 'Todo.md': TODO });
    const proposed = TODO.replace('- [ ] call the bank', '- [x] call the bank');
    const change = store.stageEdit({
      workspace: WS,
      turnId: 1,
      path: '/Todo.md',
      title: 'Todo',
      base: TODO,
      proposed,
    });
    const typed = TODO.replace('- [ ] call the bank', '- [ ] call the bank on Monday');
    await v2.writeFile(p('/Todo.md'), encode(typed));
    await acceptStagedChange(store, change.id, { workspace: WS, runner: actions });
    expect(await read('/Todo.md')).to.equal(typed);
    expect(kept).to.deep.equal([]);
    expect(store.getSnapshot().changes[0]?.state).to.equal('conflict');
  });

  it('creates a note in the folder asked for, never over an existing one', async () => {
    const { actions, read, store } = await setUp({ 'Projects/Garden.md': '# Garden\n' });
    const change = store.stage({
      kind: 'create-note',
      workspace: WS,
      turnId: 1,
      title: 'Garden',
      folder: '/Projects',
      markdown: '# Garden plan\n\nBeds first.',
    });
    await acceptStagedChange(store, change.id, { workspace: WS, runner: actions });
    const settled = store.getSnapshot().changes[0]!;
    expect(settled.state).to.equal('accepted');
    expect(settled.resultPath).to.equal('Projects/Garden (2).md');
    expect(await read('/Projects/Garden.md')).to.equal('# Garden\n');
    expect(await read('/Projects/Garden (2).md')).to.equal('# Garden plan\n\nBeds first.\n');
  });

  it('moves a note and reports where it landed', async () => {
    const { actions, read, store } = await setUp({ 'Inbox/Idea.md': '# Idea\n' });
    const change = store.stage({
      kind: 'move',
      workspace: WS,
      turnId: 1,
      path: '/Inbox/Idea.md',
      title: 'Idea',
      toFolder: '/Projects',
      mentions: 0,
    });
    await acceptStagedChange(store, change.id, { workspace: WS, runner: actions });
    expect(store.getSnapshot().changes[0]).to.include({
      state: 'accepted',
      resultPath: 'Projects/Idea.md',
    });
    expect(await read('/Inbox/Idea.md')).to.equal(null);
    expect(await read('/Projects/Idea.md')).to.equal('# Idea\n');
  });

  it('never writes a change into a workspace it was not proposed in', async () => {
    // Another workspace is open now, and it has a note at the same path.
    const { actions, kept, read, store } = await setUp({ 'Todo.md': TODO });
    const edit = store.stageEdit({
      workspace: 'ws-elsewhere',
      turnId: 1,
      path: '/Todo.md',
      title: 'Todo',
      base: TODO,
      proposed: TODO.replace('[ ] call', '[x] call'),
    });
    const task = store.stage({
      kind: 'task',
      workspace: 'ws-elsewhere',
      turnId: 1,
      title: 'Pay rent',
    });
    await acceptStagedChange(store, edit.id, { workspace: WS, runner: actions });
    await acceptStagedChange(store, task.id, { workspace: WS, runner: actions });
    expect(await read('/Todo.md')).to.equal(TODO);
    expect(kept).to.deep.equal([]);
    expect(await read('/Tasks/Active/Pay rent.md')).to.equal(null);
    // Still waiting, for when its own workspace is open again.
    expect(store.getSnapshot().changes.map((change) => change.state)).to.deep.equal([
      'pending',
      'pending',
    ]);
  });

  it('marks a change failed when the write cannot happen', async () => {
    const { actions, reports, store } = await setUp({});
    const change = store.stageEdit({
      workspace: WS,
      turnId: 1,
      path: '/Gone.md',
      title: 'Gone',
      base: 'a',
      proposed: 'b',
    });
    await acceptStagedChange(store, change.id, { workspace: WS, runner: actions });
    expect(store.getSnapshot().changes[0]?.state).to.equal('failed');
    expect(reports.join(' ')).to.contain('Couldn');
  });
});
