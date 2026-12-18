/**
 * Tool turns: one chat turn the host's AI runs to its end while the renderer
 * runs the tools.
 *
 * The renderer sends instructions, the conversation so far, the new message
 * and a tool roster. The host runs every round of the model. Each time the
 * model calls a tool the host asks the renderer to run it, because the tools
 * read what only the renderer has: the open document's unsaved text, the
 * workspace index, the active storage provider. Nothing about the
 * conversation is kept by the host; a finished turn returns the transcript
 * entries to append, and the renderer sends them back next time.
 *
 * Like the rest of `host.ai`, this names no provider.
 */
import type { AiChatProgress, AiError, AiResult } from './ai.js';
import { parseAiChatProgress, parseAiError } from './ai-wire-policy.js';
import { HOST_WIRE_LIMITS, isBoundedString } from './wire-policy.js';

export const AI_TURN_LIMITS = Object.freeze({
  tools: 32,
  toolDescriptionCharacters: 1_000,
  /** A tool's argument schema, serialized. */
  toolSchemaCharacters: 16 * 1024,
  toolTimeoutMs: 300_000,
  instructionsCharacters: 65_536,
  inputCharacters: 32_768,
  contextCharacters: 32_768,
  historyEntries: 512,
  /** Every transcript entry together; a transcript carries whole tool results. */
  historyCharacters: 4 * 1024 * 1024,
  toolCallsPerMessage: 32,
  argumentsCharacters: 256 * 1024,
  toolResultCharacters: 80_000,
  endTextCharacters: 2_000,
  maxToolCalls: 96,
  maxOutputTokens: 1_000_000,
  identifierCharacters: 128,
  durationMs: 24 * 60 * 60 * 1000,
});

const TOOL_NAME = /^[a-z][a-z0-9_]{1,63}$/;
const CONVERSATION_ID = /^[A-Za-z0-9_-]{8,128}$/;
const TOOL_LISTINGS: ReadonlySet<string> = new Set(['full', 'compact', 'core']);
const FINISH_REASONS: ReadonlySet<string> = new Set([
  'stop',
  'length',
  'cancelled',
  'tool-limit',
  'end-turn',
]);

/** A tool offered to the model for a turn. */
export interface AiTurnTool {
  /** snake_case, 2-64 characters. A host may refuse names it reserves. */
  readonly name: string;
  readonly description: string;
  /** JSON Schema for the arguments; an object schema. */
  readonly parameters: Readonly<Record<string, unknown>>;
  /** How long one call may run. Hosts default to a minute. */
  readonly timeoutMs?: number;
  /** Kept when the host shrinks the roster to fit a small context window. */
  readonly core?: boolean;
}

export interface AiTurnToolCallRecord {
  readonly id: string;
  readonly name: string;
  /** The arguments as the model wrote them: JSON text. */
  readonly arguments: string;
}

/**
 * One transcript entry. The renderer never builds assistant or tool entries:
 * it keeps what a turn returned and sends it back unchanged, which is what
 * lets a host reuse its prompt cache.
 */
export type AiTurnMessage =
  | { readonly role: 'user'; readonly content: string }
  | {
      readonly role: 'assistant';
      readonly content: string;
      readonly toolCalls?: readonly AiTurnToolCallRecord[];
    }
  | { readonly role: 'tool'; readonly toolCallId: string; readonly content: string };

export interface AiTurnRequest {
  /** Opaque provider model id. Omitted means "the host's current choice". */
  readonly model?: string;
  /** The system prompt. Keep it identical across a conversation's turns. */
  readonly instructions: string;
  readonly history: readonly AiTurnMessage[];
  readonly input: string;
  /** Facts that change every turn, such as today's date. Sent with the message. */
  readonly context?: string;
  readonly tools: readonly AiTurnTool[];
  readonly limits?: {
    /** Tool calls before the model is asked to answer. */
    readonly maxToolCalls?: number;
    readonly maxOutputTokens?: number;
  };
  /** Ties consecutive turns to one prompt cache. The host stores nothing under it. */
  readonly conversationId?: string;
}

export type AiTurnFinishReason = 'stop' | 'length' | 'cancelled' | 'tool-limit' | 'end-turn';

export interface AiTurnCompletion {
  readonly text: string;
  readonly model: string;
  readonly finishReason: AiTurnFinishReason;
  readonly usage: { readonly promptTokens: number; readonly completionTokens: number } | null;
  /** Entries to append to the conversation, the user entry first. */
  readonly append: readonly AiTurnMessage[];
  /** False when the turn stopped part way; the entries are still true. */
  readonly complete: boolean;
}

export type AiTurnEvent =
  | {
      readonly kind: 'started';
      /** The window the model runs with on this device, in tokens. */
      readonly contextWindow: number;
      readonly maxOutputTokens: number | null;
      /** How much of each tool's description the model was shown. */
      readonly toolListing: 'full' | 'compact' | 'core';
      /** How the sent history was fitted to the window. */
      readonly history: {
        readonly kept: number;
        readonly trimmed: number;
        readonly condensed: number;
      };
    }
  | { readonly kind: 'progress'; readonly progress: AiChatProgress }
  | { readonly kind: 'delta'; readonly text: string }
  | { readonly kind: 'notice'; readonly message: string }
  | {
      readonly kind: 'tool-finished';
      readonly callId: string;
      readonly name: string;
      readonly isError: boolean;
      readonly durationMs: number;
      /** The result was longer than the window had room for, and was cut. */
      readonly truncated: boolean;
    }
  | { readonly kind: 'context'; readonly usedTokens: number; readonly window: number }
  | { readonly kind: 'done'; readonly completion: AiTurnCompletion }
  | {
      readonly kind: 'error';
      readonly error: AiError;
      /** What the turn had produced before it failed; a tool may already have run. */
      readonly append?: readonly AiTurnMessage[];
    };

/** One call the model made, as it crosses to the renderer. */
export interface AiTurnToolCallPayload {
  readonly callId: string;
  readonly name: string;
  readonly arguments: Readonly<Record<string, unknown>>;
  /** 1 for the turn's first call. */
  readonly ordinal: number;
  /**
   * Characters of result the context window has room for. A longer result is
   * cut, so a tool that can page should return a whole first part within this.
   */
  readonly budgetCharacters: number;
  readonly contextWindow: number;
}

export interface AiTurnToolCall extends AiTurnToolCallPayload {
  /**
   * Registers a listener for when the call runs out of time or the turn is
   * stopped. A function, not an `AbortSignal`: a host bridge can carry a
   * function between its isolated worlds and cannot carry a signal. See
   * {@link aiTurnToolSignal}.
   */
  onCancel(listener: () => void): void;
}

/** An `AbortSignal` for one tool call, made in the caller's own realm. */
export function aiTurnToolSignal(call: Pick<AiTurnToolCall, 'onCancel'>): AbortSignal {
  const controller = new AbortController();
  call.onCancel(() => controller.abort());
  return controller.signal;
}

export interface AiTurnToolResult {
  readonly text: string;
  /** The tool ran and failed; `text` says why, for the model to read. */
  readonly isError?: boolean;
  /** End the turn after this result; `text` gives the turn's reply. */
  readonly endTurn?: boolean | { readonly text: string };
}

export interface AiTurnHandlers {
  onEvent(event: AiTurnEvent): void;
  /** Runs one tool call. A rejection is reported to the model as a failed call. */
  onToolCall(call: AiTurnToolCall): Promise<AiTurnToolResult>;
}

export interface AiTurnHandle {
  /** Resolves once, with what the `done` or `error` event carried. */
  readonly done: Promise<AiResult<AiTurnCompletion>>;
  /** Stops the turn. It still ends with `done`, `finishReason: 'cancelled'`. */
  cancel(): void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function within(
  value: Record<string, unknown>,
  required: readonly string[],
  optional: readonly string[] = [],
): boolean {
  const allowed = new Set([...required, ...optional]);
  for (const key of Object.keys(value)) if (!allowed.has(key)) return false;
  return required.every((key) => Object.prototype.hasOwnProperty.call(value, key));
}

function isCount(value: unknown, maximum: number, minimum = 0): value is number {
  return (
    typeof value === 'number' && Number.isInteger(value) && value >= minimum && value <= maximum
  );
}

const isId = (value: unknown): value is string =>
  isBoundedString(value, AI_TURN_LIMITS.identifierCharacters, 1);

/** The serialized size of a JSON value, or null when it cannot be serialized. */
function jsonCharacters(value: unknown): number | null {
  try {
    const text = JSON.stringify(value);
    return typeof text === 'string' ? text.length : null;
  } catch {
    return null;
  }
}

export function parseAiTurnTool(value: unknown): AiTurnTool | null {
  if (!isRecord(value)) return null;
  if (!within(value, ['name', 'description', 'parameters'], ['timeoutMs', 'core'])) return null;
  if (typeof value.name !== 'string' || !TOOL_NAME.test(value.name)) return null;
  if (!isBoundedString(value.description, AI_TURN_LIMITS.toolDescriptionCharacters, 1)) return null;
  if (!isRecord(value.parameters) || value.parameters.type !== 'object') return null;
  const size = jsonCharacters(value.parameters);
  if (size === null || size > AI_TURN_LIMITS.toolSchemaCharacters) return null;
  if (
    value.timeoutMs !== undefined &&
    !isCount(value.timeoutMs, AI_TURN_LIMITS.toolTimeoutMs, 1_000)
  )
    return null;
  if (value.core !== undefined && typeof value.core !== 'boolean') return null;
  return {
    name: value.name,
    description: value.description,
    parameters: value.parameters,
    ...(value.timeoutMs === undefined ? {} : { timeoutMs: value.timeoutMs }),
    ...(value.core === undefined ? {} : { core: value.core }),
  };
}

function parseToolCallRecord(value: unknown): AiTurnToolCallRecord | null {
  if (!isRecord(value) || !within(value, ['id', 'name', 'arguments'])) return null;
  if (!isId(value.id) || !isBoundedString(value.name, 64, 1)) return null;
  if (!isBoundedString(value.arguments, AI_TURN_LIMITS.argumentsCharacters)) return null;
  return { id: value.id, name: value.name, arguments: value.arguments };
}

export function parseAiTurnMessage(value: unknown): AiTurnMessage | null {
  if (!isRecord(value)) return null;
  const content = value.content;
  if (!isBoundedString(content, AI_TURN_LIMITS.historyCharacters)) return null;
  if (value.role === 'user') {
    return within(value, ['role', 'content']) ? { role: 'user', content } : null;
  }
  if (value.role === 'tool') {
    if (!within(value, ['role', 'content', 'toolCallId']) || !isId(value.toolCallId)) return null;
    return { role: 'tool', toolCallId: value.toolCallId, content };
  }
  if (value.role !== 'assistant' || !within(value, ['role', 'content'], ['toolCalls'])) return null;
  if (value.toolCalls === undefined) return { role: 'assistant', content };
  if (
    !Array.isArray(value.toolCalls) ||
    value.toolCalls.length === 0 ||
    value.toolCalls.length > AI_TURN_LIMITS.toolCallsPerMessage
  )
    return null;
  const toolCalls: AiTurnToolCallRecord[] = [];
  for (const entry of value.toolCalls) {
    const call = parseToolCallRecord(entry);
    if (!call) return null;
    toolCalls.push(call);
  }
  return { role: 'assistant', content, toolCalls };
}

/** A transcript within the entry and size bounds, or null. */
export function parseAiTurnMessages(value: unknown): AiTurnMessage[] | null {
  if (!Array.isArray(value) || value.length > AI_TURN_LIMITS.historyEntries) return null;
  const messages: AiTurnMessage[] = [];
  let characters = 0;
  for (const entry of value) {
    const message = parseAiTurnMessage(entry);
    if (!message) return null;
    characters += message.content.length;
    if ('toolCalls' in message && message.toolCalls) {
      for (const call of message.toolCalls) characters += call.arguments.length;
    }
    if (characters > AI_TURN_LIMITS.historyCharacters) return null;
    messages.push(message);
  }
  return messages;
}

export function parseAiTurnRequest(value: unknown): AiTurnRequest | null {
  if (!isRecord(value)) return null;
  if (
    !within(
      value,
      ['instructions', 'history', 'input', 'tools'],
      ['model', 'context', 'limits', 'conversationId'],
    )
  )
    return null;
  if (
    value.model !== undefined &&
    !isBoundedString(value.model, HOST_WIRE_LIMITS.identifierCharacters, 1)
  )
    return null;
  if (!isBoundedString(value.instructions, AI_TURN_LIMITS.instructionsCharacters)) return null;
  if (!isBoundedString(value.input, AI_TURN_LIMITS.inputCharacters, 1)) return null;
  if (
    value.context !== undefined &&
    !isBoundedString(value.context, AI_TURN_LIMITS.contextCharacters)
  )
    return null;
  const history = parseAiTurnMessages(value.history);
  if (!history) return null;
  if (!Array.isArray(value.tools) || value.tools.length > AI_TURN_LIMITS.tools) return null;
  const tools: AiTurnTool[] = [];
  const names = new Set<string>();
  for (const entry of value.tools) {
    const tool = parseAiTurnTool(entry);
    if (!tool || names.has(tool.name)) return null;
    names.add(tool.name);
    tools.push(tool);
  }
  let limits: AiTurnRequest['limits'];
  if (value.limits !== undefined) {
    if (!isRecord(value.limits) || !within(value.limits, [], ['maxToolCalls', 'maxOutputTokens']))
      return null;
    const { maxToolCalls, maxOutputTokens } = value.limits;
    if (maxToolCalls !== undefined && !isCount(maxToolCalls, AI_TURN_LIMITS.maxToolCalls))
      return null;
    if (
      maxOutputTokens !== undefined &&
      !isCount(maxOutputTokens, AI_TURN_LIMITS.maxOutputTokens, 1)
    )
      return null;
    limits = {
      ...(maxToolCalls === undefined ? {} : { maxToolCalls }),
      ...(maxOutputTokens === undefined ? {} : { maxOutputTokens }),
    };
  }
  if (
    value.conversationId !== undefined &&
    (typeof value.conversationId !== 'string' || !CONVERSATION_ID.test(value.conversationId))
  )
    return null;
  return {
    ...(value.model === undefined ? {} : { model: value.model as string }),
    instructions: value.instructions,
    history,
    input: value.input,
    ...(value.context === undefined ? {} : { context: value.context as string }),
    tools,
    ...(limits === undefined ? {} : { limits }),
    ...(value.conversationId === undefined
      ? {}
      : { conversationId: value.conversationId as string }),
  };
}

export function parseAiTurnToolCall(value: unknown): AiTurnToolCallPayload | null {
  if (!isRecord(value)) return null;
  if (
    !within(value, ['callId', 'name', 'arguments', 'ordinal', 'budgetCharacters', 'contextWindow'])
  )
    return null;
  if (!isId(value.callId) || typeof value.name !== 'string' || !TOOL_NAME.test(value.name))
    return null;
  if (!isRecord(value.arguments)) return null;
  const size = jsonCharacters(value.arguments);
  if (size === null || size > AI_TURN_LIMITS.argumentsCharacters) return null;
  if (!isCount(value.ordinal, AI_TURN_LIMITS.maxToolCalls + 1, 1)) return null;
  if (!isCount(value.budgetCharacters, AI_TURN_LIMITS.toolResultCharacters, 1)) return null;
  if (!isCount(value.contextWindow, 8_000_000, 1)) return null;
  return {
    callId: value.callId,
    name: value.name,
    arguments: value.arguments,
    ordinal: value.ordinal,
    budgetCharacters: value.budgetCharacters,
    contextWindow: value.contextWindow,
  };
}

export function parseAiTurnToolResult(value: unknown): AiTurnToolResult | null {
  if (!isRecord(value) || !within(value, ['text'], ['isError', 'endTurn'])) return null;
  if (!isBoundedString(value.text, AI_TURN_LIMITS.toolResultCharacters)) return null;
  if (value.isError !== undefined && typeof value.isError !== 'boolean') return null;
  let endTurn: AiTurnToolResult['endTurn'];
  if (value.endTurn !== undefined) {
    if (typeof value.endTurn === 'boolean') endTurn = value.endTurn;
    else if (
      isRecord(value.endTurn) &&
      within(value.endTurn, ['text']) &&
      isBoundedString(value.endTurn.text, AI_TURN_LIMITS.endTextCharacters)
    )
      endTurn = { text: value.endTurn.text };
    else return null;
  }
  return {
    text: value.text,
    ...(value.isError === undefined ? {} : { isError: value.isError }),
    ...(endTurn === undefined ? {} : { endTurn }),
  };
}

function parseUsage(value: unknown): AiTurnCompletion['usage'] | undefined {
  if (value === null) return null;
  if (!isRecord(value) || !within(value, ['promptTokens', 'completionTokens'])) return undefined;
  if (
    !isCount(value.promptTokens, Number.MAX_SAFE_INTEGER) ||
    !isCount(value.completionTokens, Number.MAX_SAFE_INTEGER)
  )
    return undefined;
  return { promptTokens: value.promptTokens, completionTokens: value.completionTokens };
}

export function parseAiTurnCompletion(value: unknown): AiTurnCompletion | null {
  if (!isRecord(value)) return null;
  if (!within(value, ['text', 'model', 'finishReason', 'usage', 'append', 'complete'])) return null;
  if (!isBoundedString(value.text, HOST_WIRE_LIMITS.documentCharacters)) return null;
  if (!isBoundedString(value.model, HOST_WIRE_LIMITS.identifierCharacters)) return null;
  if (typeof value.finishReason !== 'string' || !FINISH_REASONS.has(value.finishReason))
    return null;
  const usage = parseUsage(value.usage);
  if (usage === undefined) return null;
  const append = parseAiTurnMessages(value.append);
  if (!append || typeof value.complete !== 'boolean') return null;
  return {
    text: value.text,
    model: value.model,
    finishReason: value.finishReason as AiTurnFinishReason,
    usage,
    append,
    complete: value.complete,
  };
}

export function parseAiTurnEvent(value: unknown): AiTurnEvent | null {
  if (!isRecord(value) || typeof value.kind !== 'string') return null;
  switch (value.kind) {
    case 'started': {
      if (!within(value, ['kind', 'contextWindow', 'maxOutputTokens', 'toolListing', 'history']))
        return null;
      if (!isCount(value.contextWindow, 8_000_000, 1)) return null;
      if (
        value.maxOutputTokens !== null &&
        !isCount(value.maxOutputTokens, AI_TURN_LIMITS.maxOutputTokens, 1)
      )
        return null;
      if (typeof value.toolListing !== 'string' || !TOOL_LISTINGS.has(value.toolListing))
        return null;
      const history = value.history;
      if (!isRecord(history) || !within(history, ['kept', 'trimmed', 'condensed'])) return null;
      const limit = AI_TURN_LIMITS.historyEntries;
      if (
        !isCount(history.kept, limit) ||
        !isCount(history.trimmed, limit) ||
        !isCount(history.condensed, limit)
      )
        return null;
      return {
        kind: 'started',
        contextWindow: value.contextWindow,
        maxOutputTokens: value.maxOutputTokens as number | null,
        toolListing: value.toolListing as 'full' | 'compact' | 'core',
        history: { kept: history.kept, trimmed: history.trimmed, condensed: history.condensed },
      };
    }
    case 'progress': {
      if (!within(value, ['kind', 'progress'])) return null;
      const progress = parseAiChatProgress(value.progress);
      return progress ? { kind: 'progress', progress } : null;
    }
    case 'delta':
      return within(value, ['kind', 'text']) && isBoundedString(value.text, 16 * 1024)
        ? { kind: 'delta', text: value.text }
        : null;
    case 'notice':
      return within(value, ['kind', 'message']) &&
        isBoundedString(value.message, HOST_WIRE_LIMITS.messageCharacters)
        ? { kind: 'notice', message: value.message }
        : null;
    case 'tool-finished': {
      if (!within(value, ['kind', 'callId', 'name', 'isError', 'durationMs', 'truncated']))
        return null;
      if (!isId(value.callId) || !isBoundedString(value.name, 64, 1)) return null;
      if (typeof value.isError !== 'boolean' || typeof value.truncated !== 'boolean') return null;
      if (
        typeof value.durationMs !== 'number' ||
        !Number.isFinite(value.durationMs) ||
        value.durationMs < 0 ||
        value.durationMs > AI_TURN_LIMITS.durationMs
      )
        return null;
      return {
        kind: 'tool-finished',
        callId: value.callId,
        name: value.name,
        isError: value.isError,
        durationMs: value.durationMs,
        truncated: value.truncated,
      };
    }
    case 'context':
      return within(value, ['kind', 'usedTokens', 'window']) &&
        isCount(value.usedTokens, Number.MAX_SAFE_INTEGER) &&
        isCount(value.window, 8_000_000, 1)
        ? { kind: 'context', usedTokens: value.usedTokens, window: value.window }
        : null;
    case 'done': {
      if (!within(value, ['kind', 'completion'])) return null;
      const completion = parseAiTurnCompletion(value.completion);
      return completion ? { kind: 'done', completion } : null;
    }
    case 'error': {
      if (!within(value, ['kind', 'error'], ['append'])) return null;
      const error = parseAiError(value.error);
      if (!error) return null;
      if (value.append === undefined) return { kind: 'error', error };
      const append = parseAiTurnMessages(value.append);
      return append ? { kind: 'error', error, append } : null;
    }
    default:
      return null;
  }
}
