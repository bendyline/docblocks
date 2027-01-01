import { expect } from 'chai';
import * as React from 'react';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { EditorProvider } from '@bendyline/squisq-editor-react';
import type {
  AiChatEvent,
  AiChatRequest,
  AiTurnHandlers,
  AiTurnRequest,
  AiTurnToolCall,
  DocBlocksHostAiAPI,
  WorkspacePassageReference,
} from '@bendyline/docblocks/host';

import { AiAskPanel, type AiAskPanelProps, type AskNotice } from '../src/Ai/AiAskPanel.js';
import type { AskChats } from '../src/Ai/AskChatList.js';
import type { ChangeRunner, StagedChange } from '@bendyline/docblocks-engine/ai/ask-changes';
import type { AskActions } from '@bendyline/docblocks-engine/ai/ask-proposals';
import type { AskWorkspace } from '@bendyline/docblocks-engine/ai/ask-workspace';
import type { ProposedAction } from '@bendyline/docblocks-engine/ai/chat-actions';
import {
  noteTitleFor,
  type WorkspaceAskSession,
} from '@bendyline/docblocks-engine/ai/workspace-ask';

(globalThis as typeof globalThis & { React: typeof React }).React = React;

const passage = {
  uri: 'knowledge://local/ws-1/garden/rose%20bed.md#line=3-9',
  title: 'Rose bed › Pests',
  text: 'Aphids cluster on new growth in May.',
};

function fakeAi(suggestions = '{"actions":[]}') {
  const requests: AiChatRequest[] = [];
  const ai = {
    chat(request: AiChatRequest, onEvent: (event: AiChatEvent) => void) {
      requests.push(request);
      if (request.responseFormat) {
        return {
          done: Promise.resolve({
            ok: true as const,
            value: { text: suggestions, model: 'm', finishReason: 'stop' as const, usage: null },
          }),
          cancel: () => undefined,
        };
      }
      onEvent({
        kind: 'knowledge',
        knowledge: {
          outcome: 'used',
          sources: [{ catalogId: 'ws-1', name: 'This workspace', titles: [passage.title] }],
          evidence: [
            { title: passage.title, catalogId: 'ws-1', text: passage.text, uri: passage.uri },
          ],
        },
      });
      onEvent({ kind: 'delta', text: 'Aphids arrive in May [1].' });
      return {
        done: Promise.resolve({
          ok: true as const,
          value: {
            text: 'Aphids arrive in May [1].',
            model: 'm',
            finishReason: 'stop' as const,
            usage: null,
          },
        }),
        cancel: () => undefined,
      };
    },
  } as unknown as Pick<DocBlocksHostAiAPI, 'chat' | 'checkFacts'>;
  return { ai, requests };
}

describe('AiAskPanel', () => {
  let host: HTMLDivElement;
  let root: Root;
  const holder: { current: WorkspaceAskSession | null } = { current: null };
  const opened: Array<{ reference: WorkspacePassageReference; passage: string }> = [];
  const saved: Array<{ title: string; markdown: string }> = [];

  beforeEach(() => {
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    holder.current = null;
    opened.length = 0;
    saved.length = 0;
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
  });

  async function mount(
    ai = fakeAi().ai,
    notice: AskNotice | null = null,
    actions?: AskActions,
    chats?: AskChats,
    more: Partial<AiAskPanelProps> = {},
  ) {
    await act(async () => {
      root.render(
        createElement(EditorProvider, {
          initialMarkdown: '# Journal\n',
          children: createElement(AiAskPanel, {
            sessionHolder: holder,
            ai,
            findPassages: async () => [passage],
            notice,
            coverage: null,
            onOpenNote: (reference, text) => opened.push({ reference, passage: text }),
            onSaveNote: async (title, markdownFor) => {
              saved.push({ title, markdown: markdownFor(`${title}.md`) });
            },
            onClose: () => undefined,
            ...(actions ? { actions } : {}),
            ...(chats ? { chats } : {}),
            ...more,
          }),
        }),
      );
    });
  }

  const button = (label: string) =>
    [...host.querySelectorAll('button')].find((candidate) => candidate.textContent === label);
  const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 0)));

  async function ask(question: string) {
    const field = host.querySelector<HTMLTextAreaElement>('.db-ai-ask-form textarea')!;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
      setter.call(field, question);
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => {
      host.querySelector<HTMLFormElement>('form')!.requestSubmit();
    });
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
  }

  it('offers setup and a manual route before input and recovers a failed question without native errors', async () => {
    let settings = 0;
    let manual = 0;
    let calls = 0;
    const access: NonNullable<AiAskPanelProps['access']> = {
      status: { kind: 'unavailable', reason: 'opt-out' },
      workspaceId: 'ws',
      workspaceName: 'School',
      allowed: true,
      note: null,
      chatFolder: 'Chats',
      openSettings: () => settings++,
      newDocument: () => manual++,
      current: () => true,
    };
    const ai = {
      ...fakeAi().ai,
      chat: () => {
        calls++;
        throw new Error('FoundationModels raw generation error');
      },
    };
    await mount(ai, null, undefined, undefined, { access });
    const field = () => host.querySelector<HTMLTextAreaElement>('.db-ai-ask-form textarea')!;
    expect(field().disabled).to.equal(true);
    await act(async () => {
      button('Open AI settings')!.click();
      button('Start a document')!.click();
    });
    expect([settings, manual, calls]).to.deep.equal([1, 1, 0]);
    const provider = { name: 'Gezel', version: null, mode: 'hosted' as const };
    const model = {
      id: 'm',
      label: 'Writer (26B-A3B, NVFP4)',
      isDefault: true,
      local: true,
      contextWindow: 4096,
    };
    const ready = { kind: 'ready' as const, provider, model, activeRequests: 0 };
    for (const availability of ['downloading', 'download-required', 'unavailable'] as const) {
      await mount(ai, null, undefined, undefined, {
        access: { ...access, status: { ...ready, model: { ...model, availability } } },
      });
      expect(field().disabled).to.equal(true);
      expect(button('Open AI settings')).not.to.equal(undefined);
    }
    expect(calls).to.equal(0);
    await mount(ai, { kind: 'not-ready', message: 'Search unavailable' }, undefined, undefined, {
      access: { ...access, status: ready },
    });
    expect(host.textContent)
      .to.contain('Local AI')
      .and.contain('· Writer')
      .and.contain('School / Chats')
      .and.not.contain('Gezel')
      .and.not.contain('26B-A3B');
    expect(field().disabled).to.equal(false);
    await ask('Make a lesson');
    expect(host.textContent).not.to.contain('FoundationModels');
    await act(async () => button('Edit and retry')!.click());
    expect(field().value).to.equal('Make a lesson');
    expect(calls).to.equal(1);
    await ask('Make a shorter lesson');
    await act(async () => button('Discard request')!.click());
    expect(host.textContent).not.to.contain('Make a shorter lesson');
    expect(calls).to.equal(2);
  });

  it('checks the edited body, saves only once, and reopens one item while skipping the other', async () => {
    const { ai } = fakeAi(
      JSON.stringify({
        actions: [
          { type: 'create_note', title: 'Lesson', markdown: 'Original handout.' },
          { type: 'create_task', title: 'Print copies' },
        ],
      }),
    );
    const checked: string[] = [];
    ai.checkFacts = async (request) => {
      checked.push(request.text);
      return { ok: true, value: { checked: 1, unsourced: [] } };
    };
    const writes: ProposedAction[] = [];
    const paths: string[] = [];
    await mount(ai, null, {
      run: async (action) => {
        writes.push(action);
        return { path: 'Lesson.md' };
      },
      open: (path) => paths.push(path),
    });
    await ask('Prepare a lesson');
    await act(async () => button('Suggest tasks and notes')!.click());
    await settle();
    expect(host.querySelector('.db-ask-draft-body')?.textContent).to.include('Original handout.');
    await act(async () => button('Edit draft')!.click());
    const body = host.querySelector<HTMLTextAreaElement>('.db-ai-proposal-preview textarea')!;
    expect(body.value).to.equal('Original handout.');
    const edit = async (text: string) =>
      act(async () => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(
          body,
          text,
        );
        body.dispatchEvent(new Event('input', { bubbles: true }));
      });
    await edit(' ');
    expect(button('Do all 2')?.disabled).to.equal(true);
    expect(button('Do it')?.disabled).to.equal(true);
    await edit('Print 12 copies.');
    await act(async () => new Promise((resolve) => setTimeout(resolve, 360)));
    expect(checked).to.include('# Lesson\nPrint 12 copies.');
    const save = button('Do it')!;
    await act(async () => {
      save.click();
      save.click();
    });
    await settle();
    await act(async () => button('Skip')!.click());
    await act(async () => button('Open')!.click());
    expect(paths).to.deep.equal(['Lesson.md']);
    expect(writes).to.deep.equal([
      { kind: 'create-note', title: 'Lesson', markdown: 'Print 12 copies.' },
    ]);
  });

  it('proposes a story without fact-checking it', async () => {
    const { ai } = fakeAi(
      JSON.stringify({
        actions: [
          {
            type: 'create_note',
            title: 'Day 1: Rudolph',
            markdown: 'Rudolph was born in 1939.',
          },
        ],
      }),
    );
    const checked: string[] = [];
    ai.checkFacts = async (request) => {
      checked.push(request.text);
      return { ok: true, value: { checked: 1, unsourced: [] } };
    };
    await mount(ai, null, { run: async () => ({ path: 'Rudolph.md' }), open: () => undefined });
    await ask('Write a bedtime story for each of the 12 days');
    await act(async () => button('Suggest tasks and notes')!.click());
    await settle();
    await act(async () => new Promise((resolve) => setTimeout(resolve, 360)));
    expect(host.querySelector('.db-ask-draft-body')?.textContent).to.include('Rudolph');
    expect(checked).to.deep.equal([]);
    const preview = host.querySelector('.db-ai-proposal-preview')?.textContent ?? '';
    expect(preview).to.not.include('Checking draft');
    expect(preview).to.not.include('Automatic checks are unavailable');
  });

  it('answers from the notes and opens the one a citation names', async () => {
    const { ai, requests } = fakeAi();
    await mount(ai);
    await ask('When do aphids come?');
    expect(requests[0]?.workspacePassages).to.deep.equal([passage]);
    expect(host.querySelector('.db-ai-ask-question')?.textContent).to.equal('When do aphids come?');
    expect(host.querySelector('.db-ai-ask-answer')?.textContent).to.equal('Aphids arrive in May1.');
    const cite = host.querySelector<HTMLButtonElement>('button.db-ai-ask-cite');
    expect(cite?.getAttribute('aria-label')).to.equal('Source 1: Rose bed › Pests. Open the note.');
    await act(async () => cite?.click());
    expect(opened).to.deep.equal([
      {
        reference: { catalogId: 'ws-1', path: 'garden/rose bed.md', lineStart: 3, lineEnd: 9 },
        passage: passage.text,
      },
    ]);
  });

  it('saves an answer as a note whose footnote links the cited note', async () => {
    await mount();
    await ask('When do aphids come?');
    const save = [...host.querySelectorAll('button')].find(
      (button) => button.textContent === 'Save as note',
    );
    await act(async () => save?.click());
    expect(saved).to.deep.equal([
      {
        title: 'When do aphids come',
        markdown:
          '# When do aphids come\n\nAphids arrive in May[^source-1].\n\n' +
          '[^source-1]: [Rose bed › Pests](garden/rose%20bed.md), a note in this workspace.\n',
      },
    ]);
  });

  it('keeps the conversation when the panel remounts with the editor', async () => {
    await mount();
    await ask('When do aphids come?');
    await act(async () => root.render(createElement('div')));
    await mount();
    expect(host.querySelector('.db-ai-ask-question')?.textContent).to.equal('When do aphids come?');
  });

  it('explains why answers do not draw on notes, and chats all the same', async () => {
    let allowed = 0;
    const { ai, requests } = fakeAi();
    await mount(ai, { kind: 'semantic-off', onAllow: () => (allowed += 1) });
    expect(host.querySelector('.db-ai-ask-notice')?.textContent).to.contain(
      'search by meaning is off',
    );
    expect(host.querySelector('textarea')?.disabled).to.equal(false);
    const allow = [...host.querySelectorAll('button')].find(
      (button) => button.textContent === 'Turn on search by meaning',
    );
    await act(async () => allow?.click());
    expect(allowed).to.equal(1);
    await ask('hi');
    expect(requests).to.have.length(1);
    expect(host.querySelector('.db-ai-ask-answer')).to.not.equal(null);
  });

  it('lists saved chats behind the Chats button, and opens, renames and deletes them', async () => {
    const calls: string[] = [];
    const chats: AskChats = {
      items: [
        { path: 'Chats/Aphids.md' as never, title: 'Aphids', lastModified: '2026-11-24T10:00:00Z' },
      ],
      workspaceId: 'w',
      onOpen: (path) => calls.push(`open ${path}`),
      onRename: async (path, title) => {
        calls.push(`rename ${path} ${title}`);
        return true;
      },
      onDelete: (path) => calls.push(`delete ${path}`),
    };
    await mount(fakeAi().ai, null, undefined, chats);
    expect(host.querySelector('.db-ai-ask-chats')).to.equal(null);
    await act(async () => button('Chats')?.click());
    expect(host.querySelector('.db-ai-ask-chat-title')?.textContent).to.equal('Aphids');
    await act(async () =>
      host.querySelector<HTMLButtonElement>('[aria-label="Delete Aphids"]')!.click(),
    );
    await act(async () =>
      host.querySelector<HTMLButtonElement>('[aria-label="Rename Aphids"]')!.click(),
    );
    const field = host.querySelector<HTMLInputElement>('.db-ai-ask-chat-rename input')!;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      setter.call(field, 'Garden pests');
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => field.form!.requestSubmit());
    await act(async () => host.querySelector<HTMLButtonElement>('.db-ai-ask-chat-open')!.click());
    expect(calls).to.deep.equal([
      'delete Chats/Aphids.md',
      'rename Chats/Aphids.md Garden pests',
      'open Chats/Aphids.md',
    ]);
    // Opening one returns to the conversation.
    expect(host.querySelector('.db-ai-ask-chats')).to.equal(null);
  });

  it('suggests tasks after an answer and does each only once confirmed', async () => {
    const { ai, requests } = fakeAi(
      JSON.stringify({
        actions: [
          { type: 'create_task', title: 'Spray the roses', due: '2026-05-01' },
          { type: 'append_to_document', path: 'garden/rose bed.md', markdown: 'Sprayed.' },
        ],
      }),
    );
    const run: ProposedAction[] = [];
    const openedPaths: string[] = [];
    await mount(ai, null, {
      run: async (action) => {
        run.push(action);
        return { path: 'Tasks/Active/Spray the roses.md' };
      },
      open: (path) => openedPaths.push(path),
    });
    await ask('When do aphids come?');
    await act(async () => button('Suggest tasks and notes')?.click());
    await settle();
    // A suggestion never changes an existing note, so only the task is offered; nothing has run yet.
    expect(requests[1]?.responseFormat?.name).to.equal('docblocks_actions');
    const cards = host.querySelectorAll('.db-ai-proposal');
    expect(
      [...cards].map((card) => card.querySelector('.db-ai-proposal-what')?.textContent),
    ).to.deep.equal(['New task “Spray the roses”, due 2026-05-01']);
    expect(run).to.deep.equal([]);
    await act(async () => button('Do it')?.click());
    await settle();
    expect(run).to.deep.equal([
      { kind: 'create-task', title: 'Spray the roses', due: '2026-05-01' },
    ]);
    expect(host.querySelector('.db-ai-proposal')?.getAttribute('data-state')).to.equal('done');
    await act(async () => button('Open')?.click());
    expect(openedPaths).to.deep.equal(['Tasks/Active/Spray the roses.md']);
  });

  it('offers no suggestions where the shell cannot carry them out', async () => {
    await mount();
    await ask('When do aphids come?');
    expect(button('Suggest tasks and notes')).to.equal(undefined);
  });

  describe('where the model can work in the workspace', () => {
    const TODO = '# Gezel Todo\n\n- [ ] Format search results\n- [ ] Rename files\n';
    const workspace: AskWorkspace = {
      catalogId: 'ws-open',
      notes: () => [
        { path: 'Gezel Todo.md', title: 'Gezel Todo', modified: '2026-12-01T10:00:00Z', words: 9 },
      ],
      folders: () => [],
      read: async () => TODO,
      findByWords: async () => [],
      tasks: () => null,
      mentions: async () => 0,
    };
    const call = (
      ordinal: number,
      name: string,
      args: Record<string, unknown>,
    ): AiTurnToolCall => ({
      callId: `t-${ordinal}`,
      name,
      arguments: args,
      ordinal,
      budgetCharacters: 8_000,
      contextWindow: 16_384,
      onCancel: () => undefined,
    });

    /** A host whose model reads the todo list, proposes ticking one item, and says so. */
    function toolAi() {
      const { ai, requests } = fakeAi();
      const turns: AiTurnRequest[] = [];
      const runTurn = (request: AiTurnRequest, handlers: AiTurnHandlers) => {
        turns.push(request);
        const done = (async () => {
          await handlers.onToolCall(call(1, 'read_note', { path: 'Gezel Todo' }));
          await handlers.onToolCall(
            call(2, 'edit_note', {
              path: 'Gezel Todo',
              edits: [
                { find: '- [ ] Format search results', replace: '- [x] Format search results' },
              ],
            }),
          );
          const text = 'I proposed ticking the first item [1].';
          handlers.onEvent({ kind: 'delta', text });
          const completion = {
            text,
            model: 'm',
            finishReason: 'stop' as const,
            usage: null,
            append: [
              { role: 'user' as const, content: request.input },
              { role: 'assistant' as const, content: text },
            ],
            complete: true,
          };
          handlers.onEvent({ kind: 'done', completion });
          return { ok: true as const, value: completion };
        })();
        return { done, cancel: () => undefined };
      };
      return {
        ai,
        requests,
        turns,
        runTurn: runTurn as NonNullable<DocBlocksHostAiAPI['runTurn']>,
      };
    }

    function runner() {
      const edits: Array<{ path: string; written: string }> = [];
      const changeRunner = {
        editDocument: async (
          path: string,
          change: (source: string) => string | Promise<string>,
        ) => {
          edits.push({ path, written: await change(TODO) });
          return { versionKept: true };
        },
      } as unknown as ChangeRunner;
      return { edits, changeRunner };
    }

    it('shows what it read, and a proposed edit as one diff that Accept writes', async () => {
      const { ai, requests, turns, runTurn } = toolAi();
      const { edits, changeRunner } = runner();
      const accepted: StagedChange[] = [];
      const openedPaths: string[] = [];
      await mount(ai, null, { run: async () => null, open: () => undefined }, undefined, {
        tools: {
          ai: { runTurn },
          workspace: () => workspace,
          context: () => ({ today: '2026-12-03', openNote: 'Gezel Todo.md' }),
        },
        changeTarget: { workspace: 'ws-open', runner: changeRunner },
        onOpenPath: (path) => openedPaths.push(path),
        onChangeAccepted: (change) => accepted.push(change),
      });
      await ask('Tick off formatting on my Gezel todo list');
      await settle();

      // The model looked for itself: no passages were searched for and no plain chat was sent.
      expect(requests).to.have.length(0);
      expect(turns[0]?.context).to.contain('Gezel Todo.md');
      expect(host.querySelector('.db-ai-ask-steps summary')?.textContent).to.equal('Read 1 note');
      expect(
        [...host.querySelectorAll('.db-ai-ask-steps li')].map((step) => step.textContent),
      ).to.deep.equal(['Read Gezel Todo', 'Proposed a change']);
      expect(host.querySelector('.db-ai-ask-answer')?.textContent).to.contain('I proposed ticking');

      // One card for the note, with what goes out and what comes in. Nothing is written yet.
      const cards = host.querySelectorAll('.db-ai-proposal');
      expect(cards).to.have.length(1);
      expect(cards[0]?.querySelector('.db-ai-proposal-what')?.textContent).to.equal(
        'Change “Gezel Todo”',
      );
      const rows = [...host.querySelectorAll('.db-ai-diff-row')].map(
        (row) => `${row.getAttribute('data-kind')}:${row.querySelector('mark')?.textContent ?? ''}`,
      );
      expect(rows).to.include('removed: ');
      expect(rows).to.include('added:x');
      expect(edits).to.deep.equal([]);
      // A turn with tools proposes for itself; the after-the-fact suggestions are not offered.
      expect(button('Suggest tasks and notes')).to.equal(undefined);

      await act(async () => button('Accept')?.click());
      await settle();
      expect(edits).to.deep.equal([
        { path: 'Gezel Todo.md', written: TODO.replace('[ ] Format', '[x] Format') },
      ]);
      expect(cards[0]?.getAttribute('data-state')).to.equal('accepted');
      expect(host.querySelector('.db-ai-proposal')?.textContent).to.contain(
        'The earlier text is kept in Versions.',
      );
      expect(accepted.map((change) => change.kind)).to.deep.equal(['edit']);
      await act(async () => button('Open')?.click());
      expect(openedPaths).to.deep.equal(['Gezel Todo.md']);
    });

    it('lets a proposal be discarded, and writes nothing', async () => {
      const { ai, runTurn } = toolAi();
      const { edits, changeRunner } = runner();
      await mount(ai, null, undefined, undefined, {
        tools: { ai: { runTurn }, workspace: () => workspace, context: () => ({ today: 'd' }) },
        changeTarget: { workspace: 'ws-open', runner: changeRunner },
      });
      await ask('Tick off formatting');
      await settle();
      await act(async () => button('Discard')?.click());
      expect(host.querySelector('.db-ai-proposal')?.getAttribute('data-state')).to.equal('skipped');
      expect(button('Accept')).to.equal(undefined);
      expect(edits).to.deep.equal([]);
    });

    it('will not accept a proposal into another workspace', async () => {
      const { ai, runTurn } = toolAi();
      const { edits, changeRunner } = runner();
      await mount(ai, null, undefined, undefined, {
        tools: { ai: { runTurn }, workspace: () => workspace, context: () => ({ today: 'd' }) },
        // The person opened another workspace after the answer.
        changeTarget: { workspace: 'ws-other', runner: changeRunner },
      });
      await ask('Tick off formatting');
      await settle();
      expect(button('Accept')).to.equal(undefined);
      expect(host.querySelector('.db-ai-proposal')?.textContent).to.contain(
        'Proposed in another workspace',
      );
      expect(edits).to.deep.equal([]);
    });

    describe('in the open workspace', () => {
      const model = {
        id: 'm',
        label: 'Writer',
        isDefault: true,
        local: true,
        contextWindow: 16_384,
      };
      const provider = { name: 'Gezel', version: null, mode: 'hosted' as const };
      const access = (
        more: Partial<NonNullable<AiAskPanelProps['access']>> = {},
      ): NonNullable<AiAskPanelProps['access']> => ({
        status: { kind: 'ready', provider, model, activeRequests: 0 },
        workspaceId: 'ws',
        workspaceName: 'School',
        chatFolder: 'Chats',
        openSettings: () => undefined,
        current: () => true,
        ...more,
      });
      const reopen = (workspaceId: string) =>
        act(async () =>
          holder.current!.restore(
            [
              {
                id: 1,
                question: 'Can you make a note on the history of cars?',
                answer:
                  'I proposed “History of Automobiles”.\n\nAccepted: created [History of Automobiles](../Unfiled/History%20of%20Automobiles.md).',
                status: 'done',
                truncated: false,
                knowledge: null,
                facts: null,
                error: null,
              },
            ],
            { workspaceId, path: 'Chats/Cars.md' },
          ),
        );

      it('always works in the workspace, for AI on this device or elsewhere, with no choice of sources', async () => {
        for (const local of [true, false]) {
          const { ai, requests, turns, runTurn } = toolAi();
          await mount(ai, null, undefined, undefined, {
            access: access({
              status: { kind: 'ready', provider, model: { ...model, local }, activeRequests: 0 },
            }),
            tools: {
              ai: { runTurn },
              workspace: () => workspace,
              context: () => ({ today: 'd', openNote: 'Gezel Todo.md' }),
            },
          });
          expect(host.querySelector('select')).to.equal(null);
          const header = host.querySelector('.db-ask-access')?.textContent ?? '';
          expect(header).to.contain('School · ');
          expect(header.includes('the notes it reads leave this device')).to.equal(!local);
          expect(host.textContent).to.contain('AI can search notes and read tasks');
          await ask('Tick off formatting');
          await settle();
          expect(requests).to.have.length(0);
          expect(turns).to.have.length(1);
          // The whole workspace's tools, told which note is open.
          expect(turns[0]?.tools.map((tool) => tool.name)).to.include.members([
            'search_notes',
            'read_note',
            'edit_note',
            'create_note',
          ]);
          expect(turns[0]?.context).to.equal(
            'Today is d.\nThe person has this note open: Gezel Todo.md',
          );
          await act(async () => button('New chat')!.click());
        }
      });

      it('waits while the workspace is prepared, and chats from passages where tools are not offered', async () => {
        const { ai, requests } = fakeAi();
        await mount(
          ai,
          { kind: 'not-ready', message: 'Preparing this workspace for Ask…', wait: true },
          undefined,
          undefined,
          { access: access() },
        );
        expect(host.querySelector('textarea')?.disabled).to.equal(true);
        await mount(ai, null, undefined, undefined, { access: access() });
        expect(host.textContent).to.contain('AI can use relevant passages');
        await ask('When do aphids come?');
        expect(requests[0]?.workspacePassages).to.deep.equal([passage]);
      });

      it('goes on from a reopened chat, so a follow-up knows the note it made', async () => {
        const { ai, turns, runTurn } = toolAi();
        await mount(ai, null, undefined, undefined, {
          access: access(),
          tools: { ai: { runTurn }, workspace: () => workspace, context: () => ({ today: 'd' }) },
        });
        await reopen('ws');
        expect(host.textContent).to.not.contain('Earlier messages won’t be sent');
        await ask('Keep working on it');
        await settle();
        expect(turns[0]?.history.map((message) => [message.role, message.content])).to.deep.equal([
          ['user', 'Can you make a note on the history of cars?'],
          [
            'assistant',
            'I proposed “History of Automobiles”.\n\nAccepted: created [History of Automobiles](../Unfiled/History%20of%20Automobiles.md).',
          ],
        ]);

        // A chat saved in another workspace stays out of this one's context.
        await act(async () => button('New chat')!.click());
        await reopen('elsewhere');
        expect(host.textContent).to.contain('Earlier messages won’t be sent');
        await ask('Keep working on it');
        await settle();
        expect(turns[1]?.history).to.deep.equal([]);
      });
    });
  });

  it('names a note for its question', () => {
    expect(noteTitleFor('  What eats aphids? / roses  ')).to.equal('What eats aphids roses');
    expect(noteTitleFor('???')).to.equal('Answer');
  });
});
