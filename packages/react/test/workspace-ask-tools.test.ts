import { expect } from 'chai';
import type {
  AiChatEvent,
  AiChatRequest,
  AiTurnEvent,
  AiTurnHandlers,
  AiTurnMessage,
  AiTurnRequest,
  DocBlocksHostAiAPI,
} from '@bendyline/docblocks/host';

import type { AskWorkspace } from '../src/Ai/ask-workspace.js';
import {
  createWorkspaceAskSession,
  type AskChat,
  type AskTools,
  type AskTurn,
} from '../src/Ai/workspace-ask.js';

const NOTE = '# Gezel Todo\n\n- [ ] Format search results\n- [x] Rename files\n';

const workspace: AskWorkspace = {
  catalogId: 'ws-0123456789abcdef',
  notes: () => [
    { path: 'Gezel Todo.md', title: 'Gezel Todo', modified: '2026-12-01T10:00:00.000Z', words: 9 },
  ],
  folders: () => [],
  read: async () => NOTE,
  findByWords: async () => [],
  tasks: () => null,
  mentions: async () => 0,
};

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

/** A host that runs each tool turn from a script, and plain chats with a fixed reply. */
function host(script: (handlers: AiTurnHandlers, request: AiTurnRequest) => Promise<AiTurnEvent>) {
  const turns: AiTurnRequest[] = [];
  const chats: AiChatRequest[] = [];
  let cancels = 0;
  let stop: () => void = () => undefined;
  const ai = {
    chat(request: AiChatRequest, onEvent: (event: AiChatEvent) => void) {
      chats.push(request);
      onEvent({ kind: 'delta', text: 'A plain reply.' });
      return {
        done: Promise.resolve({
          ok: true as const,
          value: {
            text: 'A plain reply.',
            model: 'm',
            finishReason: 'stop' as const,
            usage: null,
          },
        }),
        cancel: () => undefined,
      };
    },
    runTurn(request: AiTurnRequest, handlers: AiTurnHandlers) {
      turns.push(request);
      const stopped = new Promise<AiTurnEvent>((resolve) => {
        stop = () =>
          resolve({
            kind: 'done',
            completion: {
              text: '',
              model: 'm',
              finishReason: 'cancelled',
              usage: null,
              append: [{ role: 'user', content: request.input }],
              complete: false,
            },
          });
      });
      const done = Promise.race([script(handlers, request), stopped]).then((last) => {
        handlers.onEvent(last);
        return last.kind === 'done'
          ? ({ ok: true, value: last.completion } as const)
          : ({
              ok: false,
              error: (last as Extract<AiTurnEvent, { kind: 'error' }>).error,
            } as const);
      });
      return {
        done,
        cancel: () => {
          cancels += 1;
          stop();
        },
      };
    },
  } as unknown as Pick<DocBlocksHostAiAPI, 'chat' | 'checkFacts'> & {
    runTurn: NonNullable<DocBlocksHostAiAPI['runTurn']>;
  };
  return {
    ai,
    turns,
    chats,
    get cancels() {
      return cancels;
    },
  };
}

const done = (
  question: string,
  text: string,
  extra: readonly AiTurnMessage[] = [],
): AiTurnEvent => ({
  kind: 'done',
  completion: {
    text,
    model: 'm',
    finishReason: 'stop',
    usage: null,
    append: [{ role: 'user', content: question }, ...extra, { role: 'assistant', content: text }],
    complete: true,
  },
});

const readCall = {
  callId: 't-1',
  name: 'read_note',
  arguments: { path: 'Gezel Todo' },
  ordinal: 1,
  budgetCharacters: 8_000,
  contextWindow: 16_384,
  onCancel: () => undefined,
};

function tools(ai: AskTools['ai'], offered: AskWorkspace | null = workspace): AskTools {
  return { ai, workspace: () => offered, context: () => ({ today: '2026-12-03' }) };
}

describe('Ask with tools', () => {
  it('lets the model read the workspace, and shows what it did and what it read', async () => {
    const { ai, turns, chats } = host(async (handlers, request) => {
      const read = await handlers.onToolCall(readCall);
      expect(read.text).to.contain('3: - [ ] Format search results');
      handlers.onEvent({ kind: 'delta', text: 'One item is open [1].' });
      return done(request.input, 'One item is open [1].');
    });
    const saved: AskTurn[] = [];
    const session = createWorkspaceAskSession();
    session.configure({
      ai,
      findPassages: async () => {
        throw new Error('a turn with tools does not search first');
      },
      tools: tools(ai),
      save: async (turn) => {
        saved.push(turn);
        return null;
      },
    });
    await session.ask('What is on my Gezel todo list?');
    await settle();

    expect(chats).to.have.length(0);
    expect(turns[0]).to.deep.include({
      input: 'What is on my Gezel todo list?',
      context: 'Today is 2026-12-03.\nNotes this message names: Gezel Todo.md',
      history: [],
    });
    expect(turns[0]!.conversationId).to.match(/^[A-Za-z0-9_-]{8,128}$/u);
    const [turn] = session.getSnapshot().turns;
    expect(turn).to.deep.include({ status: 'done', answer: 'One item is open [1].' });
    expect(turn!.steps).to.deep.equal([
      {
        kind: 'read',
        path: 'Gezel Todo.md',
        title: 'Gezel Todo',
        lineStart: 1,
        lineEnd: 4,
        totalLines: 4,
      },
    ]);
    expect(turn!.knowledge?.outcome).to.equal('used');
    expect(session.getSnapshot().generation).to.equal(null);
    expect(saved.map((entry) => entry.answer)).to.deep.equal(['One item is open [1].']);
  });

  it('sends each turn the transcript the earlier ones returned, under one conversation id', async () => {
    const extra: AiTurnMessage[] = [
      {
        role: 'assistant',
        content: '',
        toolCalls: [{ id: 'c1', name: 'read_note', arguments: '{"path":"Gezel Todo"}' }],
      },
      { role: 'tool', toolCallId: 'c1', content: '[1] Gezel Todo.md' },
    ];
    const { ai, turns } = host(async (_handlers, request) =>
      done(request.input, `Answer to ${request.input}`, request.history.length ? [] : extra),
    );
    const session = createWorkspaceAskSession();
    session.configure({ ai, findPassages: async () => [], tools: tools(ai) });
    await session.ask('First?');
    await session.ask('Second?');

    expect(turns[1]!.history).to.deep.equal([
      { role: 'user', content: 'First?' },
      ...extra,
      { role: 'assistant', content: 'Answer to First?' },
    ]);
    expect(turns[1]!.conversationId).to.equal(turns[0]!.conversationId);

    session.clear();
    await session.ask('Fresh?');
    expect(turns[2]!.history).to.deep.equal([]);
    expect(turns[2]!.conversationId).to.not.equal(turns[0]!.conversationId);
  });

  it('is a plain chat while there is no workspace to offer, and remembers it for later', async () => {
    let offered: AskWorkspace | null = null;
    const { ai, turns, chats } = host(async (_handlers, request) => done(request.input, 'Done.'));
    const session = createWorkspaceAskSession();
    session.configure({
      ai,
      findPassages: async () => [],
      tools: { ai, workspace: () => offered, context: () => ({ today: '2026-12-03' }) },
    });
    await session.ask('hey there');
    expect(chats).to.have.length(1);
    expect(turns).to.have.length(0);
    expect(session.getSnapshot().turns[0]).to.not.have.property('steps');

    offered = workspace;
    await session.ask('And my list?');
    expect(turns[0]!.history).to.deep.equal([
      { role: 'user', content: 'hey there' },
      { role: 'assistant', content: 'A plain reply.' },
    ]);
  });

  it('keeps the changes a turn proposed with the conversation, and drops them with it', async () => {
    const { ai } = host(async (handlers, request) => {
      await handlers.onToolCall({
        ...readCall,
        name: 'edit_note',
        arguments: {
          path: 'Gezel Todo',
          edits: [{ find: '- [x] Rename files', replace: '- [x] Rename `_files`' }],
        },
      });
      return done(request.input, 'I proposed a fix.');
    });
    const session = createWorkspaceAskSession();
    session.configure({ ai, findPassages: async () => [], tools: tools(ai) });
    await session.ask('Fix the wording.');
    const [turn] = session.getSnapshot().turns;
    const [change] = session.changes.getSnapshot().changes;
    expect(change).to.deep.include({ kind: 'edit', path: 'Gezel Todo.md', turnId: turn!.id });
    expect(turn!.steps?.at(-1)).to.deep.equal({ kind: 'staged', changeId: change!.id });
    session.clear();
    expect(session.changes.getSnapshot().changes).to.deep.equal([]);
  });

  it('stops a running turn through the host and keeps what was written', async () => {
    const saved: AskTurn[] = [];
    const subject = host(async (handlers) => {
      handlers.onEvent({ kind: 'delta', text: 'Reading your' });
      return new Promise<AiTurnEvent>(() => undefined);
    });
    const session = createWorkspaceAskSession();
    session.configure({
      ai: subject.ai,
      findPassages: async () => [],
      tools: tools(subject.ai),
      save: async (turn) => {
        saved.push(turn);
        return null;
      },
    });
    const asking = session.ask('Summarize everything.');
    await settle();
    session.stop();
    await asking;
    await settle();

    expect(subject.cancels).to.equal(1);
    expect(session.getSnapshot().turns[0]).to.deep.include({
      status: 'stopped',
      answer: 'Reading your',
    });
    expect(session.getSnapshot().generation).to.equal(null);
    expect(saved.map((turn) => turn.answer)).to.deep.equal(['Reading your']);
  });

  it('shows a failed turn as an error with the steps it had taken', async () => {
    const { ai } = host(async (handlers) => {
      await handlers.onToolCall(readCall);
      return {
        kind: 'error',
        error: { code: 'provider-unavailable', message: 'The AI provider stopped responding.' },
      };
    });
    const session = createWorkspaceAskSession();
    session.configure({ ai, findPassages: async () => [], tools: tools(ai) });
    await session.ask('Read it all.');
    const [turn] = session.getSnapshot().turns;
    expect(turn).to.deep.include({
      status: 'error',
      error: 'The AI provider stopped responding.',
    });
    expect(turn!.steps?.map((step) => step.kind)).to.deep.equal(['read']);
  });

  it('says a chat has outgrown the model in terms of the chat, not of a selection', async () => {
    const { ai } = host(async () => ({
      kind: 'error',
      error: {
        code: 'budget-exceeded',
        message: 'This is more text than the selected model can read at once. Select less text.',
      },
    }));
    const session = createWorkspaceAskSession();
    session.configure({ ai, findPassages: async () => [], tools: tools(ai) });
    await session.ask('Read it all.');
    expect(session.getSnapshot().turns[0]?.error).to.contain('Start a new chat');
  });

  it('marks a turn that was ended for taking too many steps', async () => {
    const { ai } = host(async (_handlers, request) => {
      const last = done(request.input, '');
      return last.kind === 'done'
        ? { ...last, completion: { ...last.completion, finishReason: 'tool-limit' } }
        : last;
    });
    const session = createWorkspaceAskSession();
    session.configure({ ai, findPassages: async () => [], tools: tools(ai) });
    await session.ask('Go through every note.');
    expect(session.getSnapshot().turns[0]).to.deep.include({ status: 'done', stepLimit: true });
  });

  it('continues a reopened chat from what was said in it', async () => {
    const { ai, turns } = host(async (_handlers, request) => done(request.input, 'Still one.'));
    const session = createWorkspaceAskSession();
    session.configure({ ai, findPassages: async () => [], tools: tools(ai) });
    const chat: AskChat = { workspaceId: 'w1', path: '/Chats/Todo.md' };
    session.restore(
      [
        {
          id: 1,
          question: 'What is open?',
          answer: 'One item [1].',
          status: 'done',
          knowledge: null,
          facts: null,
          error: null,
          truncated: false,
        },
      ],
      chat,
    );
    await session.ask('And now?');
    expect(turns[0]!.history).to.deep.equal([
      { role: 'user', content: 'What is open?' },
      { role: 'assistant', content: 'One item.' },
    ]);
  });
});
