import { expect } from 'chai';
import type {
  AiTurnEvent,
  AiTurnHandlers,
  AiTurnRequest,
  AiTurnToolCallPayload,
  AiTurnToolResult,
} from '@bendyline/docblocks/host';
import { parseAiTurnRequest, parseWorkspacePassageUri } from '@bendyline/docblocks/host';

import { createChangeStore, type EditChange } from '@bendyline/docblocks-engine/ai/ask-changes';
import {
  ASK_TOOLS,
  createAskSources,
  createAskToolRunner,
  type AskStep,
} from '@bendyline/docblocks-engine/ai/ask-tools';
import {
  ASK_TURN_INSTRUCTIONS,
  askTurnContext,
  startAskTurn,
} from '@bendyline/docblocks-engine/ai/ask-turn';
import {
  findFolder,
  findNote,
  notesNamedIn,
  type AskHit,
  type AskWorkspace,
} from '@bendyline/docblocks-engine/ai/ask-workspace';

const TODO =
  '# Gezel Todo\n\n- [ ] Format search results\n- [x] Rename _files with the note\n- [ ] Format search results\n';

const NOTES: Record<string, string> = {
  'Gezel Todo.md': TODO,
  'Projects/Garden.md': '# Garden\n\nBuy compost. Call the landscaper about the beds.\n',
  'Projects/Trip notes.md': '# Seattle\n\nWe decided on the Panama Hotel.\n',
  'Archive/Garden.md': '# Garden 2024\n\nOld plan.\n',
};

function workspace(
  overrides: Partial<AskWorkspace> = {},
): AskWorkspace & { files: Record<string, string> } {
  const files = { ...NOTES };
  const hits = (query: string): AskHit[] =>
    Object.entries(files).flatMap(([path, source]) => {
      const lines = source.split('\n');
      const at = lines.findIndex((line) => line.toLowerCase().includes(query.toLowerCase()));
      return at < 0
        ? []
        : [
            {
              path,
              title: lines[0]!.replace(/^#\s*/u, ''),
              headings: [lines[0]!.replace(/^#\s*/u, '')],
              lineStart: at + 1,
              lineEnd: at + 1,
              snippet: lines[at]!,
            },
          ];
    });
  return {
    files,
    catalogId: 'ws-0123456789abcdef',
    notes: () =>
      Object.entries(files).map(([path, source]) => ({
        path,
        title: source.split('\n')[0]!.replace(/^#\s*/u, ''),
        modified: '2026-12-01T10:00:00.000Z',
        words: source.split(/\s+/u).length,
      })),
    folders: () => ['Projects', 'Archive', 'Projects/Ideas'],
    read: async (path) => files[path] ?? null,
    findByWords: async (query, limit) => hits(query).slice(0, limit),
    tasks: () => 'Today is Thursday 3 December 2026 (2026-12-03).\nOverdue:\n- Pay rent',
    mentions: async () => 2,
    ...overrides,
  };
}

function runner(space = workspace()) {
  const steps: AskStep[] = [];
  const changes = createChangeStore();
  const sources = createAskSources(space.catalogId);
  const run = createAskToolRunner({
    workspace: space,
    changes,
    turnId: 7,
    sources,
    onStep: (step) => steps.push(step),
  });
  const call = (name: string, args: Record<string, unknown>, budgetCharacters = 8_000) =>
    run({
      callId: `c-${name}`,
      name,
      arguments: args,
      ordinal: 1,
      budgetCharacters,
      contextWindow: 16_384,
    });
  return { call, steps, changes, sources, space };
}

describe('Ask tools: the roster', () => {
  it('is a roster the host accepts, with names Gezel does not reserve', () => {
    const request = { instructions: 'x', history: [], input: 'hi', tools: ASK_TOOLS };
    expect(parseAiTurnRequest(request)).to.not.equal(null);
    const reserved = [
      'read_file',
      'search',
      'list_tasks',
      'create_task',
      'write_file',
      'read_document',
    ];
    for (const tool of ASK_TOOLS) expect(reserved, tool.name).to.not.include(tool.name);
    expect(ASK_TOOLS.filter((tool) => tool.core).map((tool) => tool.name)).to.deep.equal([
      'read_note',
      'search_notes',
      'edit_note',
      'create_note',
      'add_task',
    ]);
  });
});

describe('Ask tools: finding what the model means', () => {
  const notes = workspace().notes();

  it('finds a note by path, file name, title or a close name', () => {
    expect(findNote(notes, '/Gezel Todo.md')).to.deep.include({ kind: 'found' });
    expect(findNote(notes, 'gezel todo')).to.deep.include({ kind: 'found' });
    expect(findNote(notes, 'Trip notes')).to.deep.include({ kind: 'found' });
    const seattle = findNote(notes, 'Seattle');
    expect(seattle.kind === 'found' && seattle.note.path).to.equal('Projects/Trip notes.md');
    expect(findNote(notes, 'Projects/Garden.md')).to.deep.include({ kind: 'found' });
  });

  it('finds a note named rightly under a folder the model guessed', () => {
    // Small models put a note beside the one that is open.
    const guessed = findNote(notes, 'Projects/Gezel Todo.md');
    expect(guessed.kind === 'found' && guessed.note.path).to.equal('Gezel Todo.md');
    // A name several notes share is still a choice to make, never a guess.
    const garden = findNote(notes, 'Journal/Garden.md');
    expect(garden.kind).to.equal('several');
    expect(findNote(notes, 'Projects/Budget 2031.md').kind).to.equal('none');
  });

  it('picks out the notes a message names, the most specific first', () => {
    const paths = (message: string) => notesNamedIn(message, notes).map((note) => note.path);
    expect(paths('What is still open on my Gezel Todo list?')).to.deep.equal(['Gezel Todo.md']);
    // By title or by file name, whatever the case, and a plural is the same word.
    expect(paths('summarise the trip note')).to.deep.equal(['Projects/Trip notes.md']);
    expect(paths('where did we stay in seattle')).to.deep.equal(['Projects/Trip notes.md']);
    // Every note a name fits is offered; the model chooses.
    expect(paths('Update the garden plan')).to.have.members([
      'Projects/Garden.md',
      'Archive/Garden.md',
    ]);
    expect(paths('hello there')).to.deep.equal([]);
    expect(paths('')).to.deep.equal([]);
  });

  it('does not take a short or filler word for the name of a note', () => {
    const odd = [
      { path: 'Me.md', title: 'Me', modified: '', words: 1 },
      { path: 'The.md', title: 'The', modified: '', words: 1 },
      { path: 'Q3 plan.md', title: 'Q3 plan', modified: '', words: 1 },
    ];
    expect(notesNamedIn('Tell me about the weather', odd)).to.deep.equal([]);
    expect(notesNamedIn('what is in the q3 plan', odd).map((note) => note.path)).to.deep.equal([
      'Q3 plan.md',
    ]);
  });

  it('offers the choices when a name fits several notes, and says when it fits none', () => {
    const several = findNote(notes, 'Garden');
    expect(several.kind).to.equal('several');
    expect(several.kind === 'several' && several.notes.map((note) => note.path)).to.have.members([
      'Projects/Garden.md',
      'Archive/Garden.md',
    ]);
    expect(findNote(notes, 'Budget 2031').kind).to.equal('none');
  });

  it('finds a folder by path or by its last name', () => {
    const folders = ['Projects', 'Archive', 'Projects/Ideas'];
    expect(findFolder(folders, '/Projects/')).to.equal('Projects');
    expect(findFolder(folders, 'ideas')).to.equal('Projects/Ideas');
    expect(findFolder(folders, 'Nowhere')).to.equal(null);
  });
});

describe('Ask tools: reading', () => {
  it('reads a note by name as numbered Markdown and records the source', async () => {
    const { call, steps, sources } = runner();
    const result = await call('read_note', { path: 'Gezel Todo' });
    expect(result.isError).to.equal(undefined);
    expect(result.text.startsWith('[1] Gezel Todo.md (5 lines)')).to.equal(true);
    expect(result.text).to.contain('3: - [ ] Format search results');
    expect(steps).to.deep.equal([
      {
        kind: 'read',
        path: 'Gezel Todo.md',
        title: 'Gezel Todo',
        lineStart: 1,
        lineEnd: 5,
        totalLines: 5,
      },
    ]);
    const [evidence] = sources.evidence();
    expect(evidence?.text).to.equal(TODO.trimEnd());
    expect(parseWorkspacePassageUri(evidence!.uri!)).to.deep.equal({
      catalogId: 'ws-0123456789abcdef',
      path: 'Gezel Todo.md',
      lineStart: 1,
      lineEnd: 5,
    });
  });

  it('reads a long note in parts within the room it is given', async () => {
    const long = Array.from({ length: 500 }, (_unused, index) => `- item ${index + 1}`).join('\n');
    const { call } = runner(workspace({ read: async () => long }));
    const first = await call('read_note', { path: 'Gezel Todo' }, 1_500);
    expect(first.text.length).to.be.at.most(1_500);
    const next = Number(/from_line=(\d+)/u.exec(first.text)?.[1]);
    expect(next).to.be.greaterThan(1);
    const second = await call('read_note', { path: 'Gezel Todo', from_line: next }, 1_500);
    expect(second.text).to.contain(`${next}: - item ${next}`);
    expect(second.text.startsWith('[2] ')).to.equal(true);
  });

  it('reads a page of a long note, not all the window would hold, unless lines are asked for', async () => {
    const long = Array.from(
      { length: 2_000 },
      (_unused, index) => `Paragraph ${index + 1}: the team reviews this policy every quarter.`,
    ).join('\n');
    const { call } = runner(workspace({ read: async () => long }));
    // A large window offers far more room than a first look at a note should take.
    const page = await call('read_note', { path: 'Gezel Todo' }, 80_000);
    expect(page.text.length).to.be.within(20_000, 24_000);
    expect(page.text).to.contain('or search_notes for what you are looking for');
    // Asked for by line, the model gets what it asked for, as far as the room allows.
    const asked = await call(
      'read_note',
      { path: 'Gezel Todo', from_line: 1, to_line: 900 },
      80_000,
    );
    expect(asked.text).to.contain('900: Paragraph 900');
  });

  it('tells the model how to recover when a name fits no note or several', async () => {
    const { call, steps } = runner();
    const none = await call('read_note', { path: 'Budget' });
    expect(none).to.deep.include({ isError: true });
    expect(none.text).to.contain('search_notes or list_notes');
    const several = await call('read_note', { path: 'Garden' });
    expect(several.text).to.contain('Projects/Garden.md');
    expect(several.text).to.contain('Archive/Garden.md');
    expect(steps.map((step) => step.kind)).to.deep.equal(['failed', 'failed']);
  });

  it('searches by words when meaning is not available, numbering each passage', async () => {
    const { call, steps, sources } = runner();
    const result = await call('search_notes', { query: 'landscaper' });
    expect(result.text).to.contain('[1] Projects/Garden.md (line 3, under Garden)');
    expect(result.text).to.contain('Call the landscaper');
    expect(steps).to.deep.equal([{ kind: 'search', query: 'landscaper', by: 'words', hits: 1 }]);
    expect(sources.evidence()).to.have.length(1);
  });

  it('falls back to words when a search by meaning finds nothing', async () => {
    const { call, steps } = runner(workspace({ findByMeaning: async () => [] }));
    const result = await call('search_notes', { query: 'Panama' });
    expect(result.text).to.contain('Projects/Trip notes.md');
    expect(steps[0]).to.deep.include({ by: 'words', hits: 1 });
    const none = await call('search_notes', { query: 'zeppelin' });
    expect(none.text).to.contain('No notes match');
    expect(none.isError).to.equal(undefined);
  });

  it('lists the top level, a folder, and the task facts', async () => {
    const { call } = runner();
    const top = await call('list_notes', {});
    expect(top.text).to.contain('Projects/  (2 notes)');
    expect(top.text).to.contain('Gezel Todo.md');
    const projects = await call('list_notes', { folder: 'projects' });
    expect(projects.text).to.contain('Projects/Trip notes.md');
    expect(projects.text).to.not.contain('Gezel Todo.md');
    expect((await call('list_notes', { folder: 'Nope' })).isError).to.equal(true);
    expect((await call('due_tasks', {})).text).to.contain('Pay rent');
  });
});

describe('Ask tools: proposing changes', () => {
  it('stages an edit without writing, and shows the note with it applied', async () => {
    const { call, changes, space, steps } = runner();
    const result = await call('edit_note', {
      path: 'Gezel Todo.md',
      edits: [
        {
          find: '- [x] Rename _files with the note',
          replace: '- [x] Rename `_files` with the note',
        },
      ],
    });
    expect(result.isError).to.equal(undefined);
    expect(result.text).to.contain('Proposed a change to Gezel Todo.md: 1 line added, 1 removed.');
    expect(result.text).to.contain('Nothing is changed until the person accepts it');
    expect(space.files['Gezel Todo.md']).to.equal(TODO);
    const [change] = changes.getSnapshot().changes as EditChange[];
    expect(change).to.include({
      kind: 'edit',
      path: 'Gezel Todo.md',
      turnId: 7,
      state: 'pending',
      base: TODO,
    });
    expect(change!.proposed).to.contain('`_files`');
    expect(steps.at(-1)).to.deep.equal({ kind: 'staged', changeId: change!.id });
    const reread = await call('read_note', { path: 'Gezel Todo.md' });
    expect(reread.text).to.contain('`_files`');
    expect(reread.text).to.contain('not accepted yet');
  });

  it('folds a second edit into the first, so the note has one change', async () => {
    const { call, changes } = runner();
    await call('edit_note', {
      path: 'Gezel Todo.md',
      edits: [{ find: '# Gezel Todo', replace: '# Gezel' }],
    });
    await call('edit_note', {
      path: 'Gezel Todo.md',
      edits: [{ find: '# Gezel\n', replace: '# Gezel tasks\n' }],
    });
    const [change, ...rest] = changes.getSnapshot().changes as EditChange[];
    expect(rest).to.have.length(0);
    expect(change!.base).to.equal(TODO);
    expect(change!.proposed.startsWith('# Gezel tasks\n')).to.equal(true);
  });

  it('sends back a misquoted or ambiguous edit as something the model can fix', async () => {
    const { call, changes } = runner();
    const twice = await call('edit_note', {
      path: 'Gezel Todo.md',
      edits: [{ find: '- [ ] Format search results', replace: 'x' }],
    });
    expect(twice.isError).to.equal(true);
    expect(twice.text).to.contain('appears 2 times');
    const missing = await call('edit_note', {
      path: 'Gezel Todo.md',
      edits: [{ find: 'nope', replace: 'x' }],
    });
    expect(missing.text).to.contain('no text matching');
    expect(changes.getSnapshot().changes).to.have.length(0);
  });

  it('stages a rewrite as an edit of the same note', async () => {
    const { call, changes } = runner();
    const rewritten =
      '# Gezel Todo\n\n## Open\n- [ ] Format search results\n\n## Done\n- [x] Rename _files with the note';
    const result = await call('replace_note', { path: 'Gezel Todo', markdown: rewritten });
    expect(result.isError).to.equal(undefined);
    const [change] = changes.getSnapshot().changes as EditChange[];
    expect(change).to.include({ kind: 'edit', base: TODO, proposed: `${rewritten}\n` });
    expect((await call('replace_note', { path: 'Gezel Todo', markdown: '  ' })).isError).to.equal(
      true,
    );
  });

  it('stages a new note, a move, a task and a journal line', async () => {
    const { call, changes } = runner();
    await call('create_note', {
      title: 'Garden plan',
      markdown: '# Plan\n\nBeds first.',
      folder: 'Projects',
    });
    await call('move_note', { path: 'Gezel Todo', to_folder: 'archive' });
    await call('add_task', { title: 'Call the landscaper', due: '2026-12-10', category: 'Garden' });
    await call('add_journal_entry', { text: 'Reviewed   the\ngarden plan.' });
    const staged = changes.getSnapshot().changes;
    // Each belongs to the workspace the model was working in.
    expect(new Set(staged.map((change) => change.workspace))).to.deep.equal(
      new Set(['ws-0123456789abcdef']),
    );
    expect(
      staged.map(({ id: _id, state: _state, workspace: _workspace, ...rest }) => rest),
    ).to.deep.equal([
      {
        kind: 'create-note',
        turnId: 7,
        title: 'Garden plan',
        folder: 'Projects',
        markdown: '# Plan\n\nBeds first.',
      },
      {
        kind: 'move',
        turnId: 7,
        path: 'Gezel Todo.md',
        title: 'Gezel Todo',
        toFolder: 'Archive',
        mentions: 2,
      },
      {
        kind: 'task',
        turnId: 7,
        title: 'Call the landscaper',
        due: '2026-12-10',
        category: 'Garden',
      },
      { kind: 'journal', turnId: 7, text: 'Reviewed the garden plan.' },
    ]);
  });

  it('refuses a folder that does not exist, a malformed due date and an unknown tool', async () => {
    const { call, changes } = runner();
    expect(
      (await call('create_note', { title: 'x', markdown: 'y', folder: 'Nope' })).text,
    ).to.contain('There is no folder "Nope"');
    expect((await call('move_note', { path: 'Gezel Todo', to_folder: 'Nope' })).isError).to.equal(
      true,
    );
    expect((await call('add_task', { title: 'x', due: 'next Tuesday' })).text).to.contain(
      'YYYY-MM-DD',
    );
    expect((await call('delete_note', { path: 'Gezel Todo' })).isError).to.equal(true);
    expect(changes.getSnapshot().changes).to.have.length(0);
  });
});

describe('an Ask turn', () => {
  function fakeAi(
    script: (handlers: AiTurnHandlers, request: AiTurnRequest) => Promise<AiTurnEvent>,
  ) {
    const requests: AiTurnRequest[] = [];
    let cancelled = 0;
    return {
      requests,
      get cancelled() {
        return cancelled;
      },
      runTurn(request: AiTurnRequest, handlers: AiTurnHandlers) {
        requests.push(request);
        const done = script(handlers, request).then((last) => {
          handlers.onEvent(last);
          return last.kind === 'done'
            ? ({ ok: true, value: last.completion } as const)
            : ({
                ok: false,
                error: (last as Extract<AiTurnEvent, { kind: 'error' }>).error,
              } as const);
        });
        return { done, cancel: () => void (cancelled += 1) };
      },
    };
  }

  const toolCall = (
    name: string,
    args: Record<string, unknown>,
  ): AiTurnToolCallPayload & { onCancel(): void } => ({
    callId: `c-${name}`,
    name,
    arguments: args,
    ordinal: 1,
    budgetCharacters: 8_000,
    contextWindow: 16_384,
    onCancel: () => undefined,
  });

  const completion = (text: string) => ({
    text,
    model: 'llama-cpp:fixture',
    finishReason: 'stop' as const,
    usage: null,
    append: [
      { role: 'user' as const, content: 'What is on my Gezel todo list?' },
      { role: 'assistant' as const, content: text },
    ],
    complete: true,
  });

  it('gives the model the tools, runs its calls, and reports steps, sources and the answer', async () => {
    const results: AiTurnToolResult[] = [];
    const ai = fakeAi(async (handlers) => {
      handlers.onEvent({
        kind: 'started',
        contextWindow: 16_384,
        maxOutputTokens: null,
        toolListing: 'full',
        history: { kept: 0, trimmed: 2, condensed: 0 },
      });
      results.push(await handlers.onToolCall(toolCall('read_note', { path: 'Gezel Todo' })));
      handlers.onEvent({ kind: 'delta', text: 'Two items are open [1].' });
      return { kind: 'done', completion: completion('Two items are open [1].') };
    });
    const updates: string[] = [];
    const changes = createChangeStore();
    const turn = startAskTurn({
      ai,
      workspace: workspace(),
      changes,
      turnId: 1,
      question: 'What is on my Gezel todo list?',
      history: [],
      context: askTurnContext({
        today: 'Thursday 3 December 2026 (2026-12-03)',
        openNote: 'Gezel Todo.md',
      }),
      conversationId: 'chat-0001-abcd',
      onUpdate: (update) => updates.push(update.kind),
    });
    const result = await turn.done;

    expect(ai.requests[0]).to.deep.include({
      instructions: ASK_TURN_INSTRUCTIONS,
      input: 'What is on my Gezel todo list?',
      // The note the message names goes with it, so the model need not guess where to look.
      context:
        'Today is Thursday 3 December 2026 (2026-12-03).\nThe person has this note open: Gezel Todo.md\nNotes this message names: Gezel Todo.md',
      conversationId: 'chat-0001-abcd',
    });
    expect(ai.requests[0]!.tools).to.equal(ASK_TOOLS);
    expect(results[0]!.text).to.contain('3: - [ ] Format search results');
    expect(updates).to.deep.equal(['started', 'step', 'delta']);
    expect(result.kind).to.equal('done');
    if (result.kind !== 'done') return;
    expect(result.completion.text).to.equal('Two items are open [1].');
    expect(result.steps.map((step) => step.kind)).to.deep.equal(['read']);
    expect(result.knowledge).to.deep.include({ outcome: 'used' });
    expect(result.knowledge?.outcome === 'used' && result.knowledge.evidence[0]?.title).to.equal(
      'Gezel Todo',
    );
  });

  it('answers a greeting with no sources and no steps', async () => {
    const ai = fakeAi(async () => ({ kind: 'done', completion: completion('Hello!') }));
    const turn = startAskTurn({
      ai,
      workspace: workspace(),
      changes: createChangeStore(),
      turnId: 1,
      question: 'hey there',
      history: [],
      onUpdate: () => undefined,
    });
    const result = await turn.done;
    expect(result).to.deep.include({ kind: 'done', knowledge: null });
    expect(result.steps).to.deep.equal([]);
  });

  it('keeps what a failed turn had done, and passes a stop through', async () => {
    const ai = fakeAi(async (handlers) => {
      await handlers.onToolCall(toolCall('search_notes', { query: 'compost' }));
      return {
        kind: 'error',
        error: { code: 'timeout', message: 'Gezel stopped responding.' },
        append: [{ role: 'user', content: 'Find compost.' }],
      };
    });
    const turn = startAskTurn({
      ai,
      workspace: workspace(),
      changes: createChangeStore(),
      turnId: 1,
      question: 'Find compost.',
      history: [],
      onUpdate: () => undefined,
    });
    turn.cancel();
    const result = await turn.done;
    expect(ai.cancelled).to.equal(1);
    expect(result.kind).to.equal('error');
    if (result.kind !== 'error') return;
    expect(result.error.code).to.equal('timeout');
    expect(result.append).to.deep.equal([{ role: 'user', content: 'Find compost.' }]);
    expect(result.steps.map((step) => step.kind)).to.deep.equal(['search']);
    expect(result.knowledge).to.not.equal(null);
  });
});
