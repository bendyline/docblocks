import { expect } from 'chai';
import {
  providerTurnEvent,
  providerTurnRunner,
  type AiTurnCompletion,
  type AiTurnRequest,
  type AiTurnToolCallPayload,
} from '@bendyline/docblocks/host';
import type { GezelApp, RunTurnInput } from '@bendyline/gezel-app-sdk';
import { toAiModelList, type KitModelEntry } from '@bendyline/gezel-app-kit/host';

/**
 * The phone's tool turns run through core's `providerTurnRunner`; the
 * desktop's run through the app kit's host, whose own tests cover them.
 */
type GezelTurnClient = Pick<GezelApp, 'runTurn'>;
const gezelTurnRunner = (client: GezelTurnClient) =>
  providerTurnRunner((input, options) => client.runTurn(input, options));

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
    const entries: KitModelEntry[] = [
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
