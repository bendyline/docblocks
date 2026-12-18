import { expect } from 'chai';
import {
  AI_TURN_LIMITS,
  parseAiTurnEvent,
  parseAiTurnMessages,
  parseAiTurnRequest,
  parseAiTurnTool,
  parseAiTurnToolCall,
  parseAiTurnToolResult,
} from '../src/host/ai-turns.js';
import { parseAiModelInfoList } from '../src/host/ai-wire-policy.js';

const READ_NOTE = Object.freeze({
  name: 'read_note',
  description: 'Read a note by its path.',
  parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
});

const REQUEST = Object.freeze({
  instructions: 'You help with notes.',
  history: [],
  input: 'What is on my list?',
  tools: [READ_NOTE],
});

const TRANSCRIPT = Object.freeze([
  { role: 'user', content: 'Read it.' },
  {
    role: 'assistant',
    content: '',
    toolCalls: [{ id: 'call_1', name: 'read_note', arguments: '{"path":"Todo.md"}' }],
  },
  { role: 'tool', toolCallId: 'call_1', content: '1: - [ ] milk' },
  { role: 'assistant', content: 'Milk.' },
]);

describe('parseAiTurnRequest', () => {
  it('accepts a turn with tools, history, context and limits', () => {
    const request = {
      ...REQUEST,
      model: 'llama-cpp:gemma4-e4b-q4',
      history: TRANSCRIPT,
      context: 'Today is Thursday.',
      limits: { maxToolCalls: 12, maxOutputTokens: 2048 },
      conversationId: 'chat-2026-12-03',
    };
    expect(parseAiTurnRequest(request)).to.deep.equal(request);
    expect(parseAiTurnRequest(REQUEST)).to.deep.equal(REQUEST);
  });

  it('rejects unknown fields rather than dropping them', () => {
    expect(parseAiTurnRequest({ ...REQUEST, temperature: 0.2 })).to.equal(null);
    expect(parseAiTurnRequest({ ...REQUEST, limits: { maxRounds: 3 } })).to.equal(null);
    expect(parseAiTurnRequest({ ...REQUEST, tools: [{ ...READ_NOTE, handler: 'x' }] })).to.equal(
      null,
    );
  });

  it('bounds the message, the roster and the conversation id', () => {
    expect(parseAiTurnRequest({ ...REQUEST, input: '' })).to.equal(null);
    expect(
      parseAiTurnRequest({ ...REQUEST, input: 'x'.repeat(AI_TURN_LIMITS.inputCharacters + 1) }),
    ).to.equal(null);
    const many = Array.from({ length: AI_TURN_LIMITS.tools + 1 }, (_unused, index) => ({
      ...READ_NOTE,
      name: `tool_${index}`,
    }));
    expect(parseAiTurnRequest({ ...REQUEST, tools: many })).to.equal(null);
    expect(parseAiTurnRequest({ ...REQUEST, tools: [READ_NOTE, READ_NOTE] })).to.equal(null);
    expect(parseAiTurnRequest({ ...REQUEST, conversationId: 'short' })).to.equal(null);
    expect(parseAiTurnRequest({ ...REQUEST, limits: { maxToolCalls: 500 } })).to.equal(null);
  });
});

describe('parseAiTurnTool', () => {
  it('needs a snake_case name and an object schema', () => {
    expect(parseAiTurnTool({ ...READ_NOTE, core: true, timeoutMs: 5000 })).to.deep.equal({
      ...READ_NOTE,
      core: true,
      timeoutMs: 5000,
    });
    expect(parseAiTurnTool({ ...READ_NOTE, name: 'ReadNote' })).to.equal(null);
    expect(parseAiTurnTool({ ...READ_NOTE, parameters: { type: 'string' } })).to.equal(null);
    expect(parseAiTurnTool({ ...READ_NOTE, description: '' })).to.equal(null);
    expect(parseAiTurnTool({ ...READ_NOTE, timeoutMs: 10 })).to.equal(null);
  });

  it('refuses a schema too large to template into a prompt', () => {
    const properties = Object.fromEntries(
      Array.from({ length: 2000 }, (_unused, index) => [`field_${index}`, { type: 'string' }]),
    );
    expect(parseAiTurnTool({ ...READ_NOTE, parameters: { type: 'object', properties } })).to.equal(
      null,
    );
  });
});

describe('parseAiTurnMessages', () => {
  it('carries a returned transcript back unchanged', () => {
    expect(parseAiTurnMessages(TRANSCRIPT)).to.deep.equal(TRANSCRIPT);
  });

  it('rejects roles and shapes a transcript never holds', () => {
    expect(parseAiTurnMessages([{ role: 'system', content: 'x' }])).to.equal(null);
    expect(parseAiTurnMessages([{ role: 'tool', content: 'orphan' }])).to.equal(null);
    expect(parseAiTurnMessages([{ role: 'assistant', content: '', toolCalls: [] }])).to.equal(null);
    expect(parseAiTurnMessages([{ role: 'user', content: 'x', extra: 1 }])).to.equal(null);
    expect(
      parseAiTurnMessages(
        Array.from({ length: AI_TURN_LIMITS.historyEntries + 1 }, () => ({
          role: 'user',
          content: 'x',
        })),
      ),
    ).to.equal(null);
  });
});

describe('tool calls and results', () => {
  const call = {
    callId: 'turn-1',
    name: 'read_note',
    arguments: { path: 'Todo.md' },
    ordinal: 1,
    budgetCharacters: 9000,
    contextWindow: 16384,
  };

  it('accepts a call and rejects one with extra or malformed fields', () => {
    expect(parseAiTurnToolCall(call)).to.deep.equal(call);
    expect(parseAiTurnToolCall({ ...call, signal: {} })).to.equal(null);
    expect(parseAiTurnToolCall({ ...call, arguments: 'x' })).to.equal(null);
    expect(parseAiTurnToolCall({ ...call, ordinal: 0 })).to.equal(null);
    expect(parseAiTurnToolCall({ ...call, name: 'Read Note' })).to.equal(null);
  });

  it('accepts a result, a failure, and a request to end the turn', () => {
    expect(parseAiTurnToolResult({ text: 'ok' })).to.deep.equal({ text: 'ok' });
    expect(parseAiTurnToolResult({ text: 'No such note.', isError: true })).to.deep.equal({
      text: 'No such note.',
      isError: true,
    });
    expect(
      parseAiTurnToolResult({ text: 'Staged.', endTurn: { text: 'Proposed.' } }),
    ).to.deep.equal({ text: 'Staged.', endTurn: { text: 'Proposed.' } });
    expect(parseAiTurnToolResult({ text: 'ok', endTurn: true })).to.deep.equal({
      text: 'ok',
      endTurn: true,
    });
  });

  it('bounds a result and rejects unknown fields', () => {
    expect(
      parseAiTurnToolResult({ text: 'x'.repeat(AI_TURN_LIMITS.toolResultCharacters + 1) }),
    ).to.equal(null);
    expect(parseAiTurnToolResult({ text: 'ok', images: [] })).to.equal(null);
    expect(parseAiTurnToolResult({ text: 'ok', endTurn: { reply: 'x' } })).to.equal(null);
  });
});

describe('parseAiTurnEvent', () => {
  const completion = {
    text: 'Milk.',
    model: 'llama-cpp:fixture',
    finishReason: 'stop',
    usage: { promptTokens: 120, completionTokens: 4 },
    append: TRANSCRIPT,
    complete: true,
  };

  it('accepts every kind of event', () => {
    const events = [
      {
        kind: 'started',
        contextWindow: 16384,
        maxOutputTokens: null,
        toolListing: 'compact',
        history: { kept: 4, trimmed: 0, condensed: 1 },
      },
      {
        kind: 'progress',
        progress: { phase: 'prefill', percent: 40, outputTokens: null, tokensPerSecond: null },
      },
      { kind: 'delta', text: 'Mi' },
      { kind: 'notice', message: 'The engine restarted.' },
      {
        kind: 'tool-finished',
        callId: 'turn-1',
        name: 'read_note',
        isError: false,
        durationMs: 12.5,
        truncated: false,
      },
      { kind: 'context', usedTokens: 900, window: 16384 },
      { kind: 'done', completion },
      { kind: 'done', completion: { ...completion, finishReason: 'end-turn', usage: null } },
      {
        kind: 'error',
        error: { code: 'budget-exceeded', message: 'The conversation no longer fits.' },
        append: TRANSCRIPT.slice(0, 1),
      },
    ];
    for (const event of events) expect(parseAiTurnEvent(event), event.kind).to.deep.equal(event);
  });

  it('rejects an unknown kind, an unknown finish reason and an extra field', () => {
    expect(parseAiTurnEvent({ kind: 'tool-started', callId: 'x' })).to.equal(null);
    expect(
      parseAiTurnEvent({ kind: 'done', completion: { ...completion, finishReason: 'tool_limit' } }),
    ).to.equal(null);
    expect(parseAiTurnEvent({ kind: 'delta', text: 'x', extra: true })).to.equal(null);
    expect(parseAiTurnEvent({ kind: 'context', usedTokens: 1, window: 0 })).to.equal(null);
  });
});

describe('tool turns on a model', () => {
  const model = {
    id: 'llama-cpp:fixture',
    label: 'Fixture',
    local: true,
    contextWindow: 131072,
    isDefault: true,
  };

  it('reads whether a model can run tool turns and its launched window', () => {
    const capable = {
      ...model,
      launchContextWindow: 16384,
      toolTurns: { supported: true, maxTools: 32, transcript: 'wire', reliability: 'unverified' },
    };
    expect(parseAiModelInfoList([capable])).to.deep.equal([capable]);
    expect(parseAiModelInfoList([model])).to.deep.equal([model]);
  });

  it('rejects a malformed capability instead of guessing', () => {
    expect(
      parseAiModelInfoList([{ ...model, toolTurns: { supported: true, maxTools: 32 } }]),
    ).to.equal(null);
    expect(parseAiModelInfoList([{ ...model, launchContextWindow: 0 }])).to.equal(null);
  });
});
