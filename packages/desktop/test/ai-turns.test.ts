import { expect } from 'chai';
import {
  providerTurnEvent,
  type AiPreferences,
  type AiTurnCompletion,
  type AiTurnEvent,
  type AiTurnRequest,
  type AiTurnToolCallPayload,
  type AiTurnToolResult,
  type ProviderTurnHooks,
  type ProviderTurnRequest,
  type ProviderTurnRunner,
} from '@bendyline/docblocks/host';
import type { RunTurnInput } from '@bendyline/gezel-app-sdk';

import {
  AiService,
  DEFAULT_AI_PREFERENCES,
  type AiConnector,
  type AiDetection,
  type AiProviderConnection,
  type AiServiceOptions,
} from '../main/ai/ai-service.js';
import { toAiModelList, type ProviderModelEntry } from '../main/ai/ai-models.js';
import { gezelTurnRunner, type GezelTurnClient } from '../main/ai/gezel-turns.js';

async function settle(): Promise<void> {
  for (let index = 0; index < 5; index += 1) {
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const READ_NOTE = {
  name: 'read_note',
  description: 'Read a note by its path.',
  parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
};

const REQUEST: AiTurnRequest = {
  instructions: 'You help with notes.',
  history: [],
  input: 'What is on my list?',
  tools: [READ_NOTE],
};

const COMPLETION: AiTurnCompletion = {
  text: 'Milk.',
  model: 'llama-cpp:qwen3-4b',
  finishReason: 'stop',
  usage: null,
  append: [
    { role: 'user', content: 'What is on my list?' },
    { role: 'assistant', content: 'Milk.' },
  ],
  complete: true,
};

describe('Gezel turn events', () => {
  it('maps what the renderer shows and drops what it does not read', () => {
    expect(
      providerTurnEvent({
        type: 'turn.started',
        turnId: 't1',
        contextWindow: 16384,
        maxOutputTokens: null,
        toolListing: 'compact',
        history: { kept: 2, trimmed: 4, condensed: 1 },
      }),
    ).to.deep.equal({
      kind: 'started',
      contextWindow: 16384,
      maxOutputTokens: null,
      toolListing: 'compact',
      history: { kept: 2, trimmed: 4, condensed: 1 },
    });
    expect(providerTurnEvent({ type: 'delta', content: 'Mi' })).to.deep.equal({
      kind: 'delta',
      text: 'Mi',
    });
    expect(
      providerTurnEvent({
        type: 'tool.finished',
        callId: 't1-1',
        name: 'read_note',
        isError: false,
        durationMs: 12,
        resultChars: 40,
        truncated: true,
      }),
    ).to.deep.equal({
      kind: 'tool-finished',
      callId: 't1-1',
      name: 'read_note',
      isError: false,
      durationMs: 12,
      truncated: true,
    });
    expect(providerTurnEvent({ type: 'context', usedTokens: 900, window: 16384 })).to.deep.equal({
      kind: 'context',
      usedTokens: 900,
      window: 16384,
    });
    // The call itself reaches the renderer as a tool call, not as an event.
    expect(providerTurnEvent({ type: 'tool.started', callId: 't1-1', name: 'read_note' })).to.equal(
      null,
    );
    expect(providerTurnEvent({ type: 'something.new' })).to.equal(null);
    expect(providerTurnEvent({ type: 'turn.started', contextWindow: 0 })).to.equal(null);
  });
});

describe('Gezel turn runner', () => {
  it('sends the turn, runs tool calls through the hooks and maps the result', async () => {
    const inputs: RunTurnInput[] = [];
    const answers: unknown[] = [];
    const app: GezelTurnClient = {
      async runTurn(input, options) {
        inputs.push(input);
        options?.onEvent?.({
          type: 'turn.started',
          turnId: 't1',
          protocol: 1,
          model: 'llama-cpp:served',
          contextWindow: 8192,
          maxOutputTokens: null,
          toolListing: 'full',
          history: { kept: 0, trimmed: 0, condensed: 0 },
        });
        answers.push(
          await input.tools![0]!.handler(
            { path: 'Todo.md' },
            {
              callId: 't1-1',
              turnId: 't1',
              signal: new AbortController().signal,
              ordinal: 1,
              budgetChars: 900_000,
              contextWindow: 8192,
            },
          ),
        );
        options?.onEvent?.({ type: 'delta', content: 'Milk.' });
        return {
          turnId: 't1',
          text: 'Milk.',
          finishReason: 'end_turn',
          usage: { inputTokens: 120, outputTokens: 4 },
          transcript: [
            { role: 'user', content: 'What is on my list?' },
            { role: 'assistant', content: 'Milk.' },
          ],
          complete: true,
        };
      },
    };
    const runner = gezelTurnRunner(app);
    const events: string[] = [];
    const calls: AiTurnToolCallPayload[] = [];
    const completion = await runner(
      { ...REQUEST, model: 'llama-cpp:qwen3-4b', context: 'Today is Thursday.' },
      {
        onEvent: (event) => events.push(event.kind),
        onToolCall: async (call) => {
          calls.push(call);
          return { text: '1: - [ ] milk', endTurn: { text: 'Done.' } };
        },
      },
      new AbortController().signal,
    );

    expect(inputs[0]).to.include({
      model: 'llama-cpp:qwen3-4b',
      instructions: 'You help with notes.',
      input: 'What is on my list?',
      context: 'Today is Thursday.',
    });
    const sent = inputs[0]!.tools![0]!;
    expect(sent.name).to.equal('read_note');
    expect(sent.inputSchema).to.deep.equal(READ_NOTE.parameters);
    // The hook's result is what the model reads, the end of the turn included.
    expect(answers).to.deep.equal([{ content: '1: - [ ] milk', endTurn: { text: 'Done.' } }]);
    expect(calls).to.deep.equal([
      {
        callId: 't1-1',
        name: 'read_note',
        arguments: { path: 'Todo.md' },
        ordinal: 1,
        // Never more than a result may carry across the bridge.
        budgetCharacters: 80_000,
        contextWindow: 8192,
      },
    ]);
    expect(events).to.deep.equal(['started', 'delta']);
    expect(completion).to.deep.equal({
      text: 'Milk.',
      model: 'llama-cpp:served',
      finishReason: 'end-turn',
      usage: { promptTokens: 120, completionTokens: 4 },
      append: COMPLETION.append,
      complete: true,
    });
  });
});

describe('model tool turns', () => {
  it('reads tool-loop support and the launched window from a provider entry', () => {
    const entries: ProviderModelEntry[] = [
      {
        id: 'llama-cpp:qwen3-4b',
        owned_by: 'llama-cpp',
        locality: 'on-device',
        context_window: 262_144,
        launch_context_window: 16_384,
        tool_loop: { supported: true, transcript: 'wire', max_tools: 32, reliability: 'verified' },
      },
      { id: 'llama-cpp:older', owned_by: 'llama-cpp', locality: 'on-device' },
      {
        id: 'llama-cpp:odd',
        owned_by: 'llama-cpp',
        locality: 'on-device',
        tool_loop: { supported: 'yes' },
        launch_context_window: -1,
      },
    ];
    const [capable, older, odd] = toAiModelList(entries);
    expect(capable?.toolTurns).to.deep.equal({
      supported: true,
      maxTools: 32,
      transcript: 'wire',
      reliability: 'verified',
    });
    expect(capable?.launchContextWindow).to.equal(16_384);
    expect(older).to.not.have.property('toolTurns');
    expect(odd).to.not.have.property('toolTurns');
    expect(odd).to.not.have.property('launchContextWindow');
  });

  it('offers no model a tool turn through a connection that cannot run one', () => {
    // An SDK that predates turns, talking to a provider that has them.
    const [model] = toAiModelList(
      [
        {
          id: 'llama-cpp:qwen3-4b',
          owned_by: 'llama-cpp',
          locality: 'on-device',
          launch_context_window: 16_384,
          tool_loop: { supported: true, transcript: 'wire', max_tools: 32 },
        },
      ],
      { toolTurns: false },
    );
    expect(model).to.not.have.property('toolTurns');
    expect(model?.launchContextWindow).to.equal(16_384);
  });
});

class TurnConnection implements AiProviderConnection {
  mode: AiProviderConnection['mode'] = 'hosted';
  runTurn?: ProviderTurnRunner;
  readonly turns: Array<{
    request: ProviderTurnRequest;
    hooks: ProviderTurnHooks;
    signal: AbortSignal;
  }> = [];

  async listModels(): Promise<readonly ProviderModelEntry[]> {
    return [
      {
        id: 'llama-cpp:qwen3-4b',
        owned_by: 'llama-cpp',
        locality: 'on-device',
        is_fallback: true,
        tool_loop: { supported: true, transcript: 'wire', max_tools: 32 },
      },
    ];
  }
  async streamChat(): Promise<AsyncIterable<never>> {
    throw new Error('not used');
  }
  async revoke(): Promise<void> {}
  async close(): Promise<void> {}
}

const ENABLED: AiPreferences = { ...DEFAULT_AI_PREFERENCES, enabled: true };
const live: AiService[] = [];

async function ready(
  run: ((turn: TurnConnection['turns'][number]) => Promise<AiTurnCompletion>) | null,
  options: Partial<AiServiceOptions> = {},
): Promise<{ service: AiService; connection: TurnConnection }> {
  const connection = new TurnConnection();
  if (run) {
    connection.runTurn = (request, hooks, signal) => {
      const turn = { request, hooks, signal };
      connection.turns.push(turn);
      return run(turn);
    };
  }
  const detection: AiDetection = { installed: false, running: false, version: null, canHost: true };
  const connector: AiConnector = {
    providerName: 'Gezel',
    detect: async () => detection,
    connect: async () => connection,
    forget: async () => {},
  };
  const service = new AiService({
    connector,
    preferences: { read: async () => ENABLED, write: async () => {} },
    ...options,
  });
  live.push(service);
  await service.start();
  await settle();
  expect((await service.getStatus()).kind).to.equal('ready');
  return { service, connection };
}

function recorder(): { events: AiTurnEvent[]; emit: (event: AiTurnEvent) => void } {
  const events: AiTurnEvent[] = [];
  return { events, emit: (event) => events.push(event) };
}

const noTools = async (): Promise<AiTurnToolResult> => ({ text: 'unused' });

describe('desktop AI service: tool turns', () => {
  afterEach(async () => {
    await Promise.all(live.splice(0).map((service) => service.dispose()));
  });

  it('lists tool turns on a model only when the connection can run them', async () => {
    const without = await ready(null);
    const plain = await without.service.listModels();
    expect(plain.ok && plain.value[0]?.id).to.equal('llama-cpp:qwen3-4b');
    expect(plain.ok && plain.value[0]).to.not.have.property('toolTurns');

    const capable = await ready(async () => {
      throw new Error('no turn is run here');
    });
    const listed = await capable.service.listModels();
    expect(listed.ok && listed.value[0]?.toolTurns?.supported).to.equal(true);
    const status = await capable.service.getStatus();
    expect(status.kind === 'ready' && status.model?.toolTurns?.supported).to.equal(true);
  });

  it('says so when the provider cannot run a turn', async () => {
    const { service } = await ready(null);
    const { events, emit } = recorder();
    service.startTurn('1:a', REQUEST, emit, noTools);
    expect(events).to.have.length(1);
    expect(events[0]).to.deep.include({ kind: 'error' });
    expect((events[0] as { error: { code: string } }).error.code).to.equal('unsupported');
  });

  it('runs a turn on the selected model, routing tool calls and ending exactly once', async () => {
    const { service, connection } = await ready(async ({ hooks }) => {
      hooks.onEvent({ kind: 'delta', text: 'Mi\0lk.' });
      const result = await hooks.onToolCall(
        {
          callId: 't-1',
          name: 'read_note',
          arguments: { path: 'Todo.md' },
          ordinal: 1,
          budgetCharacters: 9000,
          contextWindow: 8192,
        },
        new AbortController().signal,
      );
      expect(result).to.deep.equal({ text: '1: - [ ] milk' });
      return COMPLETION;
    });
    const { events, emit } = recorder();
    const calls: AiTurnToolCallPayload[] = [];
    service.startTurn('1:a', REQUEST, emit, async (call) => {
      calls.push(call);
      return { text: '1: - [ ] milk' };
    });
    await settle();

    expect(connection.turns[0]!.request.model).to.equal('llama-cpp:qwen3-4b');
    expect(calls.map((call) => call.name)).to.deep.equal(['read_note']);
    expect(events).to.deep.equal([
      { kind: 'delta', text: 'Milk.' },
      { kind: 'done', completion: COMPLETION },
    ]);
    expect(service.activeChatCount).to.equal(0);
  });

  it('does not count a running tool against the model stall limit', async () => {
    const { service } = await ready(
      async ({ hooks }) => {
        await hooks.onToolCall(
          {
            callId: 't-1',
            name: 'read_note',
            arguments: {},
            ordinal: 1,
            budgetCharacters: 9000,
            contextWindow: 8192,
          },
          new AbortController().signal,
        );
        return COMPLETION;
      },
      { firstTextTimeoutMs: 25, streamIdleTimeoutMs: 25 },
    );
    const { events, emit } = recorder();
    service.startTurn('1:a', REQUEST, emit, async () => {
      await wait(90);
      return { text: 'slow but fine' };
    });
    await wait(140);
    expect(events.at(-1)).to.deep.equal({ kind: 'done', completion: COMPLETION });
  });

  it('times out a model that goes quiet, keeping what the turn had done', async () => {
    const { service } = await ready(
      ({ signal }) =>
        new Promise<AiTurnCompletion>((resolve) => {
          signal.addEventListener('abort', () =>
            resolve({ ...COMPLETION, text: '', finishReason: 'cancelled', complete: false }),
          );
        }),
      { firstTextTimeoutMs: 20, streamIdleTimeoutMs: 20 },
    );
    const { events, emit } = recorder();
    service.startTurn('1:a', REQUEST, emit, noTools);
    await wait(80);
    expect(events).to.have.length(1);
    const [event] = events as Array<Extract<AiTurnEvent, { kind: 'error' }>>;
    expect(event!.error.code).to.equal('timeout');
    expect(event!.append).to.deep.equal(COMPLETION.append);
  });

  it('stops on request and reports the turn as cancelled', async () => {
    const { service } = await ready(
      ({ signal }) =>
        new Promise<AiTurnCompletion>((resolve) => {
          signal.addEventListener('abort', () =>
            resolve({ ...COMPLETION, text: 'Mi', finishReason: 'cancelled', complete: false }),
          );
        }),
    );
    const { events, emit } = recorder();
    service.startTurn('1:a', REQUEST, emit, noTools);
    await settle();
    service.cancelTurn('1:a');
    await settle();
    expect(events).to.have.length(1);
    expect(events[0]).to.deep.equal({
      kind: 'done',
      completion: { ...COMPLETION, text: 'Mi', finishReason: 'cancelled', complete: false },
    });
  });

  it('reports a failed turn with its code and the transcript it had reached', async () => {
    const { service } = await ready(async () => {
      throw Object.assign(new Error('The conversation no longer fits.'), {
        code: 'context_length_exceeded',
        transcript: COMPLETION.append.slice(0, 1),
      });
    });
    const { events, emit } = recorder();
    service.startTurn('1:a', REQUEST, emit, noTools);
    await settle();
    const [event] = events as Array<Extract<AiTurnEvent, { kind: 'error' }>>;
    expect(event!.kind).to.equal('error');
    expect(event!.error.code).to.equal('budget-exceeded');
    expect(event!.append).to.deep.equal(COMPLETION.append.slice(0, 1));
  });

  it('shares the request budget and the key space with chats', async () => {
    const { service } = await ready(() => new Promise<AiTurnCompletion>(() => undefined), {
      maxConcurrentChats: 1,
    });
    const first = recorder();
    service.startTurn('1:a', REQUEST, first.emit, noTools);
    const again = recorder();
    service.startTurn('1:a', REQUEST, again.emit, noTools);
    const second = recorder();
    service.startTurn('1:b', REQUEST, second.emit, noTools);
    expect((again.events[0] as { error: { code: string } }).error.code).to.equal('unknown');
    expect((second.events[0] as { error: { code: string } }).error.code).to.equal(
      'budget-exceeded',
    );
    expect(first.events).to.deep.equal([]);
  });
});
