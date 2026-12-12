import assert from 'node:assert/strict';
import { connectEmbeddingRuntime, type GezelRuntimePlugin } from '@bendyline/gezel-capacitor';
import type {
  AiChatEvent,
  AiTurnEvent,
  AiTurnRequest,
  AiTurnToolCall,
} from '@bendyline/docblocks/host';
import {
  GezelTurnError,
  type EmbeddingConnection,
  type RunTurnInput,
  type RunTurnOptions,
  type RunTurnResult,
} from '@bendyline/gezel-app-sdk/browser';
import { createMobileAi } from '../src/ai/host';

const MODEL = 'llama-cpp:fixture';

/** The SDK's turn call, scripted; `tools` are the handlers the host gave it. */
type ScriptedTurn = (input: RunTurnInput, options: RunTurnOptions) => Promise<RunTurnResult>;

/**
 * A phone whose Gezel runtime is the pinned one. With `turns`, its listing
 * says the model can run a tool turn and the SDK's turn call is `turns`, as a
 * runtime with tool turns behaves; without, it is the runtime as published
 * before them.
 */
function phone(turns?: ScriptedTurn) {
  const calls: string[] = [];
  const runtime: GezelRuntimePlugin = {
    providers: async () => ({
      providers: [
        {
          id: 'llama-cpp',
          name: 'Local',
          locality: 'on-device',
          availability: 'available',
          contextTokens: 16_384,
          maxOutputTokens: 2048,
          capabilities: {
            text: true,
            tools: false,
            images: false,
            structuredOutput: false,
            foregroundOnly: true,
          },
        },
      ],
    }),
    listModels: async () => ({
      models: [{ id: 'fixture', name: 'Fixture', sizeBytes: 4, contextTokens: 16_384 }],
    }),
    generate: async (input) => {
      calls.push(`generate:${input.messages.at(-1)?.content ?? ''}`);
      return { text: 'Hello!', stopReason: 'stop' };
    },
    cancel: async () => {},
    addListener: async () => ({ remove: async () => {} }),
    releaseModel: async () => {},
    prepareProvider: async () => {},
    cancelProviderPreparation: async () => {},
    importModel: async () => ({ model: null }),
    selectModel: async () => {
      throw new Error('unexpected');
    },
    removeModel: async () => {},
    resolveModelSource: async () => {
      throw new Error('unexpected');
    },
    cancelModelSourceResolution: async () => {},
    listModelDownloads: async () => ({ downloads: [] }),
    startModelDownload: async () => {
      throw new Error('unexpected');
    },
    resumeModelDownload: async () => {
      throw new Error('unexpected');
    },
    cancelModelDownload: async () => {},
    removeModelDownload: async () => {},
  };
  let preferences: unknown = { enabled: true, model: MODEL, reviewMode: 'explicit' };
  const host = createMobileAi({
    load: async (): Promise<EmbeddingConnection> => {
      const connection = connectEmbeddingRuntime(runtime, { pollIntervalMs: 10 });
      if (!turns) return connection;
      const list = connection.models.list.bind(connection.models);
      connection.models.list = async (options) =>
        (await list(options)).map((model) =>
          model.id === MODEL
            ? {
                ...model,
                tool_loop: {
                  supported: true,
                  transcript: 'wire',
                  max_tools: 32,
                  reliability: 'unverified',
                },
                launch_context_window: 16_384,
              }
            : model,
        );
      connection.app.runTurn = (input, options) => turns(input, options ?? {});
      return connection;
    },
    readPreferences: () => preferences,
    writePreferences: (value) => {
      preferences = value;
    },
    requestTimeoutMs: 1_000,
    busyRetryDelaysMs: [1, 1],
    heldRetryDelaysMs: [1],
  });
  return { ...host, calls };
}

const request: AiTurnRequest = {
  instructions: 'You help with notes.',
  history: [],
  input: 'What is on my todo list?',
  context: 'Today is 2026-12-05.',
  tools: [
    {
      name: 'read_note',
      description: 'Read one note.',
      parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
      core: true,
    },
  ],
};

const transcript: RunTurnResult['transcript'] = [
  { role: 'user', content: 'What is on my todo list?' },
  {
    role: 'assistant',
    content: '',
    toolCalls: [{ id: 't1-1', name: 'read_note', arguments: '{"path":"Todo.md"}' }],
  },
  { role: 'tool', toolCallId: 't1-1', content: '1: - [ ] milk' },
  { role: 'assistant', content: 'Milk.' },
];

/** A turn that reads one note, then answers. */
const readsThenAnswers: ScriptedTurn = async (input, options) => {
  options.onEvent?.({
    type: 'turn.started',
    turnId: 'turn-0001',
    protocol: 1,
    model: MODEL,
    contextWindow: 16_384,
    maxOutputTokens: null,
    toolListing: 'full',
    history: { kept: 0, trimmed: 0, condensed: 0 },
  });
  const result = await input.tools![0]!.handler(
    { path: 'Todo.md' },
    {
      callId: 't1-1',
      signal: options.signal ?? new AbortController().signal,
      turnId: 'turn-0001',
      ordinal: 1,
      budgetChars: 9_000,
      contextWindow: 16_384,
    },
  );
  assert.deepEqual(result, { content: '1: - [ ] milk' });
  options.onEvent?.({ type: 'delta', content: 'Milk.' });
  return {
    turnId: 'turn-0001',
    text: 'Milk.',
    finishReason: 'stop',
    usage: { inputTokens: 120, outputTokens: 3 },
    transcript,
    complete: true,
  };
};

describe('mobile tool turns', () => {
  it('offers no tool turn on a runtime that cannot run one, and refuses one', async () => {
    const f = phone();
    const models = await f.ai.models();
    assert.ok(models.ok);
    assert.equal(models.value[0]?.toolTurns, undefined);
    const events: AiTurnEvent[] = [];
    const result = await f.ai.runTurn!(request, {
      onEvent: (event) => events.push(event),
      onToolCall: async () => ({ text: 'never' }),
    }).done;
    assert.equal(result.ok, false);
    assert.equal(!result.ok && result.error.code, 'unsupported');
    assert.equal(events.at(-1)?.kind, 'error');
  });

  it('runs a turn through Gezel, handing each tool call to the renderer', async () => {
    let seen: Parameters<ScriptedTurn>[0] | undefined;
    const f = phone(async (input, options) => {
      seen = input;
      return readsThenAnswers(input, options);
    });
    const models = await f.ai.models();
    assert.ok(models.ok);
    assert.deepEqual(models.value[0]?.toolTurns, {
      supported: true,
      maxTools: 32,
      transcript: 'wire',
      reliability: 'unverified',
    });
    assert.equal(models.value[0]?.launchContextWindow, 16_384);

    const events: AiTurnEvent[] = [];
    const calls: AiTurnToolCall[] = [];
    const result = await f.ai.runTurn!(request, {
      onEvent: (event) => events.push(event),
      onToolCall: async (call) => {
        calls.push(call);
        return { text: '1: - [ ] milk' };
      },
    }).done;

    assert.ok(result.ok);
    assert.equal(result.value.text, 'Milk.');
    assert.equal(result.value.finishReason, 'stop');
    assert.deepEqual(result.value.usage, { promptTokens: 120, completionTokens: 3 });
    assert.deepEqual(result.value.append, transcript);
    assert.equal(seen?.model, MODEL);
    assert.equal(seen?.context, 'Today is 2026-12-05.');
    assert.equal(seen?.tools?.[0]?.core, true);
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0]?.arguments, { path: 'Todo.md' });
    assert.equal(calls[0]?.budgetCharacters, 9_000);
    assert.deepEqual(
      events.map((event) => event.kind),
      ['started', 'delta', 'done'],
    );
    assert.equal(f.calls.length, 0, 'a turn never falls back to plain generation');
  });

  it('keeps one conversation at a time: a chat waits for the turn', async () => {
    let answerTool!: () => void;
    const toolWaiting = new Promise<void>((resolve) => {
      answerTool = resolve;
    });
    let toolStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      toolStarted = resolve;
    });
    const f = phone(readsThenAnswers);
    const turn = f.ai.runTurn!(request, {
      onEvent: () => {},
      onToolCall: async () => {
        toolStarted();
        await toolWaiting;
        return { text: '1: - [ ] milk' };
      },
    });
    await started;
    const chatEvents: AiChatEvent[] = [];
    const chat = f.ai.chat(
      { purpose: 'write', messages: [{ role: 'user', content: 'Hello' }] },
      (event) => chatEvents.push(event),
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(chatEvents[0]?.kind, 'progress', 'the chat says it is waiting');
    assert.deepEqual(f.calls, [], 'and has not reached the engine');
    answerTool();
    assert.ok((await turn.done).ok);
    assert.ok((await chat.done).ok);
    assert.deepEqual(f.calls, ['generate:Hello']);
  });

  it('stops a turn while a tool runs and still reports what it had done', async () => {
    const f = phone(async (input, options) => {
      const signal = options.signal!;
      await input.tools![0]!.handler(
        { path: 'Todo.md' },
        {
          callId: 't1-1',
          signal,
          turnId: 'turn-0001',
          ordinal: 1,
          budgetChars: 9_000,
          contextWindow: 16_384,
        },
      );
      assert.ok(signal.aborted);
      return {
        turnId: 'turn-0001',
        text: '',
        finishReason: 'cancelled',
        usage: null,
        transcript: transcript.slice(0, 2),
        complete: false,
      };
    });
    let cancelled = false;
    const handle = f.ai.runTurn!(request, {
      onEvent: () => {},
      onToolCall: (call) =>
        new Promise((resolve) => {
          call.onCancel(() => {
            cancelled = true;
            resolve({ text: 'late' });
          });
          handle.cancel();
        }),
    });
    const result = await handle.done;
    assert.ok(result.ok);
    assert.equal(result.value.finishReason, 'cancelled');
    assert.equal(result.value.complete, false);
    // What the turn had done comes back once the embedding passes a stopped
    // turn's own result through; the pinned SDK answers the stop with an
    // abort instead, so an empty transcript is accepted here until it moves.
    if (result.value.append.length > 0)
      assert.deepEqual(result.value.append, transcript.slice(0, 2));
    assert.ok(cancelled, 'the running tool heard the stop');
  });

  it('reports a failed turn with the transcript it had reached', async () => {
    const f = phone(async () => {
      throw new GezelTurnError('The model stopped.', {
        code: 'engine_failure',
        transcript: transcript.slice(0, 1),
      });
    });
    const events: AiTurnEvent[] = [];
    const result = await f.ai.runTurn!(request, {
      onEvent: (event) => events.push(event),
      onToolCall: async () => ({ text: 'never' }),
    }).done;
    assert.equal(result.ok, false);
    const last = events.at(-1);
    assert.equal(last?.kind, 'error');
    assert.deepEqual(last?.kind === 'error' ? last.append : null, transcript.slice(0, 1));
  });
});
