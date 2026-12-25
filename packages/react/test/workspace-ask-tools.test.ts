import { expect } from 'chai';
import { parseAiChatRequest } from '@bendyline/docblocks/host';
import type {
  AiChatEvent,
  AiChatKnowledge,
  AiChatRequest,
  AiKnowledgeArticlePage,
  AiKnowledgeArticleRequest,
  AiTurnEvent,
  AiTurnHandlers,
  AiTurnMessage,
  AiTurnRequest,
  DocBlocksHostAiAPI,
} from '@bendyline/docblocks/host';

import type { AskWorkspace } from '@bendyline/docblocks-engine/ai/ask-workspace';
import {
  createWorkspaceAskSession,
  type AskChat,
  type AskTools,
  type AskTurn,
} from '@bendyline/docblocks-engine/ai/workspace-ask';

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
      // A real host refuses what its wire policy rejects; so does this one.
      expect(parseAiChatRequest(request), 'passes the wire policy').to.not.equal(null);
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
  const selected = { key: 'one', model: 'm', current: () => true };
  const savedTurn = (question: string, answer: string): AskTurn => ({
    id: 1,
    question,
    answer,
    status: 'done',
    truncated: false,
    knowledge: null,
    facts: null,
    error: null,
  });

  it('sends task facts and passages with every plain question, and no old conversation to another model', async () => {
    const { ai, chats } = host(async (_, request) => done(request.input, 'ok'));
    let lookups = 0;
    const session = createWorkspaceAskSession();
    const base = {
      ai,
      findPassages: async () => {
        lookups++;
        return [];
      },
      facts: () => 'private task',
    };
    session.configure({ ...base, policy: { ...selected, key: 'first model' } });
    await session.ask('private question');
    expect(JSON.stringify(chats[0])).to.contain('private task');
    session.configure({ ...base, policy: { ...selected, key: 'second model' } });
    await session.ask('What is next?');
    expect(JSON.stringify(chats[1])).to.contain('private task').and.not.contain('private question');
    expect(lookups).to.equal(2);
  });

  it('offers the whole workspace, says which note is open, and refuses tools once access changes', async () => {
    const results: { isError?: boolean; text: string }[] = [];
    let allowed = true;
    let opened = 0;
    const { ai, turns } = host(async (handlers, request) => {
      results.push(await handlers.onToolCall(readCall));
      results.push(await handlers.onToolCall({ ...readCall, name: 'no_such_tool' }));
      allowed = false;
      results.push(await handlers.onToolCall(readCall));
      return done(request.input, 'ok');
    });
    const session = createWorkspaceAskSession();
    session.configure({
      ai,
      policy: { ...selected, current: () => allowed },
      findPassages: async () => [],
      tools: {
        ai,
        context: () => ({ today: '2026-12-03', openNote: 'Gezel Todo.md' }),
        workspace: () => {
          opened++;
          return workspace;
        },
      },
    });
    await session.ask('read my note');
    expect(results.map((result) => !!result.isError)).to.deep.equal([false, true, true]);
    expect(results[0]?.text).to.contain('Format search results');
    expect(results[2]?.text).to.equal('The workspace or model changed during this turn.');
    expect(opened).to.equal(1);
    expect(turns[0]?.context).to.equal(
      'Today is 2026-12-03.\nThe person has this note open: Gezel Todo.md',
    );
    expect(turns[0]?.tools.map((tool) => tool.name)).to.include.members([
      'list_notes',
      'search_notes',
      'read_note',
      'due_tasks',
      'edit_note',
      'create_note',
    ]);
  });

  // "Keep working on it" in a chat reopened from its file reached the model
  // with nothing before it, so it did not know the note it had made.
  it('goes on from a reopened chat saved in the workspace it asks in, and not from another', async () => {
    const { ai, chats } = host(async (_, request) => done(request.input, 'ok'));
    const session = createWorkspaceAskSession();
    const policy = { ...selected, workspaceId: 'school', key: 'school' };
    const findPassages = async () => [];
    session.configure({ ai, policy, findPassages });
    const saved = [savedTurn('saved question', 'saved answer')];
    const here = { workspaceId: 'school', path: 'Chats/Class.md' };
    session.restore(saved, here);
    await session.ask('Continue');
    expect(JSON.stringify(chats[0])).to.include('saved question').and.include('saved answer');
    session.restore(saved, { workspaceId: 'home', path: 'Chats/Class.md' });
    await session.ask('New topic');
    expect(JSON.stringify(chats[1])).not.to.include('saved question');
    // Another model starts afresh, as in any chat.
    session.restore(saved, here);
    await session.ask('Continue');
    session.configure({ ai, policy: { ...policy, key: 'other model' }, findPassages });
    await session.ask('And then?');
    expect(JSON.stringify(chats[2])).to.include('saved question');
    expect(JSON.stringify(chats[3])).not.to.include('saved question');
  });

  it('sends a reopened chat to a turn with tools', async () => {
    const { ai, turns } = host(async (_, request) => done(request.input, 'ok'));
    const session = createWorkspaceAskSession();
    const policy = { ...selected, workspaceId: 'school', key: 'school' };
    session.configure({ ai, policy, findPassages: async () => [], tools: tools(ai) });
    session.restore([savedTurn('saved question', 'saved answer')], {
      workspaceId: 'school',
      path: 'Chats/Class.md',
    });
    expect(session.getSnapshot().reopened).to.equal(true);
    await session.ask('Continue');
    expect(turns[0]?.history).to.deep.equal([
      { role: 'user', content: 'saved question' },
      { role: 'assistant', content: 'saved answer' },
    ]);
    session.clear();
    expect(session.getSnapshot().reopened).to.equal(undefined);
  });

  // A Spokane note came out of general knowledge with the Pacific Northwest
  // catalog installed: a turn's request names no knowledge query.
  it('offers what the catalogs hold for the question, numbered ahead of the notes it reads', async () => {
    const found: AiChatKnowledge = {
      outcome: 'used',
      sources: [{ catalogId: 'pnw', name: 'Pacific Northwest', titles: ['Spokane'] }],
      evidence: [
        {
          title: 'Spokane',
          catalogId: 'pnw',
          text: 'Spokane is the largest city in eastern Washington.',
          uri: 'knowledge://wiki/pnw/spokane',
        },
      ],
    };
    const queries: string[] = [];
    const statuses: string[] = [];
    const { ai, turns } = host(async (handlers, request) => {
      await handlers.onToolCall(readCall);
      return done(request.input, 'Spokane is the largest city in eastern Washington [1].');
    });
    const session = createWorkspaceAskSession();
    session.subscribe(() => statuses.push(session.getSnapshot().turns[0]?.status ?? ''));
    session.configure({
      ai,
      policy: selected,
      findPassages: async () => [],
      tools: {
        ...tools(ai),
        knowledge: async (question) => {
          queries.push(question);
          return found;
        },
      },
    });
    await session.ask('Can you create a document about Spokane?');
    // Searched for the subject, not the asking.
    expect(queries).to.deep.equal(['Spokane']);
    expect(statuses[0]).to.equal('searching');
    expect(turns[0]?.context)
      .to.contain('Reference passages from the person’s knowledge catalogs')
      .and.contain(
        '[1] Spokane (Pacific Northwest)\nSpokane is the largest city in eastern Washington.',
      );
    const knowledge = session.getSnapshot().turns[0]?.knowledge;
    if (knowledge?.outcome !== 'used') throw new Error('expected knowledge');
    // The pill names the catalog, and the fact check reads the passage as evidence.
    expect(knowledge.sources.map((source) => source.name)).to.deep.equal([
      'Pacific Northwest',
      'This workspace',
    ]);
    expect(knowledge.evidence[0]).to.deep.equal(found.evidence[0]);
    expect(knowledge.evidence[1]?.title).to.equal('Gezel Todo');
  });

  describe('reference articles', () => {
    const city = {
      uri: 'knowledge://wiki/pnw/78146',
      catalogId: 'pnw',
      catalogName: 'Pacific Northwest',
      title: 'Yakima, Washington',
      description: 'City in Washington',
    };
    const museum = {
      uri: 'knowledge://wiki/pnw/30157195',
      catalogId: 'pnw',
      catalogName: 'Pacific Northwest',
      title: 'Yakima Valley Museum',
      description: 'Museum in Yakima',
    };
    const war = {
      uri: 'knowledge://wiki/pnw/yakima-war',
      catalogId: 'pnw',
      catalogName: 'Pacific Northwest',
      title: 'Yakima War',
      description: 'Conflict of 1855–1858',
    };
    const ARTICLE = '## History\nThe Yakama people were the first known inhabitants.\n\nMore.';
    const read = (request: AiKnowledgeArticleRequest): AiKnowledgeArticlePage => {
      const offset = request.offset ?? 0;
      const end = offset === 0 ? 63 : ARTICLE.length;
      return {
        uri: request.uri,
        catalogId: 'pnw',
        title: request.uri === war.uri ? 'Yakima War' : 'Yakima, Washington',
        text: ARTICLE.slice(offset, end),
        offset,
        nextOffset: end < ARTICLE.length ? end : null,
        totalCharacters: ARTICLE.length,
      };
    };
    const catalogTools = (
      ai: AskTools['ai'],
      calls: { listed: string[]; read: AiKnowledgeArticleRequest[] },
      articles: AskTools['articles'] = async (query) => {
        calls.listed.push(query);
        return query === 'Yakima War' ? [war] : [city, museum];
      },
    ): AskTools => ({
      ...tools(ai),
      knowledge: async () => ({ outcome: 'none' }),
      articles,
      readArticle: async (request) => {
        calls.read.push(request);
        return read(request);
      },
    });

    // "The history of Yakima" ranked the city's own History section 8th of the
    // passages, so only a museum's and a library's were offered (2026-12-12).
    it('lists the articles for the model to choose, reads the one it picks a page at a time', async () => {
      const results: { isError?: boolean; text: string }[] = [];
      const calls = { listed: [] as string[], read: [] as AiKnowledgeArticleRequest[] };
      const { ai, turns } = host(async (handlers, request) => {
        const reading = { ...readCall, name: 'read_reference' };
        results.push(
          await handlers.onToolCall({ ...reading, arguments: { article: 'Yakima, Washington' } }),
        );
        results.push(
          await handlers.onToolCall({
            ...reading,
            arguments: { article: 'yakima washington', from: 63 },
          }),
        );
        return done(request.input, 'The Yakama people were the first known inhabitants [1].');
      });
      const session = createWorkspaceAskSession();
      session.configure({
        ai,
        policy: selected,
        findPassages: async () => [],
        tools: catalogTools(ai, calls),
      });
      await session.ask('Can you create a document about the history of Yakima?');
      expect(calls.listed).to.deep.equal(['the history of Yakima']);
      expect(turns[0]?.context).to.contain(
        '- Yakima, Washington (Pacific Northwest): City in Washington\n' +
          '- Yakima Valley Museum (Pacific Northwest): Museum in Yakima',
      );
      expect(turns[0]?.tools.map((tool) => tool.name)).to.include.members([
        'read_reference',
        'search_references',
      ]);
      expect(results.map((result) => !!result.isError)).to.deep.equal([false, false]);
      expect(results[0]?.text)
        .to.match(/^Source \[1\]: Yakima, Washington \(Pacific Northwest\)/u)
        .and.contain('The Yakama people were the first known inhabitants.')
        .and.contain('read_reference with from 63');
      expect(results[1]?.text).to.match(/^Source \[2\]: /u);
      expect(calls.read.map((request) => [request.uri, request.offset])).to.deep.equal([
        [city.uri, undefined],
        [city.uri, 63],
      ]);
      const turn = session.getSnapshot().turns[0];
      expect(turn?.steps?.map((step) => step.kind)).to.deep.equal(['reference', 'reference']);
      // The pill names the catalog, and the fact check reads what was read as evidence.
      if (turn?.knowledge?.outcome !== 'used') throw new Error('expected knowledge');
      expect(turn.knowledge.sources.map((source) => source.name)).to.deep.equal([
        'Pacific Northwest',
      ]);
      expect(turn.knowledge.evidence[0]?.text).to.equal(ARTICLE.slice(0, 63));
    });

    it('lists articles on another subject when asked, and reads one of those', async () => {
      const results: { isError?: boolean; text: string }[] = [];
      const calls = { listed: [] as string[], read: [] as AiKnowledgeArticleRequest[] };
      const { ai } = host(async (handlers, request) => {
        results.push(
          await handlers.onToolCall({
            ...readCall,
            name: 'search_references',
            arguments: { query: 'Yakima War' },
          }),
        );
        results.push(
          await handlers.onToolCall({
            ...readCall,
            name: 'read_reference',
            arguments: { article: 'Yakima War' },
          }),
        );
        return done(request.input, 'ok');
      });
      const session = createWorkspaceAskSession();
      session.configure({
        ai,
        policy: selected,
        findPassages: async () => [],
        tools: catalogTools(ai, calls),
      });
      await session.ask('Tell me about Yakima');
      expect(results[0]?.text).to.equal(
        'Articles about "Yakima War", best first:\n- Yakima War (Pacific Northwest): Conflict of 1855–1858',
      );
      expect(results[1]?.text).to.match(/^Source \[1\]: Yakima War/u);
      expect(session.getSnapshot().turns[0]?.steps?.map((step) => step.kind)).to.deep.equal([
        'references',
        'reference',
      ]);
    });

    it('reads only an article the turn was shown, and offers no article tools a host cannot serve', async () => {
      const results: { isError?: boolean; text: string }[] = [];
      const calls = { listed: [] as string[], read: [] as AiKnowledgeArticleRequest[] };
      const { ai, turns } = host(async (handlers, request) => {
        results.push(
          await handlers.onToolCall({
            ...readCall,
            name: 'read_reference',
            arguments: { article: 'History of Seattle' },
          }),
        );
        return done(request.input, 'ok');
      });
      const session = createWorkspaceAskSession();
      session.configure({
        ai,
        policy: selected,
        findPassages: async () => [],
        tools: catalogTools(ai, calls),
      });
      await session.ask('the history of Yakima');
      expect(results[0]?.isError).to.equal(true);
      expect(results[0]?.text).to.contain('No article listed for this turn');
      expect(calls.read).to.deep.equal([]);
      expect(session.getSnapshot().turns[0]?.steps?.map((step) => step.kind)).to.deep.equal([
        'failed',
      ]);

      // A host that cannot list articles cannot read one either.
      session.configure({
        ai,
        policy: selected,
        findPassages: async () => [],
        tools: catalogTools(ai, calls, async () => null),
      });
      await session.ask('the history of Yakima');
      expect(turns[1]?.tools.map((tool) => tool.name)).to.not.include('read_reference');
      expect(turns[1]?.context ?? '').to.not.contain('Reference articles');
    });
  });

  it('says the catalogs were searched when nothing in them matched, and goes on when a search fails', async () => {
    const { ai, turns } = host(async (_, request) => done(request.input, 'From what I know.'));
    const session = createWorkspaceAskSession();
    const configure = (knowledge: AskTools['knowledge']) =>
      session.configure({
        ai,
        policy: selected,
        findPassages: async () => [],
        tools: { ...tools(ai), knowledge },
      });
    configure(async () => ({ outcome: 'none' }));
    await session.ask('Who founded Spokane?');
    expect(session.getSnapshot().turns[0]?.knowledge).to.deep.equal({ outcome: 'none' });
    expect(turns[0]?.context).to.not.contain('Reference passages');
    configure(async () => {
      throw new Error('catalog search failed');
    });
    await session.ask('Who founded Spokane?');
    expect(session.getSnapshot().turns[1]).to.deep.include({ status: 'done', knowledge: null });
  });

  it('does not send search results when access changes during lookup', async () => {
    const { ai, chats } = host(async (_, request) => done(request.input, 'ok'));
    let allowed = true;
    const session = createWorkspaceAskSession();
    session.configure({
      ai,
      policy: { ...selected, current: () => allowed },
      findPassages: async () => {
        allowed = false;
        return [];
      },
    });
    await session.ask('Keep this question');
    expect(chats).to.have.length(0);
    expect(session.getSnapshot().turns[0]).to.include({
      question: 'Keep this question',
      status: 'error',
    });
  });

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

  describe('says why a question failed', () => {
    const plain = { ...selected, key: 'plain' };
    const failing = (chat: () => unknown) =>
      ({ chat, checkFacts: async () => null }) as unknown as Pick<
        DocBlocksHostAiAPI,
        'chat' | 'checkFacts'
      >;
    const failedWith = (error: { code: string; message: string }) =>
      failing(() => ({
        done: Promise.resolve({ ok: false as const, error }),
        cancel: () => undefined,
      }));
    const ask = async (
      ai: Pick<DocBlocksHostAiAPI, 'chat' | 'checkFacts'>,
      policy: Parameters<ReturnType<typeof createWorkspaceAskSession>['configure']>[0]['policy'],
    ) => {
      const session = createWorkspaceAskSession();
      session.configure({ ai, findPassages: async () => [], policy });
      await session.ask('hello there');
      return session.getSnapshot().turns[0];
    };

    it('in the host’s words, which know more than the code', async () => {
      const memory =
        'This computer does not have enough free memory to run this model. Close other apps, or choose a smaller model in Settings.';
      expect(
        await ask(failedWith({ code: 'model-unavailable', message: memory }), plain),
      ).to.deep.include({ status: 'error', error: memory });
      const refused = await ask(
        failedWith({ code: 'invalid-request', message: 'DocBlocks could not send this.' }),
        plain,
      );
      expect(refused?.error).to.equal('DocBlocks could not send this.');
    });

    it('in Ask’s words when the host sent none', async () => {
      const refused = await ask(failedWith({ code: 'invalid-request', message: ' ' }), plain);
      expect(refused?.error).to.contain('problem in DocBlocks').and.contain('Report issue');
      const unknown = await ask(failedWith({ code: 'unknown', message: '' }), plain);
      expect(unknown?.error).to.contain('Try again');
    });

    it('without the words of whatever was thrown', async () => {
      const turn = await ask(
        failing(() => {
          throw new TypeError("Cannot read properties of undefined (reading 'done')");
        }),
        plain,
      );
      expect(turn?.status).to.equal('error');
      expect(turn?.error).to.contain('Try again').and.not.contain('Cannot read');
    });

    it('when the workspace or model changed before it was sent', async () => {
      const unused = failing(() => {
        throw new Error('never asked');
      });
      const moved = await ask(unused, { ...plain, current: () => false });
      expect(moved?.error).to.contain('changed while this was being asked');
    });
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
