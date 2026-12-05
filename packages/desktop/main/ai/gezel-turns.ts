/**
 * Tool turns through Gezel: its engine runs every round of the model, and each
 * tool call comes back here to be run by the renderer that asked for the turn.
 *
 * The SDK call is described structurally below, not imported, so DocBlocks
 * still builds and runs against a Gezel SDK that predates it. Such an SDK
 * has no `runTurn`, the connection then offers none, and its models report no
 * tool turns: Ask keeps answering the way it did before.
 */
import { AI_TURN_LIMITS, parseAiChatProgress } from '@bendyline/docblocks/host';
import type {
  AiTurnCompletion,
  AiTurnEvent,
  AiTurnFinishReason,
  AiTurnMessage,
  AiTurnRequest,
  AiTurnToolCallPayload,
  AiTurnToolResult,
} from '@bendyline/docblocks/host';

export interface ProviderTurnRequest extends Omit<AiTurnRequest, 'model'> {
  readonly model: string;
}

/** Everything a turn reports before it ends. */
export type ProviderTurnEvent = Exclude<AiTurnEvent, { kind: 'done' | 'error' }>;

export interface ProviderTurnHooks {
  onEvent(event: ProviderTurnEvent): void;
  onToolCall(call: AiTurnToolCallPayload, signal: AbortSignal): Promise<AiTurnToolResult>;
}

export type ProviderTurnRunner = (
  request: ProviderTurnRequest,
  hooks: ProviderTurnHooks,
  signal: AbortSignal,
) => Promise<AiTurnCompletion>;

interface GezelToolContext {
  readonly callId: string;
  readonly signal: AbortSignal;
  readonly ordinal: number;
  readonly budgetChars: number;
  readonly contextWindow: number;
}

interface GezelTurnTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  timeoutMs?: number;
  core?: boolean;
  handler(
    args: Record<string, unknown>,
    context: GezelToolContext,
  ): Promise<{ content: string; isError?: boolean; endTurn?: boolean | { text: string } }>;
}

interface GezelTurnEvent {
  readonly type: string;
  readonly [key: string]: unknown;
}

interface GezelTurnResult {
  readonly text: string;
  readonly finishReason: string;
  readonly usage: { readonly inputTokens: number; readonly outputTokens: number } | null;
  readonly transcript: readonly AiTurnMessage[];
  readonly complete: boolean;
}

interface TurnCapableApp {
  runTurn(
    input: {
      model: string;
      instructions: string;
      messages: readonly AiTurnMessage[];
      input: string;
      context?: string;
      tools: GezelTurnTool[];
      limits?: { maxToolCalls?: number; maxOutputTokens?: number };
      conversationId?: string;
    },
    options: { signal?: AbortSignal; onEvent?(event: GezelTurnEvent): void },
  ): Promise<GezelTurnResult>;
}

const FINISH_REASONS: ReadonlyMap<string, AiTurnFinishReason> = new Map([
  ['stop', 'stop'],
  ['length', 'length'],
  ['cancelled', 'cancelled'],
  ['tool_limit', 'tool-limit'],
  ['end_turn', 'end-turn'],
]);

function count(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

/** One of Gezel's turn events as the renderer reads it; null for those it does not. */
export function toTurnEvent(event: GezelTurnEvent): ProviderTurnEvent | null {
  switch (event.type) {
    case 'turn.started': {
      const window = count(event.contextWindow);
      const history = event.history as Record<string, unknown> | undefined;
      const listing = event.toolListing;
      if (!window || (listing !== 'full' && listing !== 'compact' && listing !== 'core'))
        return null;
      return {
        kind: 'started',
        contextWindow: window,
        maxOutputTokens: count(event.maxOutputTokens) || null,
        toolListing: listing,
        history: {
          kept: count(history?.kept) ?? 0,
          trimmed: count(history?.trimmed) ?? 0,
          condensed: count(history?.condensed) ?? 0,
        },
      };
    }
    case 'progress': {
      const progress = parseAiChatProgress(event.progress);
      return progress ? { kind: 'progress', progress } : null;
    }
    case 'delta':
      return typeof event.content === 'string' && event.content
        ? { kind: 'delta', text: event.content }
        : null;
    case 'notice':
      return typeof event.message === 'string'
        ? { kind: 'notice', message: event.message.slice(0, 2_000) }
        : null;
    case 'tool.finished':
      return typeof event.callId === 'string' && typeof event.name === 'string'
        ? {
            kind: 'tool-finished',
            callId: event.callId,
            name: event.name,
            isError: event.isError === true,
            durationMs:
              typeof event.durationMs === 'number' && event.durationMs >= 0 ? event.durationMs : 0,
            truncated: event.truncated === true,
          }
        : null;
    case 'context': {
      const used = count(event.usedTokens);
      const window = count(event.window);
      return used !== null && window ? { kind: 'context', usedTokens: used, window } : null;
    }
    default:
      return null;
  }
}

/** The transcript a failed turn had produced, when the provider's error carries one. */
export function partialTranscript(error: unknown): readonly AiTurnMessage[] | undefined {
  const transcript = (error as { transcript?: unknown } | null)?.transcript;
  return Array.isArray(transcript) ? (transcript as readonly AiTurnMessage[]) : undefined;
}

/** A turn runner over Gezel's app client, or undefined when its SDK has no tool turns. */
export function gezelTurnRunner(app: unknown): ProviderTurnRunner | undefined {
  const client = app as Partial<TurnCapableApp> | null;
  if (typeof client?.runTurn !== 'function') return undefined;
  return async (request, hooks, signal) => {
    let model = request.model;
    const result = await client.runTurn!(
      {
        model: request.model,
        instructions: request.instructions,
        messages: request.history,
        input: request.input,
        ...(request.context ? { context: request.context } : {}),
        ...(request.limits ? { limits: { ...request.limits } } : {}),
        ...(request.conversationId ? { conversationId: request.conversationId } : {}),
        tools: request.tools.map((tool) => ({
          name: tool.name,
          description: tool.description,
          inputSchema: { ...tool.parameters },
          ...(tool.timeoutMs === undefined ? {} : { timeoutMs: tool.timeoutMs }),
          ...(tool.core ? { core: true } : {}),
          handler: async (args, context) => {
            const outcome = await hooks.onToolCall(
              {
                callId: context.callId,
                name: tool.name,
                arguments: args,
                ordinal: context.ordinal,
                budgetCharacters: Math.max(
                  1,
                  Math.min(Math.floor(context.budgetChars), AI_TURN_LIMITS.toolResultCharacters),
                ),
                contextWindow: context.contextWindow,
              },
              context.signal,
            );
            return {
              content: outcome.text,
              ...(outcome.isError ? { isError: true } : {}),
              ...(outcome.endTurn ? { endTurn: outcome.endTurn } : {}),
            };
          },
        })),
      },
      {
        signal,
        onEvent: (event) => {
          if (event.type === 'turn.started' && typeof event.model === 'string' && event.model) {
            model = event.model;
          }
          const mapped = toTurnEvent(event);
          if (mapped) hooks.onEvent(mapped);
        },
      },
    );
    return {
      text: result.text,
      model,
      finishReason: FINISH_REASONS.get(result.finishReason) ?? 'stop',
      usage: result.usage
        ? {
            promptTokens: count(result.usage.inputTokens) ?? 0,
            completionTokens: count(result.usage.outputTokens) ?? 0,
          }
        : null,
      append: result.transcript,
      complete: result.complete,
    };
  };
}
