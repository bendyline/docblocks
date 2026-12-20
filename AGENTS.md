# AGENTS.md

Guidance for Codex (and any other AI coding agent) working in this repo. Read this first; the conventions below are load-bearing.

## What DocBlocks is

A markdown document editor and management platform that ships from one npm-workspaces monorepo to **five delivery surfaces**:

- **Site** (`packages/site`) — a Vite/React demo of the shell, deployed to GitHub Pages
- **Desktop** (`packages/desktop`) — an Electron app for macOS / Windows / Linux
- **VS Code extension** (`packages/vscode`) — a custom editor for `*.md` files plus a Setup pane
- **Mobile** (`packages/mobile`) — Capacitor for iOS and Android, mounting the shared shell
- **CLI** (`packages/cli`) — `docblocks` binary for build / serve / convert / video / mcp / parse / themes / transforms / workspace

The **site** and **desktop renderer** both mount `<DocBlocksShell>` from `@bendyline/docblocks-react` — the full chrome (file explorer, workspace picker, app menu, export pipeline). The **VS Code webview** is chrome-less: it mounts squisq's `EditorShell` directly because VS Code already provides its own file explorer, workspace, and activity bar. The actual rich-text editor in every surface is **Squisq**, published as `@bendyline/squisq*`; an optional parallel checkout lives at `..\squisq`.

## Packages

| Package            | npm name                     | Purpose                                                                                                                                                                                                                                                                                                             |
| ------------------ | ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/core`    | `@bendyline/docblocks`       | Shared types and runtime boundary schemas. Multi-entry tsup build with filesystem backends plus `/document`, `/workspace`, `/host`, and `/vscode`. **Single source of truth for wire types.**                                                                                                                       |
| `packages/react`   | `@bendyline/docblocks-react` | `<DocBlocksShell>`, `FileExplorer`, `WorkspacePicker`, `AppMenu`, `Export*`, hooks, `styles/docblocks.css`. Consumed by site + desktop renderer. (Ships no fonts — theme fonts live in `packages/site/public/fonts/`.) (VS Code webview uses squisq's `EditorShell` directly — see the editor-shell section below.) |
| `packages/cli`     | `@bendyline/docblocks-cli`   | Commander program with 9 commands. Owns format conversion through the linked Squisq CLI registry, video rendering (Playwright + ffmpeg), and the MCP server.                                                                                                                                                        |
| `packages/bench`   | `@bendyline/docblocks-bench` | Private. The docbench task pack (`docbench-pack`): runs the AI pipelines from `@bendyline/docblocks-react/ai` against a model and writes per-case outcomes for Gezel's `eval:docbench`. See [docs/docbench.md](docs/docbench.md).                                                                                   |
| `packages/vscode`  | `docblocks-vscode`           | Extension host (Node) + Vite-built React webview. Dual build: `extension.js` + `extension.web.js` for vscode.dev.                                                                                                                                                                                                   |
| `packages/desktop` | `docblocks-desktop`          | Electron — `main/` + `preload/preload.ts` + `renderer/` (Vite + React, mounts `<DocBlocksShell>`). Packaged with electron-builder.                                                                                                                                                                                  |
| `packages/site`    | `docblocks-site`             | Single-component Vite app showing `<DocBlocksShell theme="auto">`.                                                                                                                                                                                                                                                  |
| `packages/mobile`  | `docblocks-mobile`           | Capacitor shell, native workspace storage, Files/SAF folders, import, export, and sharing.                                                                                                                                                                                                                          |

## Build, test, dev commands

Node 24.18.0+ or 26+ and npm 11.19.1 required. PowerShell users — these all work as plain `npm` commands; no shell-specific syntax.

```bash
# The big green button — build, artifact/config checks, package consumers, guidance, static checks,
# unit/integration tests, and every E2E suite runnable on the current OS
npm run all

# Build
npm run build               # all packages in order: core → react → cli → vscode → desktop → site
npm run build:core          # one package (also :react, :cli, :vscode, :desktop)

# Dev
npm run dev                 # site workspace, preferring http://localhost:5220 (expects upstream builds)
npm run site                # build core + react, then start the site
npm run site:new            # same, in a browser with a throwaway profile (first-run testing)
npm run app:new             # like `npm run app`, with throwaway userData + Documents
npm run dev:desktop         # Electron + Vite concurrently on 5221
# VS Code extension: open packages/vscode in VS Code and hit F5

# Test
npm test                    # Mocha across all packages/*/test/**/*.test.ts (tsx loader)
# No package defines its own `test` script — `npm test -w <pkg>` fails with
# "Missing script". The root .mocharc.yml globs every package, and a positional
# path is ADDED to that glob rather than replacing it. To run one file:
npx mocha --no-config --require tsx --require ./packages/react/test/setup.ts <file>
npm run test:e2e            # Playwright drives the site (root config, port 5220)
npm run test:e2e:all        # all site, VS Code Web, source desktop, and packaged desktop E2E
npm run test:e2e:burn-in    # repeat, in parallel, the site E2E tests changed since main
npm run test:e2e:desktop    # Playwright + Electron launcher
npm run test:e2e:desktop:packaged # smoke the electron-builder unpacked artifact
npm run test:e2e:vscode     # Playwright + VS Code for Web (port 3100)
npm run test:perf:desktop   # desktop memory guards (heap growth, idle engines); not in the gate
# Browser E2E suites fail on unexpected console.error / uncaught page errors.
# Allow one with its reason in e2e/helpers/console-guard.ts, or per test with
# the `allowRuntimeErrors` fixture. Import `test` from the suite's own helper
# (e2e/helpers/test.ts, packages/vscode/e2e/test.ts, the desktop fixtures) —
# importing it from @playwright/test opts the spec out of the guard silently.

# Screenshot inventory for visual/UX review (not a test; writes to reports/)
npm run ux:crawl            # build the site, serve it locally, crawl and capture

# Quality gates
npm run check:dependency-governance # exact install-script allowlist + seven-day dependency cooldown
npm run check:linux-launchers # packaged AppImage/.deb desktop entries keep the Chromium sandbox
npm run typecheck           # core, react, CLI, VS Code host + webview, site, and desktop
npm run lint                # eslint flat config
npm run format:check        # prettier
npm run format              # prettier --write

# Squisq parallel dev — symlinks @bendyline/squisq* from ..\squisq
npm run link:squisq         # link
npm run dev:squisq          # link + watch
# Surfaces load linked Squisq from its dist/, not src/. `npm run app` and
# `npm run site` rebuild any linked package whose sources are newer first
# (scripts/build-linked-squisq.ts); edits made while one runs need dev:squisq.
npm run unlink:squisq       # restore registry versions
npm run test:mcp:linked     # build sibling sources, link, verify provenance/API, test MCP
npm run check:squisq-linked # require sibling links and verify MCP registry parity

# Gezel parallel dev — links desktop SDK, inference, and core, and the app kit
# (the React package's AI interface, the desktop's AI host and bridge), to
# ../gezel. The kit names the App SDK as an exact peer: move their pins together.
npm run link:gezel          # preserve registry copies and create local links
npm run check:gezel-linked  # show actual paths and verify built entry points
npm run build:gezel-linked  # rebuild SDK/inference runtime dependencies under a read lease
npm run unlink:gezel        # restore the saved registry copies, without an install
# npm run all/build refresh linked Squisq and Gezel before DocBlocks builds.
# Desktop dev startup also rebuilds linked Gezel. Restart Electron to load it.

# Release — multi-semantic-release per package
npm run release
```

Commits should follow Conventional Commits — multi-semantic-release derives version bumps from them. Nothing enforces this (no CI check, no local hook); `npx commitlint --from origin/main` checks a branch locally.

## Architecture: the seams that matter

### `DocumentSession` is the transaction boundary for active documents

`packages/core/src/document/` owns the active document lifecycle across every
surface: monotonic revisions, the single serialized commit drain, dirty/save/
error/conflict state, target transitions, retarget/delete ordering, external
observations, and close preparation. Editor instances must capture a
`{ targetKey, generation }` scope and pass it to `session.edit()` so callbacks
from an obsolete editor cannot write into a newer document.

Automatic save failures use the session's bounded retry schedule; exhaustion
remains visible as `error` with the revision still dirty. Never add an
unbounded retry loop or display manual-save success before `flush()` resolves.

Read the next document through `transitionWithLoad()` so the current revision
is frozen and flushed before the read begins. Rename and delete the active
document through `retarget()` / `delete()`; never change a save path from a
React effect cleanup. Production filesystem providers expose conditional
`commitFile()` semantics, and Electron close/reload/update flows must await the
renderer lifecycle acknowledgement before destroying the renderer.

Browser renderers attach a bounded synchronous `DocumentRecoveryJournal` to
the session. A draft is removed only after its revision is acknowledged; on
reopen, it is restored automatically only when the durable content still
matches the recorded baseline, otherwise it becomes an external conflict.
The journal lives in localStorage and refuses a record over about 1 MB
(text plus saved text, as UTF-16), so drafts of documents over about 250 KB
go to `DocumentRecoveryOverflow` (IndexedDB) instead, under the same rules.
That tier is written at most once a second while typing continues (first
draft at once, and again when the page hides or unloads), so a crash can
lose up to a second of a large document; smaller documents keep the
journal's per-keystroke write. `packages/desktop/e2e/crash-recovery.spec.ts`
kills the app mid-sentence to prove it.
DBK conflicts stage the complete external bundle until the user chooses a
branch: Keep mine preserves the complete local tree, while Reload external
atomically replaces markdown and media together.

The shell looks at the file under the open document in one place,
`useExternalDocumentObserver`, on every surface: on watch events where the
provider has them, whenever the app comes back (`subscribeRevalidationSignal`:
focus, visibility, resume, network return, first input after a quiet spell),
and on a heartbeat where native storage cannot watch. Its observation sequence
must outlive effect re-runs, because the session ignores a sequence it has
already seen. Do not add a second observer or a separate freshness timer.

Storage that cannot meet the `watch` contract can still say "something
changed": another tab wrote to the same IndexedDB workspace
(`BroadcastChannel`), or a phone's native layer saw iCloud deliver a file.
That is a change hint (`packages/core/src/filesystem/change-hints.ts`): no
path, no ordering. Hints reach consumers through the revalidation signal as
reason `storage`, which re-checks cheaply (a version check before any read)
because a hint also follows this app's own saves. A new source publishes a
hint; it does not add a listener of its own to the shell.

When the file and unsaved edits disagree, the session decides in this order.
Edits to different parts of the document are combined by itself
(`three-way-merge.ts`, line based and conservative: neighbouring lines count
as an overlap), once typing has paused, and only for a target that offers
`park()`: the text from before the merge is kept first, and the shell offers
Undo. Otherwise the conflict waits for the user, who can keep either version
or combine them by hand. A conflict no longer traps the user on a document:
leaving parks the unsaved text and takes the saved file. The session never
drops text by its own choice; keep that invariant when touching it.

Versions that are not the document live in its sidecar as conflict copies,
`<stem>_files/conflicts/<UTC stamp>-<origin>[-s]-<hash16>[ (<label>)].<ext>`
(`packages/core/src/filesystem/conflict-copies.ts`). One immutable file per
copy, every fact in the name, no manifest, deduplicated by content hash.
Origins: `sync` (set aside by a sync service), `local` and `draft` (parked by
the session), `premerge` (undo material, removed after a week). The Swift
storage layer writes `sync` copies with the same grammar;
`packages/core/test/fixtures/conflict-copy-names.json` is read by both test
suites, so change the grammar in both places or not at all. The shell surfaces
copies through `DocumentVersionsLayer` and the explorer badge; do not list
`conflicts/` as media or as documents.

Two devices saving at the same moment is the common case on synced storage,
and the sync service settles it before the session sees a disagreement: one
save becomes the file, the other a `sync` copy. That copy is the proof the two
saves never saw each other, so `DocumentVersionsLayer` offers it to the
session first (`absorbConcurrentVersion`) and only shows it for review when
the session declines. Combining needs the text both started from, which no
sync service reports; `DocumentLineage` (`packages/core/src/document/lineage.ts`)
works it out from the texts the session has held (opened, saved, taken from
outside) and refuses when it cannot defend the answer: a version saved before
the starting point existed, nothing typed here since, or a save of this
session's own that the other version does not carry. Closeness is counted in
characters, not lines, because a paragraph is one line and two devices typing
hand each other half-finished paragraphs; a version that is only a stage the
document has already passed is cleared, not queued for review. Do not combine a plain
newer file the same way: without a set-aside copy, text missing from it may
have been deleted on purpose. A version the user turned down (Undo) is kept as
`local`, never `sync`, or every device would combine it again.
`DocumentLineageStore` keeps the starting point across restarts, device-local.

Three things settle a set-aside version without a starting text, and they are
the only ones: the document already holds all of it (`holdsAllOf`: the version
plus text added, nothing reworded or removed); it only typed into a paragraph
that the document has typed further into; or the same text is already kept as
a `premerge` copy, which means some device combined or replaced it. Age alone
never settles one: an old version can still hold a paragraph that went
nowhere else. Before the layer clears any version as already included it asks
the shell to re-read the document (`checkDocument`) and asks the session
again, because a sync service sets a save aside at the moment it replaces it:
a session that has not seen the replacement would call its own lost save
"included" and delete the only copy.

The same set-aside copy decides how the session treats the version that
replaced its save. Measured from the session's last save, that version looks
as if it deleted the typing in it: combined that way the typing vanishes until
the copy puts it back, and typing on in the same paragraph becomes a conflict
the user is asked to resolve. So when storage hands over a version that was
not built on the saves made here (`DocumentLineage.parting`), the session
holds it for up to `concurrentSaveGraceMs` (2 s) as a conflict with `merging`
set, clean text included. A set-aside copy of one of those saves
(`sawSetAside`, recorded by `absorbConcurrentVersion`, which the layer calls
during a conflict for this reason) proves the two were written at the same
time, and they are combined from the text they parted at. With no copy by
then it is an ordinary newer version: taken as it is when nothing is unsaved,
combined from the last save otherwise. Never use the parting text without
that proof; a version that lacks the typing here may have removed it on
purpose. `mergeText` also takes the fuller of two versions of one paragraph
when both only added to it and one has all of the other's additions: after a
merge on each device, both hold the same typing at different stages, and
that is not a disagreement. `packages/core/test/document-lineage.test.ts`
ends with a two-device simulation of all this (a sync service that keeps one
save and sets the other aside); it must never show text vanishing from the
device that typed it, a conflict to resolve, or a version left for review.

Deleting breaks the fuller-one rule, and so does a word typed and taken out
again, which leaves a text exactly as it once was. The session therefore
combines through `DocumentLineage.merge`, never bare `mergeText`: it passes
what is known of the texts behind the two (`MergeHistory`), and the side that
already had the other's text for a paragraph and moved on from it has the
later word. Where the other version has a paragraph exactly as a text held
here had it, the text here stands. Where the text here still has a paragraph
exactly as an earlier version from the other writer had it, theirs stands,
even when theirs is back to what it was before. That second rule depends on
how the earlier version arrived: one that was the saved document (`outside`)
was certainly on its writer's screen, but one a sync service set aside
(`aside`) may have been lost on its writer's own device to the version that
replaced it. So a set-aside version counts only where the newer one plainly
goes on from it and is not simply the replacing text. Keep that distinction:
treating a lost word as a deleted one removes typing from every device.
Versions are told apart by time as well as text (`findVersion`), because the
same text saved half a minute later is another version, not a copy of the save
made here. What text cannot settle is left alone: a word that reached the
other device only as a set-aside copy, and was then deleted, can come back
once. The simulation covers typing, deleting, and both mixed; for the mixed
runs it requires only that both devices end on one text and nobody is asked.

### `FileSystemProviderV2` is the storage correctness boundary

`packages/core/src/filesystem/v2.ts` defines the byte-authoritative contract.
Every built-in provider exposes a direct v2 implementation through its
temporary v1 facade:

- `MemoryFileSystemProviderV2` — transient loose-file and DBK workspaces
- `IndexedDBFileSystemProviderV2` — browser-local persistence
- `NativeFileSystemProviderV2` — browser File System Access handles
- `ElectronFileSystemProviderV2` — renderer client for the independently
  tested `NodeWorkspaceFileSystemV2` backend

`types.ts` is now only the deprecated text-oriented compatibility facade.
New first-party storage code must call `getFileSystemProviderV2()` and may use
v1 only as an explicit compatibility fallback.

The v2 invariants are load-bearing:

- `WorkspacePath` is a branded, root-relative, forward-slash path. `''` is the
  root. Parse every user/wire value with `parseWorkspacePath()`; traversal,
  control characters, and drive-qualified paths are rejected. Root can be
  read/listed but never written, moved, or removed.
- Each path has exactly one kind and one owned byte payload. Create, replace,
  parent creation, recursive removal, missing behavior, and expected versions
  are explicit options; destinations are never overwritten by move.
- Missing `stat`/`readFile` returns `null`. Permission, quota, wrong-kind,
  conflict, corruption, and I/O failures are typed `FsError`s and must never be
  translated to absence or success. IPC sends serialized errors and rehydrates
  them in the renderer. The one bounded exception is browsing: a listing or
  watch observation that cannot read a file (a sync client holding it, an ACL)
  keeps the entry with an explicit `readIssue` and a metadata-only version
  instead of failing the whole directory. Content reads and mutation
  preconditions still throw.
- Callers branch on `capabilities`, never concrete provider classes, for
  atomicity, conditional-write strength, watch support, case behavior,
  symlinks, and durability.
- Multi-surface shells load concrete backends from the isolated
  `filesystem/{indexeddb,memory,native,electron}` subpaths. Keep provider
  constructors behind literal dynamic imports so mutually exclusive backends
  do not return to the site and desktop startup bundles.
- Watch subscriptions have a ready barrier, ordered typed events, overflow and
  error channels, and awaitable idempotent disposal. Provider `dispose()` owns
  all backend resources and permanently rejects new operations.
- Every provider runs
  `packages/core/test/helpers/filesystem-v2-conformance.ts`. A backend is not
  complete until it passes that suite plus backend-specific permission,
  containment, migration, watcher, and fault-injection tests.

UI code (in `packages/react`, `packages/site`, `packages/desktop/renderer`, and
`packages/vscode/webview`) **must not** call `indexedDB`, `node:fs`, or
`electron` directly. Electron main must re-parse paths and prove physical
workspace containment; renderer validation is not a security boundary.

Workspace-wide discovery in the shell (link picker, quick-open, search) reads
the shared in-memory index from `@bendyline/docblocks/workspace-index`, owned by
`useWorkspaceIndex` and kept current through `notifyWorkspaceChanged` and
provider watch events. Do not add new recursive walkers: on desktop every
provider read queues behind the same per-workspace lock as the user's saves.
Which entries count as documents, and which folders are skipped, lives in
`packages/core/src/filesystem/workspace-entry-rules.ts`. The index is never
persisted inside the workspace (`.docblocks/` syncs and lands in git).

On desktop and the phone apps the index's analysis and text live in a worker
over an origin-private SQLite store (Gezel's `@bendyline/gezel-retrieval` live
index), which survives relaunch and ranks passages ("Best matches"); the site
and VS Code keep the in-memory engine. Semantic search embeds through
`host.embeddings` (desktop: the bundled model in a utility process; phones:
Gezel's on-device model). Core never imports a Gezel package — the worker entry
lives in `packages/react` and each app injects it via `workspaceIndexConfig.ts`.
See [`docs/workspace-search.md`](docs/workspace-search.md).

### Ask what the host can do, never which host it is

`packages/core/src/host/capabilities.ts` is the seam. `isElectronHost()` was a
single duck-typed boolean (`globalThis.docBlocksHost?.fs`) standing in for a
dozen unrelated decisions — filesystem backend, export destinations, menu
commands, window chrome, storage warnings, git, updater — and no non-Electron
host can answer it honestly either way. It is deprecated and **lint-banned in
`packages/react/src/**`and every renderer** via`no-restricted-imports`.

Callers ask `hostSupports('revealInFileManager')`, `hasDocBlocksHost()`, or
`getHostCapabilities()`. The handful of questions that are genuinely about
product identity rather than ability — which documentation URL to open — read
`getHostEnvironment()?.surface` and say so at the call site.

**Capabilities are derived, never declared.** `deriveHostCapabilities()`
observes which bridge members are actually present, so the two can never drift
and preload/plugin version skew degrades to "unsupported" rather than a runtime
`TypeError`. A host whose `env` fails `parseHostEnvironment()` reports _nothing_
— failing closed beats half-trusting a bridge we cannot identify.

Everything optional on `DocBlocksHostAPI` is optional **in the type**. That is
deliberate: it turns "audit every call site" into a list the typechecker
produces, and it is what will make adding a mobile host a mechanical exercise.
Do not add a non-optional member unless every conceivable host must provide it.

`packages/react/test/host-capabilities-shell.test.ts` and
`packages/core/test/host-capabilities.test.ts` assert against three fixtures:
a full Electron-shaped host, a **deliberately reduced mobile-shaped host**, and
none. The middle fixture validates the model against its real future consumer
before that consumer exists — keep it in sync with the planned mobile bridge.

### `DocBlocksHostAPI` is the single seam for Electron capabilities

`packages/core/src/host/types.ts` is the canonical contract for what the desktop shell exposes to the renderer (`fs`, `workspaces`, `shell`, `ffmpeg`, `updater`, `menu`, `open-file`). The contract spans three files that must stay in sync:

```
packages/core/src/host/types.ts          ← contract
packages/desktop/main/ipc-*.ts           ← main-side handlers
packages/desktop/preload/preload.ts      ← contextBridge exposure
```

Renderer code calls `getDocBlocksHost()` / `isElectronHost()` from `@bendyline/docblocks/host` and degrades gracefully when running in a non-Electron context (site, vscode webview). **Renderer must never import `electron` or `node:*`.**

### AI is an optional Gezel sidecar behind `host.ai`

`packages/core/src/host/ai.ts` (`DocBlocksHostAiAPI`) names no provider;
`packages/react` renders it (`AiSettingsControls`, shown when
`hostSupports('aiAssist')`) and never learns what is behind it.
Its shapes, limits and wire parsers are the kit's port
(`@bendyline/gezel-app-kit`, a dependency of core), which core's `ai*.ts`
modules re-export under the same names. Core defines only what is DocBlocks'
own: review mode, its five request purposes, the fact check, images, device
fit, and the provider helpers both hosts share. Change the rest in the kit.
`AiSettingsControls` is Gezel's app kit (`@bendyline/gezel-app-kit/react`,
whose `AiHost` port `DocBlocksHostAiAPI` satisfies as it stands) in
DocBlocks' labels and styles: `docblocks.css` draws the kit's `gk-*` classes
beside DocBlocks' own rules, and the image settings are DocBlocks' own section
inside it. The knowledge catalog settings (`AiKnowledgeSettings`, in DocBlocks'
`Dialog`), the sources indicator, the `[n]` citation helpers, `chatOnce`,
`useAiKnowledge` and Ask's reference tools are the kit's too. Change those in
the kit, the words here. On desktop the host is the kit's as well:
`main/ai/ai-host.ts` builds `createKitHost` with DocBlocks' error wording, model
policy (docbench ranking, never recommending Nanbeige, Apple's measured score),
the request body docbench sends (`buildChatCompletionBody` from core), its
device check and image adapter, and `main/ipc-ai.ts` serves it with the kit's
bridge (`registerAiHostIpc`, prefix `ai`), adding only the device check, the
fact check and images. The preload is the kit's `createAiHostBridge` plus
those three. `main/ai/gezel-connector.ts` delegates consent,
standalone/private fallback, and model preparation to the SDK's
`connectDesktopEmbedding` and returns that connection as it stands, catalogs
withheld (with `knowledgeUnavailable`) where the hosted service cannot search
them. The kit's host passes the host's budgets, the request's
`knowledgeQuery`, and (for drafts only) `citations: 'numbered'` to the SDK's
`knowledgeContext`; Gezel owns retrieval validation, ranking, citations, and
evidence serialization. Each chat reports what knowledge it used
as a `knowledge` event. Drafts are checked against their passages and the
person's own text by `main/ai/fact-check.ts`, which runs Gezel's model-free
`groundText` from `@bendyline/gezel/grounding` behind `host.ai.checkFacts`.
The connection asks for `openai` plus scoped
`knowledge` access with a typed verification code. Catalog
inventory and explicit download/update/enable/remove actions use optional
`host.ai.knowledge`; every desktop chat retrieves bounded cited passages and
leaves ranking to the SDK, except a request that sets `searchKnowledge: false`
(transcript tidying, whose prompt forbids adding information). Reviews search
with the document's title and headings (`packages/react/src/Ai/review-knowledge.ts`),
never the whole prompt, which matches large catalogs by stray words. Model locality and Apple readiness come from Gezel
inventory, never provider-name heuristics or a DocBlocks native-helper probe.
Knowledge never blocks a request: missing SDK support,
a failed retrieval, or a malformed answer sends the request without passages.
The desktop pins the published Gezel inference package and App SDK exactly;
see `packages/desktop/README.md`. Three rules
are load-bearing and each has a test:

- **Opt-out starts nothing.** Settings may use the SDK to detect whether the
  person's Gezel is installed; that presence check decides whether the Gezel
  explanation and connection controls are shown. Until the user ticks the box,
  DocBlocks does not connect to Gezel, request a grant, or start its hosted
  fallback.
- **Only a gesture can prompt.** Startup and re-enabling first reuse a stored
  grant, then fall back to DocBlocks' private host. Because DocBlocks passes
  `requireVerificationCode` and omits the code handler on a silent attempt, the
  SDK refuses to register a new grant — `packages/desktop/test/gezel-connector.test.ts`
  pins that against the real SDK and a fake daemon, so an SDK upgrade that
  changed the ordering fails there rather than as an unprompted consent dialog.
- **Every stream ends exactly once** (`done` with partial text on cancel, or
  one `error`), streams are scoped to the renderer that started them, and a
  renderer that reloads or closes has its streams cancelled.

**Tool turns.** `host.ai.runTurn` (`packages/core/src/host/ai-turns.ts`) runs
one chat turn in which the provider runs every round of the model and each
tool call comes back to the renderer that asked, over the `ai:turn:*`
channels. A call carries `onCancel(listener)`, because an `AbortSignal`
cannot cross the context bridge. What surrounds Gezel's `runTurn` call (the
request, the events, the finish reasons, a failed turn's transcript) is
`providerTurnRunner` in `packages/core/src/host/ai-provider-turns.ts`, shared by
both hosts that run turns; each passes it the call itself, typed against the
SDK it pins (on desktop the app kit's host, on mobile `src/ai/host.ts`), so a
change to Gezel's turn contract fails that host's typecheck. The phone keeps
its own host: one engine with queued conversations, retries while native is
busy, and suspend and resume, none of which the kit's desktop-shaped host has. A model offers
tool turns only when the provider's listing says so (`tool_loop`, read by
`providerModelToolTurns`): an installed Gezel older than the pinned SDK lists
none, a phone lists it only for a llama.cpp model with an 8K+ window, and Ask
stays a plain chat otherwise. A turn shares the chat budget and key space (on a
phone, the one-conversation queue), ends exactly once, and its stall watchdog
waits while a tool runs. `packages/desktop/test/gezel-ask-turn.test.ts` drives
Ask's own tools through Gezel's real route on the pinned packages, so moving a
pin re-checks the contract.

The SDK is ESM-only and the main bundle is CJS, so it stays external in tsup
and is reached by dynamic `import()`; it must be a desktop **dependency** (not a
devDependency) or electron-builder leaves it out of app.asar. The grant lives in
an owner-only file under userData, never in `settings.json`. DocBlocks never uses
the OS credential store: no `safeStorage` (ESLint rejects it in main) and no
cookie encryption (`check:desktop-config` rejects it), because a keychain item
prompts for a password whenever the reading app's signature changes. A Mac
App Store build exposes the same `host.ai` seam but uses a private service in
`userData/ai/gezel`; it never discovers standalone Gezel or borrows external
model homes. The main-stamped `--docblocks-ai` switch enables that bridge.

**When the person's Gezel cannot serve, DocBlocks hosts one.** Absent, not
running, or unwilling to connect DocBlocks (declined, expired, no reusable
grant, connected apps off) all fall back to a private service under
`~/.gezel/apps/docblocks/` — the person opted into AI inside DocBlocks, which
is the consent this rests on. `@bendyline/gezel-inference` is a pinned desktop
runtime dependency and the SDK starts it in the Electron main process; a
separate Gezel connection is an optional provider switch, never a prerequisite
for the editor actions. It uses Gezel's `mode: 'in-process', inferenceOnly:
true` profile and the service's direct Fetch transport: no child Node, loopback
client connection, machine-service discovery, cloud-provider enumeration, or
standalone background systems. A running standalone Gezel that fails for any
other reason is reported, not hidden. The hosted service offers only on-device
models. Packaged builds call `@bendyline/gezel-inference/packaging` to stage the
installed service's pinned native release in `resources/gezel-native/`, verify its complete file set, SHA-256 hashes and
signatures after opt-in, and pass it as `host.nativeBinDir`. They use
`distributionProfile: 'store'` so no runtime executable download can repair a
missing or invalid payload. Preserve the native release's existing signatures
in direct distributions. MAS verifies those original pins before moving code
into `Contents/Helpers` and `Contents/Frameworks`, preserving logical resource
paths with sealed symlinks. It re-signs executables with child sandbox inheritance
and libraries without entitlements, then seals transformed hashes in the app.
Runtime authenticates the app's signature/resource seal before trusting those
hashes. Only authenticated Apple store delivery signatures allow changed hashes;
local builds must match exactly. Native locations, signatures and inheritance
remain verified in both cases.
Source builds run the engines `npm run stage:gezel-native` stages into
`packages/desktop/dist/gezel-native/` (or an absolute
`DOCBLOCKS_GEZEL_NATIVE_BIN_DIR`) with the same store profile, so they never
download an engine at runtime; `dev:desktop` warns when that payload is missing
or stale. macOS distributions support Apple Silicon only.
2.7.1 is Intel Macs' final version: never add x64 Mac targets. Its x64 update
zip stays in every `latest-mac.yml` (`packages/desktop/README.md`, "Intel Macs").
MAS requires the new native release's Apple Foundation Models helper and
llama.cpp/Metal; the old native 0.1.46 pin cannot package it. Apple Intelligence
readiness is visible, and unavailable system models cannot be selected. Store
profiles withhold MLX until a frozen Python runtime ships, so MAS packaging strips
UV (MLX's runtime Python installer) and its verifier rejects a manifest that
lists it. Gezel never downloads
weights implicitly; the Settings **Add model** gesture may request a catalog
model and shows progress while Gezel installs it.

**docbench measures models on exactly what the editor sends.** The task pack
(`packages/bench`) runs the pipelines exported from
`@bendyline/docblocks-react/ai`, with request bodies from the same
`buildChatCompletionBody` (`@bendyline/docblocks/host`) the desktop transport
uses, and Gezel's `eval:docbench` judges and scores the outcomes. Keep AI
logic headless so both can share it: the review loop lives in
`Ai/review-run.ts`, which the Review panel and the pack both drive. Changing a
prompt, a reply reader or a fixture changes what docbench measures; bump
`DOCBENCH_VERSION` in `packages/bench/src/pack.ts` when it changes a score.
See [docs/docbench.md](docs/docbench.md).

**AI slide wording is Squisq's protocol; DocBlocks only makes the calls.**
"Suggest with AI" in the presentation designer
(`packages/react/src/Presentation/presentation-ai.ts`) asks the model to
storyboard a deck's layouts and then word each slide. The prompts, the reply
schemas, and every gate on a reply (the fields, the plan's limits, grounding in
the passage, whether a drawn shape is one the passage states) live in
`presentationAuthor` in `@bendyline/squisq/transform`, shared with other
products that word decks. Do not restate a layout's rules, an item count, or a
check here: change it in Squisq, where the guide, the reader and the templates
are held to one spec (`conceptSpecs.ts`). The designer's layout names and help
are Squisq's too (`PRESENTATION_LAYOUT_LABELS`, `presentationLayoutNeeds`).
`npm run eval:ai-presentations` measures the pipeline against a real model
(not part of `npm run all`): reply shape, acceptance, whether passages with a
shape are drawn with it, and faithfulness.

**AI diagrams are compiled, never written by the model.** "Illustrate
document" and "Insert diagram" (`packages/react/src/Ai/AiDiagrams.tsx`) ask
the model for a small JSON spec per diagram (`illustrate-prompts.ts`) and
compile it deterministically (`diagram-compile.ts`) into a Mermaid fence, a
Squisq `timeline` fence, a `{[drawing]}` / `{[layout]}` block whose geometry
is computed, or — for the shapes neither can draw (Venn, 2×2 matrix, funnel,
pyramid) — an `svg` fence drawn by `diagram-svg.ts` in `currentColor` only, so
it follows the theme. Every label passes `diagram-sanitize.ts`; chart and funnel
numbers, timeline dates and most labels must appear in the source passage
(`diagram-grounding.ts`); compiled output is validated before it is offered
(`diagram-validate.ts`; SVG must pass Squisq's island sanitizer with nothing
removed). Calls run one at a time — the mobile host allows a
single operation and releases it only after `done` — carry
`purpose: 'illustrate'`, and are budgeted for a 4,096-token context. Inserts go
through Squisq's `applySourceEdits` / `insertBlockAfterCursor`, so each insert
and "Insert all" is one undo step, and a heading block lands at its section's
end at a depth that cannot capture the text after it. `npm run
eval:ai-diagrams` measures the pipeline against a real model (not part of
`npm run all`). Correct is not the same as useful: after drawing, the panel
has the model rate each picture of a suggested idea 0–100 against its passage
(`picture-rating.ts`, the call Auto-create presentation video uses to drop
pictures). One under 60 is flagged with the model's reason, "Insert all but
low-rated" leaves it out, and inserting it asks first. A picture of the
person's own idea is not rated.

**AI charts are chosen from a menu, never written by the model.** DocBlocks
finds a document's tables and data files (`chart-sources.ts`), types their
columns (`chart-profile.ts`), and lists every sound chart by rule
(`chart-candidates.ts`): no identifier plotted, no rate summed, a pie only of
parts of a whole, a line only over time, nothing from fewer than three
points. Each chart's rows come from Squisq's `applyTableQuery` with the
chart's own params, so its facts (`chart-facts.ts`) are true of the picture.
One call per source (`chart-plan.ts`) asks the model which charts of a
numbered menu matter and how to title and caption them; every number in its
wording must be one of the facts, a percentage one of the facts'
percentages, and words such as "doubled", "every month" or "positive" must
match them, or DocBlocks' templated title or caption is used; so is a title
that only names the axes ("Revenue by Region", `isLabelTitle`). The templates
are what most small models end up showing, so read their wording across the
corpus after any change to the facts. A charted table stays where it is: the
chart references it (`data=#id`), and a data file is summarized in place
(`groupBy=`, `bucket=`, `aggregate=`). Charts already in the document are not
suggested again (`chartCandidates`).
`npm run eval:ai-charts` and `npm run judge:ai-charts` measure it against
real models on `packages/bench/fixtures/ai-charts`, written by
`npm run generate:ai-chart-fixtures`.

**Analyze table…** (right-click a table, AI on) runs the same pipeline on one
table (`AiTableAnalysis.tsx`). The click is matched to the written table by its
rendered cells in Write view, or by the caret in Source view (`table-target.ts`,
`locateTableByCells` / `locateTableAtOffset`). Because the person asked about
this table, candidates are `thorough`: bars of values that differ only a little
and scatters of any two measures are offered, scored by what they show, and the
menu holds at most three scatters (`chartMenu`'s `maxScatter`). The Insert
diagram menu keeps the default rules the eval corpus is tuned to. Findings
(`table-findings.ts`) cite column summaries (`K1`…) and chart facts (`C1`…).
Every number one writes must be a cell of the table or one of those facts,
with row labels and headers read past as names ("Qwen 3.8 27B"), or the
finding is dropped. "Ask for a chart" (`chart-request.ts`) ranks the thorough
candidates, plus a side-by-side chart of the measures the request names
(`seriesCandidate`), by the columns and chart kind its words name. The model
picks from that menu or answers none. Ticked charts go at the section's end;
ticked findings go in as a list right after the table, in one undo step.
Numbers in cells are read by Squisq's `parseCellNumber`, never by DocBlocks or
the model, so a profile and the chart drawn from it always agree.

The one exception is **Illustration** in Insert diagram (`illustration.ts`):
the model writes the SVG itself, so it is offered only when the model's context
window is at least 16K. The reply must parse as one Squisq SVG island; a
cut-off reply gets one retry with more room and a problem gets one repair;
numbers drawn from selected text must appear in it; markup the sanitizer
strips is inserted sanitized, with a note. Illustrate never offers it — small
local models cannot draw reliably. `eval:ai-diagrams -- --illustrations`
measures it.

**Design graphics follow the same rule.** Illustrate's Design graphic kind
(`design-brief.ts`) asks the chat model for a JSON brief — title, layout,
labels, numbers, style — whose every label and number must come from the
passage, then compiles it into the image prompt itself; the model never writes
that prompt. The picture is rendered by `host.ai.images` with the design model
chosen in Settings, previewed from memory with the text it should contain, and
saved to `<stem>_files/` only when inserted. Image failures never touch the
chat connection. See [docs/images.md](docs/images.md);
`eval:ai-diagrams -- --images <model>` measures it.

**SVG source never reaches a writing prompt.** Compose, Rewrite and Review
(`ai-assistant.ts`) replace each `svg` fence in the document context with a
one-line `[SVG picture: …]` stand-in (`ai-pictures.ts`), since one picture can
fill a small model's context; a Rewrite selection is still sent as written.
Review findings that quote a stand-in or land inside a picture are dropped.
Generated Markdown is normalized so SVG the model wrote renders: a raw `<svg>`
block (which the sanitizer drops) is fenced as `svg`, and an `xml`/`html` fence
holding one SVG document is retagged — never text copied verbatim from the
document, so an author's `xml` fence stays code.

**A document summary is saved beside the document, never into it.**
Summarize document (`AiStudyDialog.tsx`) writes `<stem>_files/ai/summary.md`
through the editor's `workspaceContainer`, which the shell roots at the
sidecar. It sits under `ai/`, not the sidecar root, because an outside-in
companion finds its own Markdown as the first `*.md` there. The file carries
flat `docblocks-*` frontmatter — source name, SHA-256 of the source body,
time, model — so the dialog can say when the document has changed since, and
is written only after a run succeeds. Long documents are read in parts sized
by `studyBudget` (`study-sections.ts`), one call at a time, and a multi-part
summary is written from notes on each part. Every call carries `purpose:
'study'`, never `write`: desktop lets only writing (and a review on a local
engine) reason, and a thinking model such as Gemma 4 spent a whole explicit cap
reasoning and returned nothing.
Decks earlier versions saved there (`ai/quiz.md`, `ai/flashcards.md`) are left
alone and never read.

**Study cards are Squisq's and live in the document; DocBlocks only makes the
calls.** Flashcards and quiz questions are `{[flashcard]}` / `{[quiz]}`
accessory blocks under the section they test, made and edited in Squisq's
Write › Study cards view and studied in Use › Flashcards
(`docs/study-cards.md`). Squisq owns the format, the reader and writer, the
view, and the protocol — prompts, reply formats, the checks every card must
pass, and the loop (`generateStudyCards` in `@bendyline/squisq/study`).
DocBlocks lends its AI as `createStudyAssistant` (`Study/study-assistant.tsx`,
passed to `EditorShell` as `studyAssistant` only while AI is offered) over
the transport in `Study/study-ai.ts`: `purpose: 'study'`, the reply format,
`searchKnowledge: false`, one request at a time, sized by the model's window
and reply cap. "Create quiz…" and "Create flashcards…" in the AI menu open
the view; they never start a run. Do not restate a card rule here — change it
in Squisq. Every reader that treats a document as the person's writing —
the workspace index and Ask, Review, Compose, Illustrate, the catalog —
leaves accessory blocks out (`workspace-index/content-source.ts`,
`Ai/ai-accessories.ts`).

### Speech runs natively behind `host.speech`

Dictation and narration are desktop-only and run inside DocBlocks, never
through a Gezel daemon, while sharing Gezel's engines, model pins and Kokoro
frontend. `packages/core/src/host/speech.ts` (`DocBlocksHostSpeechAPI`) is a
sibling of `host.ai`, not part of it; `transcribe` and `synthesize` are
optional one by one and drive `speechInput` / `speechOutput`. Desktop main
(`main/ipc-speech.ts` → `main/speech/speech-service.ts`) runs the bundled
`gezel-whisper-server` and Kokoro on `onnxruntime-node` in a `utilityProcess`
(`main/speech/kokoro-utility.ts`) — never in main, and never by loading ONNX
Runtime to probe availability. Models download only from a Settings gesture,
pinned to commit, size and SHA-256 by `@bendyline/gezel/speech-models`.
That API also owns the shared speech cache; each app keeps independent hard
links and manifests, and MAS/automation remain private.
Preferences live in `userData/speech/preferences.json`, not `settings.json`.
Dictation's UI is Squisq's `speechInput` capability; read aloud lives in
`packages/react/src/Speech/`. See [`docs/speech.md`](docs/speech.md) for
packaging, store builds, and the e2e harness.

Voice notes (`packages/react/src/VoiceNotes/`, `@bendyline/docblocks/voice-notes`)
record a note into the Unfiled drawer with its audio as the document narration,
transcribe it with that recognizer (`timestamps: true`, matched to the text by
Squisq's `alignTranscript`), and play it back from any word. The recording is
kept on the device as IndexedDB drafts until Done; the transcript is kept beside
the audio so timings can be rebuilt after edits. Play-from-word reads Squisq's
public `tiptapEditor` and highlights with the CSS Custom Highlight API: never
mutate the editor from DocBlocks. See [`docs/voice-notes.md`](docs/voice-notes.md).

### The CLI has one current command contract

[`docs/cli.md`](docs/cli.md) is the authoritative behavioral guide for all
`docblocks` commands: arguments, defaults, streams, filesystem effects, linked
Squisq ownership, and current format directions. Command implementation lives in
`packages/cli/src/commands/`; register each public command once in
`packages/cli/src/program.ts` and export any programmatic API from the
side-effect-free `packages/cli/src/index.ts`. Keep the guide and the concise publishable
`packages/cli/README.md` synchronized when behavior changes.

Direct build/convert/video commands run with the invoking process's filesystem
authority and replace their documented outputs. Do not describe those commands as
having MCP root grants or conditional-write semantics. Conversely, do not bypass
the artifact-first boundary in MCP to imitate direct CLI writes.

### MCP is artifact-first and Squisq-registry-backed

[`docs/mcp.md`](docs/mcp.md) is the authoritative architecture and protocol guide.
Canonical MCP wire types and exact runtime parsers live in
`packages/core/src/mcp/`. Agent-native tools are registered from
`packages/cli/src/mcp/agentic-tools.ts`; normalization and conversion are
owned by `document-service.ts` and `conversion-service.ts`. Keep these
boundaries behind the single artifact-first surface assembled by `server.ts`;
do not add format-specific or path-writing MCP aliases.

Agent-native document sources are an exact union of bounded inline Markdown,
an opaque root ID plus canonical root-relative path, a session artifact URI,
or Markdown with explicitly listed file/artifact assets. Root IDs make paths
usable but never grant authority: startup `--allow-read` / `--allow-write`
flags remain the authority source, and physical containment is rechecked at
every read and materialization.

Conversions, bundles, and visual previews return immutable, session-scoped
`ArtifactRef`s. Binary results stay out of model context unless a client
explicitly reads the bounded `docblocks://artifacts/{id}` resource. Durable
output is a separate `save_artifact` operation: creation is no-replace, while
replacement requires the destination's current SHA-256. Server shutdown owns
artifact cleanup.

The linked Squisq CLI registry is the conversion capability source of truth.
`MCP_FORMAT_CAPABILITIES` must account for every registry format and direction
as either exposed or explicitly excluded. New conversion code calls the
linked `@bendyline/squisq-cli/api` registry; do not add another hard-coded
conversion switch. `packages/cli/test/documentation.test.ts` keeps the documented
command, tool, and format catalogs aligned with these runtime contracts.

### Layout is one form-factor system, stamped as `data-db-*`

`packages/react/src/layout/` owns every breakpoint. `form-factor.ts` classifies
the shell's **measured box** (a `ResizeObserver` on `.db-shell`, not
`window.matchMedia` — that is what makes Stage Manager, split-screen, and any
embedded mount correct) into a width class, an input modality, an orientation,
and a layout mode. `useFormFactorAttributes` stamps the result on
`document.documentElement` _and_ the shell root, because Squisq portals its
menus onto `<body>`.

Width and input modality are classified **separately**. Conflating them is why
an iPad in landscape used to inherit hover-reveal affordances it can never
trigger. Hover comes from `(any-hover: hover)`, not `(hover: hover)`, so an iPad
with a Magic Keyboard gets 44px targets _and_ hover reveals.

There is no PostCSS in this repo, so `@custom-media` is unavailable and CSS
cannot read a custom property inside a media condition. TypeScript therefore
owns the numbers and `docblocks.css` keys off the attributes. **There are no
width- or hover-based `@media` rules in that stylesheet** — only
`prefers-color-scheme`, `prefers-reduced-motion`, and `display-mode`, and
`packages/react/test/adaptive-styles.test.ts` fails the build if one returns.
Adaptive values are tokens (`--db-target-min`, `--db-input-font-size`,
`--db-safe-*`, `--db-drawer-*`) switched by a single `[data-db-pointer='coarse']`
block.

Two traps the drawer layout has already hit, both guarded by tests:

- **Both panes stay mounted.** The sidebar becomes an absolutely-positioned
  drawer hidden with `visibility`, never `display: none` and never unmounted.
  Unmounting tore down Tiptap, Monaco, undo history, scroll position, and tree
  expansion on every toggle. `inert` keeps the hidden pane out of the tab order.
- **The open drawer must set `transform: none`.** Any non-`none` transform makes
  the sidebar the containing block for `position: fixed` descendants, and sizes
  and clips them to the drawer. `Dialog` portals `.db-dialog-overlay` to
  `<body>` for the same reason: Squisq's toolbar is a size container, which the
  Chromium in VS Code 1.85–1.97 also made a containing block, so Export and
  Settings opened above the top of the webview.

Never set `padding-bottom` on `.squisq-status-bar` to apply a safe-area or
keyboard inset: it replaces Squisq's own padding rather than adding to it. Put
the inset on `.db-shell-editor-area`, the pane DocBlocks owns.

### `<DocBlocksShell>` is the canonical editor shell — for site + desktop

Site and the desktop renderer both mount `<DocBlocksShell>`. The VS Code webview ([packages/vscode/webview/src/VscodeEditor.tsx](packages/vscode/webview/src/VscodeEditor.tsx)) is the documented exception: it mounts squisq's `EditorShell` directly because VS Code provides the file explorer, workspace, and theme via its own activity bar / API. New cross-surface UI that lives **inside the shell chrome** (file tree, workspace picker, app menu, export dialog) belongs in `packages/react/src/`. New editor-area features that need to work in vscode too either go in squisq, or get wired into both `DocBlocksShell` and `VscodeEditor` explicitly.

### Outside-in documents keep the rendered file outside

HTML, DOCX, PDF, PPTX, and XLSX workspace entries may be edited through a
hidden `<stem>_files/<slug>.md` companion. The rendered path remains the shell's
navigation identity; `DocumentSession` observes and commits the Markdown path,
then the Squisq outside-in registry adapter regenerates the rendered target.
Media and `.versions/` live at the companion root. HTML targets share the
nearest ancestor `_squisq/squisq-player.js`. Keep companion path/frontmatter
rules in `@bendyline/squisq-formats/outside-in`; hosts own filesystem authority,
transaction ordering, visibility, and lifecycle behavior.

PNG, JPEG, and WebP files in a folder workspace are edited the same way through
Squisq's `ImageFileEditor`. Layers live in `<name.ext>_files/`
(`imageEditCompanionPath`, whole file name, so `photo.png` and `photo.jpg` never
share one), and `createImageWriteBack` in `DocBlocksShell/image-write-back.ts`
writes the flattened picture over the file on Save and on leave. Squisq owns the
picture-replaced-outside check; see [`docs/outside-in.md`](docs/outside-in.md#images).

### Workspace settings live in `.docblocks/workspace.json`

Settings that belong to a folder — the default document theme, catalog
outputs, the per-folder version-history choice — live in
`<root>/.docblocks/workspace.json` so they travel with the folder.
[`docs/workspace-settings.md`](docs/workspace-settings.md) is the reference.
`packages/core/src/workspace-settings/` (subpath
`@bendyline/docblocks/workspace-settings`, deliberately not re-exported from
the root) is the one implementation: exact-shape parser and serializer, patch
merging over concurrent edits, catalog model, budgeted walker with a
marker-guarded writer, and a debounced single-flight scheduler. The shell
(`useWorkspaceSettings` / `useWorkspaceOutputs`), the VS Code host
(`workspaceSettingsService.ts` over a `vscode.workspace.fs` adapter) and the
CLI (`docblocks workspace refresh`) supply only IO and a renderer.

- The file is created on the first explicit Save, never on open, and never
  for settings that are all defaults (`isDefaultWorkspaceSettings`, enforced
  in `saveWorkspaceSettingsPatch`); an existing file is updated, not deleted.
  Transient workspaces (loose files, DBK) never get one: a DBK re-zip rejects
  non-`.md` entries.
- Exact shape per `version`. An unknown field is `invalid`, a newer version
  `unsupported-version`; either way nothing applies and nothing is rewritten.
- The workspace theme is a fallback. Every Squisq exporter lets an explicit
  `themeId` beat frontmatter, so pass the workspace default only when
  `readFrontmatterThemeId` finds none (`resolveFallbackThemeId`).
- Catalog outputs are opt-in, deterministic (no timestamps or mtimes,
  code-unit ordering), and marked. They are written only when bytes or the
  HTML inputs digest change, and a file without the marker is never replaced.
  A marked file opens read-only and is never imported outside-in.
- Every durable commit in a folder workspace reaches `afterWorkspaceCommit`
  in `DocBlocksShell`. A new mutation path must call `notifyWorkspaceChanged`
  with the workspace ID it acted on, never the currently active one.
- Desktop chokidar ignores dot-folders (except `<folder>/.docblocks/folder.json`)
  and IndexedDB/native providers cannot watch, so settings are re-read on
  activation, focus, resume, and after a git pull or branch switch. VS Code writes catalogs only in trusted, writable
  folders.

### Tasks, journals and Unfiled are folders of Markdown files

- A folder says what it is for in `<folder>/.docblocks/folder.json`
  (`@bendyline/docblocks/folders`), parsed with the exact v1 shape; an unknown
  kind or newer version leaves it an ordinary folder. Never record a folder's
  kind anywhere else: the file travels with the folder.
- Task state is the file's place: the first folder below a tasks folder is its
  bucket, and the folder wins over `completed` in frontmatter. Moves go
  through `moveFileSystemEntry` (or the tree's `renameEntry` for the active
  workspace) so the `_files` companion, pins and the open session follow.
- Properties (`due`, `category`, `tags`, `repeat`, `completed`) are read
  tolerantly and written key by key (`@bendyline/docblocks/properties`).
  Dates are calendar days kept as `YYYY-MM-DD` text, never `Date`-parsed.
- `enumerate` lists a `.docblocks` folder (and never enters it) so the index
  finds folder settings without probing each folder. Adding a field to
  `IndexedDocument` means bumping `DOCUMENT_ANALYZER_REVISION`, not
  `LIVE_ENGINE_PAYLOAD_FORMAT`: older stored records are rebuilt from the
  engine's own text instead of wiping every stored index.
- Page routes are `#<workspace>/:home`, `:tasks`, `:ask`, `:voice-note` and `:folder/<path>`.
  The pages are one lazy chunk under `packages/react/src/Home/`.
- Reminders cross the host seam as a whole set (`host.notifications.syncReminders`,
  `packages/core/src/host/notifications.ts`): the renderer decides what to
  remind about, the host keeps, re-arms and fires them.
- Ask's model never writes. With tool turns (`host.ai.runTurn`, tools in
  `packages/react/src/Ai/ask-tools.ts`) its write tools only stage a change
  (`ask-changes.ts`); nothing reaches a file until the person accepts that
  change's card, an edit keeps a version first (`Home/keep-version.ts`) and is
  merged with the note as it is now, and a change is written only to the
  workspace it was proposed in. Do not add a tool that writes, deletes, or
  acts without a card. Without tool turns, what Ask suggests is structured
  output checked by `parseProposedActions` (`Ai/chat-actions.ts`): new tasks,
  notes and journal lines only, each confirmed on its own card.
- The model reads the workspace only where the person allows it ("Use this
  workspace in AI answers"): no passages and no workspace tools otherwise.
  Tool names must not collide with the provider's reserved ones; a test in
  `packages/react/test/ask-tools.test.ts` holds the list.
- Ask is a chat: every message reaches the model, and notes found by meaning
  are enrichment, never a gate. Each conversation is a Markdown file in a
  `chats` kind folder, appended per exchange (`core/src/folders/chats.ts`,
  `react/src/Ai/ask-chats.ts`). Saved chats must stay out of every AI
  request's passages (`chatDocumentPaths`), or the model cites its own words
  as the person's notes.

See [`docs/home-and-folders.md`](docs/home-and-folders.md).

### Squisq is a dependency, not a fork

Editor-internal behavior (caret, selection, formatting, toolbar, plugins) lives in the optional `..\squisq` checkout and ships as `@bendyline/squisq*`. Patch upstream — never reach into `node_modules/@bendyline/squisq*` from this repo. Use `npm run link:squisq` for parallel development.

## Hard rules (enforced by ESLint or convention)

- **No `any`.** `@typescript-eslint/no-explicit-any: error` outside test files. Use proper types, generics, or `unknown` + a type guard.
- **No `console.log`.** `no-console: error` outside test files and CJS scripts. Surface errors through proper channels (VS Code `OutputChannel`, host API, CLI stderr).
- **No renderer-side Electron / Node imports.** Renderer = `packages/desktop/renderer/` + `packages/site/src/` + `packages/vscode/webview/`. These run in a browser context; importing `electron` or `node:fs` breaks the build for some surfaces and the security model for others.
- **No `vscode` import in the webview.** The VS Code webview is a sandboxed browser context. The host ↔ webview boundary is `packages/core/src/vscode/messages.ts` (runtime-validated discriminated unions) over `postMessage`.
- **Wire types live in `packages/core`.** Anything that crosses IPC, postMessage, HTTP, or MCP boundaries belongs in `core` — usually under `host/types.ts` or `filesystem/types.ts`. Surface packages should not define their own copy.
- **MCP conversion is registry-backed.** A new Squisq format or direction must flow through the linked CLI registry, update the MCP capability manifest, and pass `npm run check:squisq-linked`; never infer parity from an npm-installed copy.
- **MCP artifacts are not files or authority.** Keep conversion output session-scoped until an explicit `save_artifact`; artifact URIs must not expose physical paths, cross server instances, or bypass root grants.
- **Active-document writes go through `DocumentSession`.** UI effects and event handlers may create commit targets and observe session state, but must not run a second autosave timer or write the active document directly. All editor edits require the scope captured for that mounted document generation.
- **First-party filesystem work is v2-first.** Use branded paths, typed errors, explicit mutation modes, and capabilities. Do not add a new direct v1 mutation or a concrete-provider behavior check.
- **Filesystem absence is narrow.** Only typed `not-found` may become `null`, `false`, or an intentionally empty optional container. Never catch every storage failure and continue a backup, export, move, or save.
- **Types are not boundary validation.** Every IPC, postMessage, HTTP, MCP, argv/deep-link, and persisted-wire payload enters production code as `unknown`; accept only an exact runtime shape, reject unknown fields, and apply `core/host/wire-policy.ts` limits.
- **Paths are data, not authority.** Renderer/webview clients may send an opaque owner-scoped grant or a registered workspace ID plus a canonical `WorkspacePath`; privileged handlers must never authorize a client-provided absolute path. Display paths and labels are presentation-only.
- **Native authority is physical and revocable.** Resolve registered roots and targets with real-path containment, reject escaping symlinks/junctions and platform aliases, revalidate identity around reads, and revoke grants on navigation, renderer loss, or panel/document disposal.
- **External navigation uses one policy.** Only canonical, credential-free HTTP(S) URLs accepted by `parseExternalHttpUrl` may reach an OS browser. BrowserWindow redirects, popups, webview messages, Git helpers, and CLI output must not bypass it.
- **Privileged work is budgeted.** Bound strings, arrays, files, decoded payloads, child-process output, execution time, concurrency, and recursive traversal. A fixed argv is still unsafe if it can run forever or return unbounded data.
- **The canonical assurance gate is `npm run all`.** CI invokes it rather than copying its steps. It includes shipped-bundle budgets, desktop packaging configuration, packed public-package consumers, generated guidance freshness, all TypeScript surfaces, unit/integration tests, and every site, VS Code Web, source-desktop, and packaged-desktop E2E suite runnable on the current OS. Cross-platform CI jobs still cover desktop behavior and artifacts for the other operating systems. Off CI, Playwright reuses a server it finds on a default E2E port (5220 site dev, 5230 offline preview), so the gate never lets its E2E steps run there when one is taken: it assigns each step free ports (`DOCBLOCKS_E2E_SITE_PORT`, `DOCBLOCKS_E2E_OFFLINE_PORT`, read through `scripts/e2e-server-ports.ts`), and on an assigned port a suite always starts its own server. It names whatever holds a default port before the build — pid, command, the command that launched it, whether that launcher has exited (an orphan) and how to stop it — and after each E2E step reports any server the step left running. On macOS it holds `caffeinate -i` for its run, because a Mac that idle-sleeps on battery mid-run fails every test in flight at once on wake; closing the lid still sleeps it.
- **Conventional Commits.** multi-semantic-release derives every published version bump from the commit messages that land on `main` (for a squash merge, the PR title). A message with no type is ignored for versioning, so a fix merged under one never ships a release. **Nothing enforces the convention** — there is no CI check and no local hook; `npx commitlint --from origin/main` checks a branch locally.
- **Dependency changes cool down for seven days.** Keep registry dependencies exact-pinned and let `.npmrc` enforce `min-release-age=7`; our own `@bendyline/*` packages (Squisq, Gezel, and their first-party siblings) are the only exception, and changing it is a policy change that must update the checker and `docs/dependency-governance.md` together. A release owner can admit one third-party version early only with a command-line exclusion naming that package alone, recorded in that document's override table; never by editing `.npmrc`. Every install script must have an exact-version approval in root `package.json#allowScripts`, and `npm run check:dependency-governance` must agree with the complete cross-platform lockfile. Follow `docs/dependency-governance.md`; never blanket-approve scripts or use `npm audit fix --force` to bypass the policy.
- **Git management is the user's job — never do it for them.** Do not create pull requests, create new branches, or create git worktrees. The user owns all branch, PR, and worktree management. Commit only when explicitly asked; otherwise leave the working tree and git state alone.

## Mobile host

`packages/mobile/src/host.ts` installs the native bridge before loading the shared shell.
Storage implements the byte-authoritative v2 contract through the generic host provider;
`filesystem/electron` remains a compatibility wrapper. Persisted `electron-native`
workspaces migrate to `host-native`. Bookmarks and Android tree URIs stay native.
Picked folders without a current grant stay listed and fail visibly when opened.

Use `npm run mobile:build`, `npm run mobile:check`, and `npm run mobile:test:available`.
Native contract tests use real Swift and Java storage. Android device conformance runs
against a test-only DocumentsProvider in the isolated `.tests` app; it requires an
explicit device ID. See `packages/mobile/README.md` for build, package, and device commands.
No test may clear the personal app's documents. Mobile provider atomicity is process-scoped,
with best-effort durability and no `watch` support; the open document is re-checked on
return, on a change hint, and on a 20-second heartbeat. iOS asks iCloud for the current
version before it reads or changes a file it knows is out of date (`CloudState` in
`native/ios`), and refuses a change for a bounded time rather than save over old content.
It raises change hints from an `NSMetadataQuery` on the app's iCloud documents
(`StorageChangeWatcher`, observation only: it takes no part in file coordination), and
moves the versions iCloud sets aside into the document's sidecar (`ConflictHarvester`).

The Mac app reaches iCloud folders as ordinary files, which hides those set-aside versions.
A small helper (`CloudHelper` target in `packages/mobile/native/ios`, sharing the harvester)
runs as a child of the desktop main process and is the only thing that calls
`NSFileVersion` there (`packages/desktop/main/cloud-helper.ts`, `cloud-conflicts.ts`).
`beforePack` builds it from source with the Swift toolchain; a source checkout stages it
with `npm run stage:cloud-helper`, and runs without it otherwise.
Harvested copies land in a watched folder, so no new wire reaches the renderer.

Mobile AI implements the existing optional `host.ai` seam through Gezel's Capacitor
App SDK in `packages/mobile/src/ai`. Keep native engines in the upstream SDK,
opt-in off by default, model downloads gesture-only, selected models explicit,
and every stream terminal exactly once. Gezel's shared `createEmbedding`/`streamText`
and model manager own lifecycle, catalog, preparation and inference; avoid duplicating
them in the host adapter. The published `@bendyline/gezel-capacitor` carries the
native runtimes and bridge sources; `mobile:check` runs its installed-package verifier,
requires its iOS and Android gezel-speech runtimes from the engines' native release (Gezel
treats them as optional, and both native builds silently drop speech without them), and
checks the Gradle lock against its native version.
Never patch installed SDK files. Device AI tests use synthetic weights only in the
isolated iOS/Android `.tests` app and require an explicit arm64 device ID.
`--download` explicitly opts the isolated test app into a real-model check.

## Gotchas worth knowing

- **Run GitHub CLI outside the sandbox.** Authenticated/networked `gh` operations do not work inside the Codex filesystem sandbox in this workspace. Invoke `gh` with host execution (requesting sandbox escalation when required), keep the command narrowly scoped, and never print, export, or otherwise expose the authentication token.
- **The `app://` custom protocol** in the Electron renderer is load-bearing. It gives IndexedDB a stable origin (so workspaces persist across launches) and lets Monaco web workers load. Don't switch to `file://`.
- **VS Code dual build.** `extension.js` runs in the Node-backed host; `extension.web.js` runs in vscode.dev. Don't let Node-only imports (`fs`, `path` with Node semantics, `child_process`) sneak into the web bundle.
- **Workspace-roots whitelist.** `packages/desktop/main/workspace-roots.ts` enforces that the renderer can only read/write inside folders the user has explicitly granted. New `ipc-fs` operations must respect it.
- **Electron workspace paths are display-only.** Filesystem, reveal, FFmpeg, and Git detection IPC accept a registered workspace ID, never `WorkspaceDescriptor.rootPath`. Export, external-file, and repository operations use owner-scoped opaque grants.
- **Media resolves sidecar first, then document-relative (site and desktop).** `createFileMediaProvider` reads `<stem>_files/` first and only then, read-only, the reference relative to the document (`shots/a.png`, `../shared/a.png`) through `resolveDocumentRelativeMediaPath`: image/audio/video extensions only, never above the workspace root. Writes always land in the sidecar, so editing a document-relative image saves a sidecar copy. A loose OS-opened file's grant adds `external.readRelativeMedia` (read-only, media only, inside that file's own folder, no symbolic links) behind both lookups; DBK grants refuse it. VS Code still authorizes only the sidecar (`packages/vscode/src/documentAuthority.ts`).
- **Electron workspace identity is main-authoritative.** New roots use canonical-path SHA-256 IDs. Main repairs legacy collisions before registering roots, and the renderer reconciles/remaps its IndexedDB descriptors from `workspaces.list()` before restoring hash or last-session state.
- **Git repository expansion is explicit, but never a startup modal.** A workspace nested in a parent repository or linked to external Git metadata gets no repository grant from `git:detectRepo` — detection reports `requiresExpandedGrant` and git stays off. The renderer shows a quiet one-line offer above the sidebar footer (`GitGrantNotice`, deliberately unstyled as a warning — nothing is broken) whose dialog calls `git:grantExpandedRepo`, and main persists that answer (`settings.git`, per repository or `allowExpandedByDefault`) so the question is asked at most once. Do not reintroduce a confirmation on the detection path. Every command must use the granted, pinned `GIT_DIR` and work tree rather than rediscovering a repository from renderer input.
- **Clone cleanup owns staging only.** Reserve the final directory exclusively, clone into a hidden operation-owned staging tree, and publish with no-replace entry creation. Never recursively delete the final target on failure or cancellation.
- **Launch-file requests supersede startup navigation.** Main queues OS and second-instance argv received before a window exists; preload installs the `open-request` IPC listener before React mounts and retains a bounded FIFO backlog until the renderer subscribes. The shell claims a navigation generation as soon as each OS request arrives, before reading or decoding the resource; workspace-file requests await main-authoritative descriptor reconciliation, while async startup restoration and welcome seeding stop when that generation is superseded.
- **VS Code edits are complete coalescible snapshots.** The webview scopes every edit to its mounted host branch. Host ingress may collapse superseded client revisions into the latest snapshot, but close/save/external-change boundaries must drain that snapshot before acting.
- **CLI preview is local and allowlisted.** `docblocks serve` binds `127.0.0.1` unless network exposure is explicitly authorized, physically contains every read, and serves only documented preview asset types. Hidden paths, credentials, keys, and arbitrary repository files stay inaccessible.
- **Root mutation stays forbidden twice.** Core providers reject it semantically and Electron main rejects it again after physical root resolution. Never weaken either check.
- **Provider lifetime is explicit.** Persisted providers are retained/released by the shell; transient providers are owned by the transient registry. React effect cleanup must use the Strict-Mode-safe lease helper rather than call `dispose()` directly.
- **Squisq links need provenance verification.** `npm install` can replace the sibling symlinks with registry packages. `scripts/check-linked-squisq.ts` verifies the actual package realpaths, source/build freshness, commit/fingerprint, and registry/schema parity; run `npm run test:mcp:linked` when auditing MCP/API parity. It rebuilds and links the sibling checkout, runs the focused upstream format/media contracts, and then runs the MCP suite against that source.
- **MCP is local stdio today.** Session artifacts, root aliases, quotas, and cancellation assume one local server process. Do not describe them as remote URLs or durable jobs; a future HTTP transport requires authentication, principal isolation, Origin checks, and durable task cleanup.
- **`@semantic-release/github` must stay out of the `publish` step.** `.releaserc.json` lists it in `plugins` (so it still comments "released" on PRs and opens an issue on failure) but pins `publish`/`addChannel` to `@semantic-release/npm` only. Restoring it to `publish` recreates the bug it fixes: every package release would create an **asset-less GitHub Release**, and because GitHub resolves `/releases/latest` by `created_at`, that release shadows `desktop-v*`. `electron-updater` then fetches `latest*.yml` from a tag that has no assets, 404s, and — since `updaterStatusForError` maps a check-time failure to `not-available` — the app silently claims it is up to date. Package tags are still created by semantic-release core, so CHANGELOG compare links are unaffected.
- **No `AGENTS.md` per package.** Conventions live here at the root. Per-package READMEs cover package-specific scripts.
- **Mocha, not Vitest.** The test runner is Mocha (`packages/*/test/**/*.test.ts`) with `tsx` as the loader and Chai for assertions. Don't introduce a second runner.
- **There is no pixel-baseline suite.** Screenshot comparison was removed: baselines drifted with every intended UI change and never held across runner images. Cover layout numerically (computed geometry and colors, as `e2e/app.spec.ts` and `packages/desktop/e2e/titlebar-layout.spec.ts` do) and use `npm run ux:crawl` for human visual review.
- **The desktop editor toolbar shifts after first paint.** It registers a Print control _after_ first paint, so everything left of it shifts when the control lands; the status bar's word, character and proofing-issue counters settle asynchronously on top of that. Both geometries are covered numerically by `packages/desktop/e2e/titlebar-layout.spec.ts`.
- **The interface font is a user preference, not only a test lever.** Settings › Appearance › Interface font; the bundled `DocBlocks Fixed UI` face (Hanken Grotesk, the sans docblocks.com uses) by default, with `System` as the opt-out — under it the chrome fetches no font. `--db-ui-font` is the chrome's only face: there is no monospace metadata face, so counts, dates and section labels stand apart by size, weight and colour, and section labels are sentence case, never uppercase. Monospace is for content read as source (diffs, Markdown, path patterns, one-time codes). Only the opt-out is published, as `data-db-interface-font='system'` on the document root rather than the shell, because Squisq portals its menus onto `<body>`; surfaces that never mount the hook, such as the VS Code webview, get the bundled default from CSS alone. The face carries into Squisq's chrome through `--squisq-ux-font`, the same bridge shape as the `--squisq-*` colour tokens. The stored values kept their names (`fixed` / `system`) when the default flipped. Document typography is untouched either way: a theme's fonts are content the author chose.
- **Playwright covers source and shipped surfaces.** Root (`playwright.config.ts`) drives the site, `packages/desktop/e2e/playwright.config.ts` launches source Electron, the packaged desktop config boots the electron-builder artifact, and `packages/vscode/e2e/playwright.config.ts` uses VS Code for Web on port 3100. `packages/desktop/e2e/playwright.perf.config.ts` runs the memory guards (`perf/*.perf.ts`, kept out of the desktop suite by name): heap growth across repeated document opens, which caught a file-explorer leak at 113 KB per open, and no proofing engine while proofing is off. Run it after memory work and before a release; its bounds are set from the measurements noted in the test.
- **`packages/react` unit tests use happy-dom + a custom `renderHook` helper.** See `packages/react/test/helpers/renderHook.ts` — it's a ~50-line wrapper around React's `act` and `createRoot`, deliberately chosen over `@testing-library/react` to keep deps small. Mocha registers happy-dom globally via `packages/react/test/setup.ts` (loaded by root `.mocharc.yml`). Active-document persistence is tested through `DocumentSession`; do not reintroduce an independent autosave hook.
- **Theme fonts are served from `packages/site/public/fonts/`** (48 woff2), not from `packages/react` — that package bundles no fonts at all. Squisq's `fontStacks` expect the host page to supply the `@font-face`s; regenerate upstream via squisq's `download-fonts.ps1`. The desktop renderer (`packages/desktop/renderer/public/fonts/`) and the VS Code webview (`packages/vscode/webview/src/fonts/`, generated by `npm run generate:webview-fonts`) carry the same families — a family missing from one surface renders in a fallback face there and nowhere else, silently, so `npm run check:site-fonts` fails on any disagreement with Squisq's `AVAILABLE_FONT_STACKS`. Verify any addition is actually referenced before adding.
- **Document exports draw diagrams as pictures.** Word, EPUB, PDF and PowerPoint cannot render Mermaid or Squisq diagrams, so `runExport` (`packages/react/src/Export/run-export.ts`) first runs Squisq's `rasterizeDiagrams` with the browser renderer from `@bendyline/squisq-react/diagram-pictures`: Mermaid, ASCII diagram/timeline/tree fences, and drawing/layout/diagram blocks become PNG images (PowerPoint keeps drawings and timelines as native shapes and pictures only Mermaid). SVG islands (`svg` fences) and attached `.svg` images are the exception: Word and PowerPoint embed them as vector art and take their pictures only as the PNG fallback stored beside it (`svgIslandFallbacks` / `diagramImages`), while PDF, which has no vector picture, gets the PNG in their place. The renderer paints plain SVG to a canvas — Mermaid with SVG-text labels, never `<foreignObject>`, which some browsers refuse to read back — and uses system fonts, since a picture cannot load web fonts. A diagram that cannot be drawn stays as source; the export never fails on it. Tests pass a stand-in `diagramRenderer` because happy-dom has no canvas. The CLI and MCP converters run in Node without a renderer and still export diagram source.
- **Proofing ships the engine, it never downloads one.** Grammar and spellcheck are Squisq's `proofing` capability backed by harper.js (Apache-2.0, no CDN fallback). `scripts/vite-harper-wasm.ts` publishes **both** binaries — the engine derives `harper_wasm_slim_bg.wasm` from the full one's URL and loads the pair — plus the license, under `harper/` on the site, in `app.asar`, and in the VSIX. Each surface passes a module-scope provider from `@bendyline/docblocks-react/proofing` (a factory would be disposed on every document switch and pay the cold WASM setup again). That provider does not keep the engine for the whole session: it holds about 300 MB once it has checked a document, so `packages/react/src/Proofing/idle-proofing-provider.ts` disposes it after two minutes without a proofing call and builds a new one on the next, replaying the accepted words, the dialect and the open document's ignored findings. `script-src` needs `'wasm-unsafe-eval'` or compilation is refused and the status sticks on "Proofing…"; the VS Code webview also needs `connect-src`, because the fetch happens inside a blob worker under `default-src 'none'`. That webview reads the engine URL from a `<meta>` tag the host stamps with `asWebviewUri` — a bundle-relative URL resolves against whichever chunk it landed in. Dismissed findings and the app-wide dictionary are **host-persisted, never written into the document** — a file through git carries neither. Site and desktop keep both in browser-local storage (ignores keyed by workspace + path, like `last-state`); the VS Code webview has no durable storage, so `proofStateBridge.ts` puts the dictionary in `globalState` (a personal vocabulary spans workspaces) and ignores in `workspaceState` (their keys are workspace-relative paths). Neither VS Code message names a document: the panel owns one, so the host derives the key from its own URI. Wiring `onDictionaryWord` is what makes Squisq offer "Add to dictionary" at all (`hasAppDictionary`), and the dictionary must be in hand _before_ the provider is built — seeding words afterwards calls `addWords`, which forces the engine to load. Which squiggles appear is a user preference in Settings — "Show inline spell checking" / "Show inline grammar checking", the latter English-only — carried to Squisq as `proofingSpellingEnabled` / `proofingGrammarEnabled`. They are app-level, so they live outside the per-doc `squisq-proofing` frontmatter stack: `packages/react/src/preferences/proofing.ts` (localStorage) on site and desktop, `docblocks.inlineSpellChecking` / `docblocks.inlineGrammarChecking` in VS Code. Turning **both** off is what turns the feature off — the engine is never fetched — so a host that wants no checking at all can simply leave both unchecked rather than dropping the capability.
- **Linking Squisq silently invalidates Vite's dependency cache.** Vite trusts `node_modules/.vite/deps` while the root lockfile and config hash are unchanged, and `link:squisq` / `unlink:squisq` / `npm install` change neither — yet they move where nested deps resolve (the registry `@bendyline/squisq-formats` carries its own `@xmldom/xmldom`; the linked one uses `..\squisq\node_modules`), so the next re-optimization fails with ENOENT and the renderer never loads. `scripts/vite-squisq-dep-cache.ts` stamps each surface's cache with the link state (plus the sibling lockfile) and clears it on change. Every Vite config that runs a dev server must keep calling `squisqAwareViteCacheDir` and pinning `cacheDir` to its result.
- **Late dependency discovery reloads the dev app.** Vite pre-bundles a dev server's npm dependencies from a startup scan that stops at the excluded `@bendyline/squisq*` packages and at worker imports; anything found later re-optimizes and reloads every open page (the desktop renderer "restarts" on first document, first PDF export, first Parquet import). `scripts/vite-squisq-scan-entries.ts` hands the scan every built Squisq module plus the app's own entries, so the site and desktop configs set `optimizeDeps.entries` from `squisqAwareScanEntries`. A new `?worker` module belongs in that surface's `appEntries`; a dependency Vite reports as `new dependencies optimized` after startup means the scan is missing an entry, not that `optimizeDeps.include` needs another line.

<!-- BEGIN GENERATED: assurance -->

## Assurance and agent skills

_This section is generated by `npm run generate:agent-guidance`; run `npm run check:agent-guidance` to verify it (not part of `npm run all`)._

- Canonical local and CI gate: use Node and npm versions satisfying `package.json#engines`, then run `npm run all`; success includes dependency-governance checks, every repository unit/integration test, and all locally runnable E2E suites on the current OS.
- Dependency governance: `npm run check:dependency-governance` verifies the exact install-script allowlist, the pinned npm 11.19.1 toolchain, the seven-day release cooldown, and its first-party Squisq and Gezel exceptions. `npm run check:dependency-audit` audits shipped (non-dev) dependencies and fails only on a critical advisory with no entry in `security/audit-exceptions.json`; everything else is reported, not blocking. See `docs/dependency-governance.md`.
- Packed public-package consumer check: `npm run check:packages`.
- Assurance-contract freshness check: `npm run check:assurance`.
- Third-party distribution notice drift check: `npm run check:notices` (included in `npm run all`); regenerate after a dependency or bundle change with `npm run generate:notices`.
- All E2E suites together: `npm run test:e2e:all`.
- Individual site E2E: `npm run test:e2e`, `npm run test:e2e:browsers`, and `npm run test:e2e:offline`.
- Individual desktop source E2E: `npm run test:e2e:desktop`.
- Individual desktop packaged-artifact smoke: `npm run test:e2e:desktop:packaged`.
- Individual VS Code Web E2E: `npm run test:e2e:vscode`.
- Individual VS Code desktop extension-host E2E: `npm run test:e2e:vscode:desktop`.
- Changed-test burn-in: `npm run test:e2e:burn-in` (included in `npm run all`) repeats every site E2E test the branch added or edited, in parallel, to surface timing races a single pass misses, and stops at the first failure. A change outside the tests of a spec burns in the whole spec while the 200-run budget allows; past it, only added or edited tests are burned in, at least twice each. It is a no-op on CI builds that are not pull requests.

Tracked repository skills:

- `/a11yreview` — source: `.agents/skills/a11yreview/SKILL.md`
- `/run-mcp-content-evals` — source: `.agents/skills/run-mcp-content-evals/SKILL.md`

`reports/` is gitignored; audit output stays local unless the team explicitly promotes it.

<!-- END GENERATED: assurance -->

## Where to look first

| Task                           | Start with                                                                                                            |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------------- |
| Add a storage backend          | `filesystem/v2.ts`, `workspace-path.ts`, `fs-error.ts`, then the shared conformance fixture                           |
| Add an Electron capability     | `packages/core/src/host/types.ts` → `desktop/main/ipc-*.ts` → `desktop/preload/preload.ts`                            |
| Add a CLI command              | `docs/cli.md` → `packages/cli/src/commands/` → register in `packages/cli/src/program.ts`                              |
| Add a VS Code message          | `packages/core/src/vscode/messages.ts` (runtime-validated discriminated union) — handle on both sides                 |
| Add a shared UI component      | `packages/react/src/` — exported via `src/index.ts`                                                                   |
| Add a workspace setting        | `core/src/workspace-settings/settings.ts` + `schema.ts` → `react/src/Settings/WorkspaceSettingsControls.tsx`          |
| Add a folder kind or task rule | `packages/core/src/folders/` → `packages/react/src/Home/pages.tsx` → `docs/home-and-folders.md`                       |
| Add a new format converter     | Linked Squisq CLI registry in `..\squisq`; then `docs/mcp.md` and MCP target/fidelity exposure                        |
| Change theming                 | `packages/react/src/styles/docblocks.css` + verify in all three surfaces and both themes                              |
| Retone the Squisq editor       | The `--squisq-*` bridge in `docblocks.css` (search "Squisq chrome palette") — not a new per-selector rule             |
| Change study cards             | Squisq (`@bendyline/squisq/study`, `editor-react/src/study/`); here only `react/src/Study/` and `docs/study-cards.md` |
