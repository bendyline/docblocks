/**
 * `@bendyline/docblocks-engine/ai`: the AI pipelines without any UI.
 *
 * These are the same functions the editor's panels call — request builders,
 * reply readers, repairs and retries — so something other than the editor can
 * drive them: the docbench task pack scores models on exactly what a person
 * would be shown. Every function takes an `ai: { chat }` with the
 * `DocBlocksHostAiAPI` contract, so any transport that honours it works.
 *
 * Nothing here needs a window: no React, no DOM, no editor package. What a
 * pipeline needs from the editor comes in as an argument (`validateMermaid`,
 * `editing`). `@bendyline/docblocks-react/ai` re-exports all of this and adds
 * the runs that need a browser (Auto-create presentation video).
 */

export { chatOnce, type ChatApi, type ChatOutcome } from './chat-once.js';

// Ask as a working assistant: one turn in which the model reads a workspace
// through tools and proposes changes. Needs an `ai: { runTurn }`; the
// workspace is an interface, so a folder of fixtures serves as well as the
// app's open one.
export {
  ASK_TURN_INSTRUCTIONS,
  askTurnContext,
  startAskTurn,
  type AskTurnFacts,
  type AskTurnResult,
  type AskTurnRun,
  type AskTurnUpdate,
} from './ask-turn.js';
export {
  ASK_TOOLS,
  createAskSources,
  createAskToolRunner,
  type AskSources,
  type AskStep,
  type AskToolContext,
} from './ask-tools.js';
export {
  acceptChange,
  applyNoteEdits,
  createChangeStore,
  lineChanges,
  type AcceptOutcome,
  type ChangeRunner,
  type ChangeStore,
  type ChangeTarget,
  type EditChange,
  type NoteEdit,
  type StagedChange,
} from './ask-changes.js';
// Ask in a workspace: one question at a time, grounded in its notes.
export type {
  AskChat,
  AskTools,
  AskTurn,
  AskTurnStatus,
  WorkspaceAskSession,
} from './workspace-ask.js';
export {
  createIndexAskWorkspace,
  findFolder,
  findNote,
  type AskHit,
  type AskNote,
  type AskWorkspace,
} from './ask-workspace.js';

// Review
export {
  AI_REVIEW_DOCUMENT_CHARACTERS,
  REVIEW_PASSES,
  applyAiReviewFinding,
  findUniqueExcerpt,
  parseAiReviewResponse,
  type AiReviewFinding,
  type AiReviewParse,
} from './ai-assistant.js';
export {
  REVIEW_TOO_LONG_MESSAGE,
  numberReviewFindings,
  readReviewReply,
  reviewDocument,
  reviewStepRequest,
  startReviewRun,
  type ReviewReply,
  type ReviewReplyResult,
  type ReviewResult,
  type ReviewRun,
  type ReviewStart,
  type ReviewStep,
} from './review-run.js';
export { reviewFindingLimit } from './review-parts.js';
export {
  AI_REVIEW_STYLES,
  AI_REVIEW_STYLE_DEFINITIONS,
  isAiReviewStyle,
  type AiReviewStyle,
  type AiReviewStyleDefinition,
} from './review-styles.js';

// Writing
export {
  AI_INSTRUCTION_CHARACTERS,
  AI_REWRITE_SELECTION_CHARACTERS,
  buildDraftContinuation,
  buildDraftRequest,
  sanitizeGeneratedMarkdown,
  type AiDraftMode,
} from './ai-assistant.js';
export {
  draftToApply,
  runDraft,
  settleDraft,
  type DraftResult,
  type SettledDraft,
} from './draft-run.js';

// Study budgets and narration limits the pipelines size themselves by
export { studyBudget } from './study-sections.js';
export { MAX_NARRATION_CHARACTERS } from './narration-text.js';

// Pictures
export {
  drawDiagram,
  drawIdea,
  findIdeas,
  illustrateDocument,
  realizeDiagram,
  startIllustrationRun,
  usableDesignModel,
  type DiagramOutcome,
  type DrawIdeaOptions,
  type FindIdeasOutcome,
  type IdeaToDraw,
  type IllustratedPick,
  type IllustrateDocumentEvent,
  type IllustrateDocumentOptions,
  type IllustrateDocumentResult,
  type IllustrationEvent,
  type IllustrationRun,
} from './illustrate-pipeline.js';
export { promptBudget, type PlanPick, type PromptBudget } from './illustrate-prompts.js';
export {
  PICTURE_MIN_SCORE,
  WORDS_PER_PICTURE,
  buildPictureRatingRequest,
  parsePictureRating,
  pictureAllowance,
  ratePicture,
  type PictureRating,
  type PictureRatingOutcome,
} from './picture-rating.js';
export { segmentPassages, type Passage } from './illustrate-passages.js';
export {
  ILLUSTRATION_MIN_CONTEXT,
  canDrawIllustrations,
  extractSvg,
  illustrationTokens,
  inventedNumbers,
  realizeIllustration,
  type IllustrationOptions,
  type PictureOutcome,
} from './illustration.js';
export {
  checkBriefGrounding,
  designPrompt,
  parseBrief,
  realizeDesign,
  type DesignBrief,
} from './design-brief.js';
export type { CompiledDiagram } from './diagram-compile.js';
export type { DiagramKind, DiagramSpec } from './diagram-spec.js';

// Study aids
export {
  MIN_STUDY_CHARACTERS,
  generateStudyAid,
  type StudyOptions,
  type StudyOutcome,
} from './study-pipeline.js';

// Study cards kept with each section (Squisq's protocol; this is the transport)
export {
  generateStudyCards,
  studyModel,
  studyModelLimits,
  type StudyModelInfo,
} from './study-ai.js';

// Presentations
export {
  refinePresentationPlan,
  suggestDocumentSlides,
  type RefinePresentationOptions,
  type SuggestDocumentSlidesOptions,
  type SuggestDocumentSlidesResult,
} from './presentation-ai.js';

// Narration
export { rewriteNarration } from './narration-rewrite.js';

// Clean up notes: the quick pass and the per-paragraph AI tidy
export {
  cleanSpokenText,
  cleanUpNotes,
  cleanUpNotesQuickly,
  type CleanUpNotesProgress,
  type CleanUpNotesResult,
  type QuickCleanupResult,
} from './notes-cleanup.js';

// AI charts: the rules that list sound charts of a table, the facts each
// shows, and the planner call that picks and words them (Insert diagram).
export {
  chartSignature,
  enumerateCharts,
  signatureMatches,
  type ChartCandidate,
  type ChartFamily,
  type ChartRecipe,
  type ChartTemplate,
} from './chart-candidates.js';
export { chartFacts, plotRecipe, proseValue, type ChartFacts } from './chart-facts.js';
export {
  DEFAULT_CHART_PLAN,
  acceptPick,
  alreadyDrawn,
  buildChartPlanRequest,
  chartCandidates,
  chartMenu,
  chartPicks,
  checkClaims,
  checkWording,
  describeRecipe,
  fallbackCharts,
  parseChartPlan,
  planCharts,
  type ChartMenuItem,
  type ChartPlanOutcome,
  type ChartPlanVariant,
  type PlannedChart,
} from './chart-plan.js';
export { profileTable, type ColumnProfile, type TableProfile } from './chart-profile.js';
export {
  findDataSources,
  hasChartableData,
  loadFileSource,
  type DataSource,
  type DrawnChart,
  type FileDataSource,
  type TableDataSource,
} from './chart-sources.js';

// What the pipelines take from their host: the editor's source-editing helpers
// (pictures are placed with them) and somewhere to write accepted changes.
export type { InsertionContext, MarkdownSourceEditing } from './source-editing.js';
export type { DescribedTask, PageWrites } from './page-writes.js';
export {
  planInsertions,
  type InsertionPlan,
  type PendingInsertion,
} from './illustrate-passages.js';
