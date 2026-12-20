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
 * The shapes, limits and parsers are Gezel's app kit port, re-exported so
 * `@bendyline/docblocks/host` keeps its surface. Change them in the kit.
 */
export {
  AI_TURN_LIMITS,
  aiTurnToolSignal,
  parseAiTurnCompletion,
  parseAiTurnEvent,
  parseAiTurnMessage,
  parseAiTurnMessages,
  parseAiTurnRequest,
  parseAiTurnTool,
  parseAiTurnToolCall,
  parseAiTurnToolResult,
} from '@bendyline/gezel-app-kit';
export type {
  AiTurnCompletion,
  AiTurnEvent,
  AiTurnFinishReason,
  AiTurnHandle,
  AiTurnHandlers,
  AiTurnMessage,
  AiTurnRequest,
  AiTurnTool,
  AiTurnToolCall,
  AiTurnToolCallPayload,
  AiTurnToolCallRecord,
  AiTurnToolResult,
} from '@bendyline/gezel-app-kit';
