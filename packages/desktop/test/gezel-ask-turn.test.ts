/**
 * Ask's tool turn against Gezel's own route: the tools and the staging are
 * DocBlocks', the loop is Gezel's, and only the model's replies are scripted.
 *
 * The pieces are tested apart with hand-written fakes on both sides; this is
 * the one place a drift between them shows (a tool Gezel refuses, an event
 * the host cannot read, a transcript that does not replay).
 *
 * Skipped while the installed Gezel packages predate tool turns. It runs once
 * they are linked (`npm run link:gezel`) or the pinned versions carry them.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect } from 'chai';
import { GezelApp } from '@bendyline/gezel-app-sdk';
import {
  parseAiTurnEvent,
  parseWorkspacePassageUri,
  type AiPreferences,
  type AiResult,
  type AiTurnCompletion,
  type AiTurnMessage,
  type DocBlocksHostAiAPI,
} from '@bendyline/docblocks/host';
import {
  acceptChange,
  createChangeStore,
  startAskTurn,
  type AskWorkspace,
  type ChangeRunner,
  type EditChange,
} from '@bendyline/docblocks-react/ai';

import {
  AiService,
  DEFAULT_AI_PREFERENCES,
  type AiConnector,
  type AiProviderConnection,
} from '../main/ai/ai-service.js';
import type { ProviderModelEntry } from '../main/ai/ai-models.js';
import { gezelTurnRunner } from '../main/ai/gezel-turns.js';

type Chunk = Record<string, unknown> | '[DONE]';
type RunTurn = NonNullable<DocBlocksHostAiAPI['runTurn']>;

const TODO = '# Gezel Todo\n\n- [ ] Format search results\n- [ ] Rename files\n';
const MODEL = 'llama-cpp:fixture';
const hasTurns =
  typeof (GezelApp.prototype as unknown as { runTurn?: unknown }).runTurn === 'function';

function sse(events: Chunk[]): Response {
  const encoder = new TextEncoder();
  return new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        for (const event of events) {
          const payload = event === '[DONE]' ? '[DONE]' : JSON.stringify(event);
          controller.enqueue(encoder.encode(`data: ${payload}\n\n`));
        }
        controller.close();
      },
    }),
    { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
  );
}

const says = (content: string): Chunk[] => [
  { choices: [{ index: 0, delta: { content } }] },
  { choices: [{ index: 0, finish_reason: 'stop' }] },
  '[DONE]',
];

const calls = (id: string, name: string, args: Record<string, unknown>): Chunk[] => [
  {
    choices: [
      {
        index: 0,
        delta: {
          tool_calls: [
            { index: 0, id, type: 'function', function: { name, arguments: JSON.stringify(args) } },
          ],
        },
      },
    ],
  },
  { choices: [{ index: 0, finish_reason: 'tool_calls' }] },
  '[DONE]',
];

/** The host API's `runTurn` over the service, as the preload bridge builds it over IPC. */
function hostRunTurn(service: AiService): RunTurn {
  let next = 0;
  return (request, handlers) => {
    const key = `test:${(next += 1)}`;
    let settle: (result: AiResult<AiTurnCompletion>) => void = () => undefined;
    const done = new Promise<AiResult<AiTurnCompletion>>((resolve) => {
      settle = resolve;
    });
    service.startTurn(
      key,
      request,
      (sent) => {
        // Events cross to the renderer as plain data and are read strictly there.
        const event = parseAiTurnEvent(JSON.parse(JSON.stringify(sent)));
        if (!event) throw new Error(`The renderer could not read ${JSON.stringify(sent)}`);
        handlers.onEvent(event);
        if (event.kind === 'done') settle({ ok: true, value: event.completion });
        else if (event.kind === 'error') settle({ ok: false, error: event.error });
      },
      (call, signal) =>
        handlers.onToolCall({
          ...call,
          onCancel: (listener) => signal.addEventListener('abort', listener, { once: true }),
        }),
    );
    return { done, cancel: () => service.cancelTurn(key) };
  };
}

(hasTurns ? describe : describe.skip)("Ask's tool turn through Gezel's route", function () {
  // Each test starts Gezel's inference service in this process, which alone
  // takes about two seconds: Mocha's default when a run passes no config.
  this.timeout(30_000);
  let home: string | null = null;
  let stop: (() => Promise<void>) | null = null;
  let service: AiService | null = null;

  afterEach(async () => {
    await service?.dispose();
    await stop?.();
    if (home) await rm(home, { recursive: true, force: true });
    home = null;
    stop = null;
    service = null;
  });

  /** A desktop AI service connected to an in-process Gezel whose model replies from `script`. */
  async function connected(script: Chunk[][]) {
    const prompts: Array<Record<string, unknown>> = [];
    home = await mkdtemp(join(tmpdir(), 'docblocks-ask-turn-'));
    const [{ startService }, { LlamaCppProvider }] = await Promise.all([
      import('@bendyline/gezel-inference'),
      import('@bendyline/gezel-inference/internal/providers/llama-cpp/provider'),
    ]);
    const running = await startService({
      home,
      providers: new Map([
        [
          'llama-cpp',
          new LlamaCppProvider({
            baseUrl: 'http://llama.test',
            defaultModel: 'fixture',
            fetchImpl: (async (_input: Parameters<typeof fetch>[0], init?: RequestInit) => {
              prompts.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
              const reply = script.shift();
              if (!reply) throw new Error('The scripted model has no more replies');
              return sse(reply);
            }) as typeof fetch,
          }),
        ],
      ]),
    });
    stop = () => running.stop();
    const app = new GezelApp({
      baseUrl: 'http://gezel.local',
      token: running.clientToken,
      fetch: running.fetch,
    });
    const runTurn = gezelTurnRunner(app);
    const connection: AiProviderConnection = {
      mode: 'hosted',
      listModels: async () => (await app.models()).data as readonly ProviderModelEntry[],
      streamChat: async () => {
        throw new Error('not used');
      },
      ...(runTurn ? { runTurn } : {}),
      revoke: async () => undefined,
      close: async () => undefined,
    } as unknown as AiProviderConnection;
    const connector: AiConnector = {
      providerName: 'Gezel',
      detect: async () => ({ installed: false, running: false, version: null, canHost: true }),
      connect: async () => connection,
      forget: async () => undefined,
    };
    const preferences: AiPreferences = { ...DEFAULT_AI_PREFERENCES, enabled: true, model: MODEL };
    service = new AiService({
      connector,
      preferences: { read: async () => preferences, write: async () => undefined },
    });
    await service.start();
    for (let turn = 0; turn < 50 && (await service.getStatus()).kind !== 'ready'; turn += 1) {
      await new Promise<void>((resolve) => setTimeout(resolve, 10));
    }
    return { service, prompts };
  }

  function workspace(notes: Record<string, string>): AskWorkspace {
    return {
      catalogId: 'ws-0123456789abcdef',
      notes: () =>
        Object.keys(notes).map((path) => ({
          path,
          title: path.replace(/\.md$/u, ''),
          modified: '2026-12-01T10:00:00.000Z',
          words: notes[path]!.split(/\s+/u).length,
        })),
      folders: () => [],
      read: async (path) => notes[path.replace(/^\/+/u, '')] ?? null,
      findByWords: async () => [],
      tasks: () => null,
      mentions: async () => 0,
    };
  }

  it('offers the model tool turns, and Gezel accepts every Ask tool', async () => {
    const { service: ai } = await connected([says('Hello.')]);
    const status = await ai.getStatus();
    expect(status.kind === 'ready' && status.model?.toolTurns).to.deep.include({
      supported: true,
      transcript: 'wire',
    });

    const changes = createChangeStore();
    const turn = startAskTurn({
      ai: { runTurn: hostRunTurn(ai) },
      workspace: workspace({ 'Gezel Todo.md': TODO }),
      changes,
      turnId: 1,
      question: 'hey',
      history: [],
      model: MODEL,
      onUpdate: () => undefined,
    });
    const result = await turn.done;
    // A reserved name, or a roster too large for the window, fails here.
    expect(result.kind === 'error' ? result.error : null).to.equal(null);
    expect(result.kind === 'done' && result.completion.text).to.equal('Hello.');
    expect(result.steps).to.deep.equal([]);
  });

  it('reads a note, proposes an edit to it, and replays the transcript next turn', async () => {
    const { service: ai, prompts } = await connected([
      calls('call_read', 'read_note', { path: 'Gezel Todo' }),
      calls('call_edit', 'edit_note', {
        path: 'Gezel Todo',
        edits: [{ find: '- [ ] Format search results', replace: '- [x] Format search results' }],
      }),
      says('I proposed ticking off the formatting item [1].'),
      says('Renaming files is still open.'),
    ]);
    const runTurn = hostRunTurn(ai);
    const notes = { 'Gezel Todo.md': TODO };
    const changes = createChangeStore();
    const updates: string[] = [];

    const first = await startAskTurn({
      ai: { runTurn },
      workspace: workspace(notes),
      changes,
      turnId: 1,
      question: 'Tick off formatting on my Gezel todo list.',
      history: [],
      context: 'Today is 2026-12-03.',
      model: MODEL,
      conversationId: 'ask-integration-1',
      onUpdate: (update) => updates.push(update.kind),
    }).done;

    if (first.kind !== 'done') throw new Error(`The turn failed: ${first.error.message}`);
    expect(first.completion).to.include({
      text: 'I proposed ticking off the formatting item [1].',
      finishReason: 'stop',
      complete: true,
    });
    expect(first.steps.map((step) => step.kind)).to.deep.equal(['read', 'staged']);
    expect(updates).to.include.members(['started', 'step', 'delta']);

    // The note the model read is the source its citation opens.
    const evidence = first.knowledge?.outcome === 'used' ? first.knowledge.evidence : [];
    expect(evidence).to.have.length(1);
    expect(parseWorkspacePassageUri(evidence[0]!.uri ?? '')?.path).to.equal('Gezel Todo.md');

    // The model saw the note with line numbers, then was told its edit waits for the person.
    const toolMessages = (prompts[2]!.messages as Array<{ role: string; content: string }>).filter(
      (message) => message.role === 'tool',
    );
    expect(toolMessages[0]?.content).to.contain('3: - [ ] Format search results');
    expect(toolMessages[1]?.content).to.contain('Nothing is changed until the person accepts it');

    // Nothing was written; one change waits, and accepting it writes the merged note.
    const [change] = changes.getSnapshot().changes as EditChange[];
    expect(change).to.include({ kind: 'edit', path: 'Gezel Todo.md', state: 'pending' });
    const written: string[] = [];
    const runner = {
      editDocument: async (_path: string, apply: (source: string) => string | Promise<string>) => {
        written.push(await apply(notes['Gezel Todo.md']));
        return { versionKept: true };
      },
    } as unknown as ChangeRunner;
    expect(await acceptChange(change!, runner)).to.deep.include({ state: 'accepted' });
    expect(written).to.deep.equal([TODO.replace('[ ] Format', '[x] Format')]);

    // What the turn returned replays as it was sent: the tool calls and their results included.
    const history: readonly AiTurnMessage[] = first.completion.append;
    expect(history.map((message) => message.role)).to.deep.equal([
      'user',
      'assistant',
      'tool',
      'assistant',
      'tool',
      'assistant',
    ]);
    const second = await startAskTurn({
      ai: { runTurn },
      workspace: workspace(notes),
      changes,
      turnId: 2,
      question: 'What is left?',
      history,
      model: MODEL,
      conversationId: 'ask-integration-1',
      onUpdate: () => undefined,
    }).done;
    expect(second.kind === 'done' && second.completion.text).to.equal(
      'Renaming files is still open.',
    );
    const replayed = prompts[3]!.messages as Array<{ role: string }>;
    expect(replayed.filter((message) => message.role === 'tool')).to.have.length(2);
  });
});
