/**
 * Desktop IPC channels for git, speech and AI (see `ipc-channels.ts`).
 *
 * Git handlers answer bad input with a typed failure result rather than an
 * exception, and the speech and AI handlers check requests against the wire
 * policies in this package, so their arguments pass through to the handler
 * (`wireCheckedByHandler`); the table fixes their names and arity. Results
 * the preload re-parses (most of AI and speech) are `unknown` here, which is
 * what crosses the boundary; the rest are typed from the API they serve.
 */

import type { DocBlocksHostGitAPI, GitCloneProgress, GitResult, GitStatus } from './git.js';
import { hostChannel, hostEvent } from './ipc-channels.js';
import type { ElectronWorkspaceInfo } from './types.js';
import { wireCheckedByHandler } from './host-channels.js';

type Resolves<F> = F extends (...args: never[]) => Promise<infer T> ? T : never;
const handlerChecks = wireCheckedByHandler;
const one = [handlerChecks] as const;
const two = [handlerChecks, handlerChecks] as const;
const three = [handlerChecks, handlerChecks, handlerChecks] as const;

// ── git ────────────────────────────────────────────────────────────

type Git = DocBlocksHostGitAPI;
export const GIT_CHANNELS = {
  capabilities: hostChannel('git:capabilities', []).returns<Resolves<Git['capabilities']>>(),
  detectRepo: hostChannel('git:detectRepo', one).returns<Resolves<Git['detectRepo']>>(),
  grantExpandedRepo: hostChannel('git:grantExpandedRepo', two, 1).returns<
    Resolves<Git['grantExpandedRepo']>
  >(),
  init: hostChannel('git:init', one).returns<Resolves<Git['init']>>(),
  status: hostChannel('git:status', one).returns<Resolves<Git['status']>>(),
  stage: hostChannel('git:stage', two).returns<Resolves<Git['stage']>>(),
  unstage: hostChannel('git:unstage', two).returns<Resolves<Git['unstage']>>(),
  discard: hostChannel('git:discard', two).returns<Resolves<Git['discard']>>(),
  commit: hostChannel('git:commit', three, 1).returns<Resolves<Git['commit']>>(),
  push: hostChannel('git:push', two, 1).returns<Resolves<Git['push']>>(),
  pull: hostChannel('git:pull', one).returns<Resolves<Git['pull']>>(),
  fetch: hostChannel('git:fetch', one).returns<Resolves<Git['fetch']>>(),
  listBranches: hostChannel('git:listBranches', one).returns<Resolves<Git['listBranches']>>(),
  createBranch: hostChannel('git:createBranch', three, 1).returns<Resolves<Git['createBranch']>>(),
  checkoutBranch: hostChannel('git:checkoutBranch', two).returns<Resolves<Git['checkoutBranch']>>(),
  log: hostChannel('git:log', two, 1).returns<Resolves<Git['log']>>(),
  commitFiles: hostChannel('git:commitFiles', two).returns<Resolves<Git['commitFiles']>>(),
  readFileAtRevision: hostChannel('git:readFileAtRevision', three).returns<
    Resolves<Git['readFileAtRevision']>
  >(),
  listRemotes: hostChannel('git:listRemotes', one).returns<Resolves<Git['listRemotes']>>(),
  /** `(url, operationId)`; progress arrives as `GIT_EVENTS.cloneProgress`. */
  clone: hostChannel('git:clone', two).returns<GitResult<ElectronWorkspaceInfo | null>>(),
  cloneCancel: hostChannel('git:clone:cancel', one).returns<void>(),
  createPullRequest: hostChannel('git:createPullRequest', one).returns<
    Resolves<Git['createPullRequest']>
  >(),
  /** `(repositoryId, subscriptionId)`; changes arrive as `GIT_EVENTS.status`. */
  statusSubscribe: hostChannel('git:status:subscribe', two).returns<unknown>(),
  statusUnsubscribe: hostChannel('git:status:unsubscribe', two).returns<unknown>(),
} as const;

export const GIT_EVENTS = {
  status: hostEvent<{ subscriptionId: string; status: GitStatus }>('git:status:event'),
  cloneProgress: hostEvent<GitCloneProgress & { operationId: string }>('git:clone:progress'),
} as const;

// ── speech ─────────────────────────────────────────────────────────

export const SPEECH_CHANNELS = {
  status: hostChannel('speech:status', []).returns<unknown>(),
  catalog: hostChannel('speech:catalog', []).returns<unknown>(),
  getPreferences: hostChannel('speech:getPreferences', []).returns<unknown>(),
  setPreferences: hostChannel('speech:setPreferences', one).returns<unknown>(),
  prepare: hostChannel('speech:prepare', one).returns<unknown>(),
  removeModel: hostChannel('speech:removeModel', one).returns<unknown>(),
  /** `(requestId, modelId)`; progress arrives as `SPEECH_EVENTS.install`. */
  installStart: hostChannel('speech:install:start', two).returns<void>(),
  installCancel: hostChannel('speech:install:cancel', one).returns<void>(),
  transcribe: hostChannel('speech:transcribe', one).returns<unknown>(),
  /** `(requestId, request)`; audio arrives as `SPEECH_EVENTS.synthesize`. */
  synthesizeStart: hostChannel('speech:synthesize:start', two).returns<void>(),
  synthesizeCancel: hostChannel('speech:synthesize:cancel', one).returns<void>(),
} as const;

export const SPEECH_EVENTS = {
  status: hostEvent<unknown>('speech:status'),
  install: hostEvent<unknown>('speech:install:event'),
  synthesize: hostEvent<unknown>('speech:synthesize:event'),
} as const;

// ── AI ─────────────────────────────────────────────────────────────

/**
 * The prefix of the AI channels Gezel's app kit defines and serves itself
 * (status, preferences, models and their downloads, catalogs, chat and tool
 * turns): main's `registerAiHostIpc` and the preload's `createAiHostBridge`
 * both take it from here. The kit owns those names, so they are not repeated
 * below; this table holds only what DocBlocks adds under the same prefix.
 */
export const AI_KIT_CHANNEL_PREFIX = 'ai';

export const AI_CHANNELS = {
  deviceFit: hostChannel('ai:deviceFit', []).returns<unknown>(),
  checkFacts: hostChannel('ai:checkFacts', one).returns<unknown>(),
  imagesAccess: hostChannel('ai:images:access', []).returns<unknown>(),
  imagesRequestAccess: hostChannel('ai:images:requestAccess', []).returns<unknown>(),
  imagesModels: hostChannel('ai:images:models', []).returns<unknown>(),
  imagesStyles: hostChannel('ai:images:styles', []).returns<unknown>(),
  imagesRemoveStyle: hostChannel('ai:images:removeStyle', one).returns<unknown>(),
  imagesRemove: hostChannel('ai:images:remove', one).returns<unknown>(),
  imagesGetPreferences: hostChannel('ai:images:getPreferences', []).returns<unknown>(),
  imagesSetPreferences: hostChannel('ai:images:setPreferences', one).returns<unknown>(),
  imagesGenerateStart: hostChannel('ai:images:generate:start', two).returns<void>(),
  imagesGenerateCancel: hostChannel('ai:images:generate:cancel', one).returns<void>(),
  imagesInstallStart: hostChannel('ai:images:install:start', two).returns<void>(),
  imagesInstallCancel: hostChannel('ai:images:install:cancel', one).returns<void>(),
  imagesInstallStyleStart: hostChannel('ai:images:install-style:start', two).returns<void>(),
  imagesInstallStyleCancel: hostChannel('ai:images:install-style:cancel', one).returns<void>(),
} as const;

/** main → renderer. Payloads are re-parsed by the preload before they reach a page. */
export const AI_EVENTS = {
  imagesAccess: hostEvent<unknown>('ai:images:access'),
  imagesGenerate: hostEvent<unknown>('ai:images:generate:event'),
  imagesInstall: hostEvent<unknown>('ai:images:install:event'),
  imagesInstallStyle: hostEvent<unknown>('ai:images:install-style:event'),
} as const;
