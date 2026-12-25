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

| Package            | npm name                      | Purpose                                                                                                                                                                                                                                                                                                              |
| ------------------ | ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/core`    | `@bendyline/docblocks`        | Shared types and runtime boundary schemas. Multi-entry tsup build with filesystem backends plus `/document`, `/workspace`, `/host`, and `/vscode`. **Single source of truth for wire types.**                                                                                                                        |
| `packages/engine`  | `@bendyline/docblocks-engine` | Layer 2: headless document work with no window. `/ai` holds the AI pipelines the panels and docbench run (moved out of `packages/react/src/Ai`); `/export` holds the export planning the app and the CLI share (file names, the theme rule, which diagrams become pictures). Plain `tsc` build; no React, no editor. |
| `packages/react`   | `@bendyline/docblocks-react`  | `<DocBlocksShell>`, `FileExplorer`, `WorkspacePicker`, `AppMenu`, `Export*`, hooks, `styles/docblocks.css`. Consumed by site + desktop renderer. (Ships no fonts — theme fonts live in `packages/site/public/fonts/`.) (VS Code webview uses squisq's `EditorShell` directly — see the editor-shell section below.)  |
| `packages/cli`     | `@bendyline/docblocks-cli`    | Commander program with 9 commands. Owns format conversion through the linked Squisq CLI registry, video rendering (Playwright + ffmpeg), and the MCP server.                                                                                                                                                         |
| `packages/bench`   | `@bendyline/docblocks-bench`  | Private. The docbench task pack (`docbench-pack`): runs the AI pipelines from `@bendyline/docblocks-engine/ai` against a model and writes per-case outcomes for Gezel's `eval:docbench`. See [docs/docbench.md](docs/docbench.md).                                                                                   |
| `packages/vscode`  | `docblocks-vscode`            | Extension host (Node) + Vite-built React webview. Dual build: `extension.js` + `extension.web.js` for vscode.dev.                                                                                                                                                                                                    |
| `packages/desktop` | `docblocks-desktop`           | Electron — `main/` + `preload/preload.ts` + `renderer/` (Vite + React, mounts `<DocBlocksShell>`). Packaged with electron-builder.                                                                                                                                                                                   |
| `packages/site`    | `docblocks-site`              | Single-component Vite app showing `<DocBlocksShell theme="auto">`.                                                                                                                                                                                                                                                   |
| `packages/mobile`  | `docblocks-mobile`            | Capacitor shell, native workspace storage, Files/SAF folders, import, export, and sharing.                                                                                                                                                                                                                           |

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

Each seam below is a rule here and a full account in `docs/architecture/`.
Read the linked page before changing code behind a seam.

### Layers: platform kit below, DocBlocks above

[`docs/architecture/layers.md`](docs/architecture/layers.md) decides which
code is the reusable pattern (host kit, engine, shell kit) and which is the
DocBlocks product. Kit code never imports product code: ESLint enforces it for
the shell kit folders in `packages/react` (`SHELL_KIT_FOLDERS` /
`PRODUCT_FOLDERS` in `eslint.config.js`). The engine (`packages/engine`) runs
with no window: it may not import React, the editor or Squisq's React
packages (ESLint, and `packages/engine/test/headless.test.ts` loads it in plain
Node), so a pipeline takes what it needs from them as an argument. New AI
pipeline logic goes in `packages/engine/src/ai/`, its panel in
`packages/react/src/Ai/`. The platform layer names the app only
through `AppIdentity` (`packages/core/src/host/app-identity.ts`, read in main
from `packages/desktop/main/app-identity.ts`); never spell the renderer origin,
deep-link scheme or Gezel app id as a literal.

`DocBlocksShell.tsx` and `docblocks.css` hold both layers today and are held to
their size by `packages/react/test/shell-size-ratchet.test.ts`: move code out
(a controller, a hook, an operation such as `DocBlocksShell/open-folder.ts`)
and lower the bound in the same change; never raise it to fit new code.

### `DocumentSession` is the transaction boundary for active documents

`packages/core/src/document/` owns the open document across every surface:
revisions, the single commit drain, dirty/save/error/conflict state, target
transitions, retarget/delete ordering, external observations, close
preparation, the recovery journal, conflict copies and three-way merges.

- Editors capture a `{ targetKey, generation }` scope and pass it to
  `session.edit()`, so an obsolete editor cannot write into a newer document.
- Read the next document through `transitionWithLoad()`; rename and delete the
  active document through `retarget()` / `delete()`; never change a save path
  from a React effect cleanup.
- Automatic save failures use the session's bounded retry schedule; never add
  an unbounded loop or report a manual save before `flush()` resolves.
- `useExternalDocumentObserver` is the one place that looks at the file under
  the open document; do not add a second observer or freshness timer. New
  change sources publish a change hint (`filesystem/change-hints.ts`).
- The session never drops text by its own choice. Merges go through
  `DocumentLineage.merge`, never bare `mergeText`.

Everything else (recovery tiers, conflict copies, lineage, concurrent saves,
the two-device simulation) is in
[`docs/architecture/document-session.md`](docs/architecture/document-session.md).

### `FileSystemProviderV2` is the storage correctness boundary

`packages/core/src/filesystem/v2.ts` is the byte-authoritative contract and
every built-in backend implements it directly. The text API (`types.ts`) is
implemented once, by `FileSystemTextFacade` (`filesystem/text-facade.ts`), over
any v2 provider; never give a backend its own text code. App storage code
calls `requireFileSystemProviderV2(provider)`; public core and kit functions
still accept a provider written against the text interface alone.
Paths are branded `WorkspacePath`s from `parseWorkspacePath()`; absence is
`null` only for typed `not-found`; callers branch on `capabilities`, never on
provider classes; every backend passes
`packages/core/test/helpers/filesystem-v2-conformance.ts`. The desktop has
exactly one storage bridge, `host.fsV2`: there is no text `fs` IPC. Details,
including the shared workspace index and change hints, in
[`docs/architecture/storage.md`](docs/architecture/storage.md).

UI code (`packages/react`, `packages/site`, `packages/desktop/renderer`,
`packages/vscode/webview`) **must not** call `indexedDB`, `node:fs`, or
`electron` directly. Electron main must re-parse paths and prove physical
workspace containment; renderer validation is not a security boundary.

### Ask what the host can do, never which host it is

`packages/core/src/host/capabilities.ts` derives capabilities from which bridge
members are present (`hostSupports(...)`, `hasDocBlocksHost()`,
`getHostCapabilities()`); a host whose `env` fails `parseHostEnvironment()`
reports nothing. `isElectronHost()` is deprecated and lint-banned in
`packages/react` and every renderer. Everything optional on `DocBlocksHostAPI`
is optional in the type; do not add a non-optional member unless every host
must provide it. The capability tests assert against a full Electron-shaped
host, a reduced mobile-shaped host, and none.

### `DocBlocksHostAPI`, and IPC channels as data

`packages/core/src/host/types.ts` is the contract the desktop preload and the
Capacitor host (`packages/mobile/src/host.ts`) both implement. On desktop a
call crosses two processes, and a channel is defined once, as data, in
`@bendyline/docblocks/host/ipc` (`packages/core/src/host/host-channels.ts`):
name, argument parsers, result type. Main registers it with
`handleTrustedChannel` (sender check, argument count, parsers); the preload
exposes it with `invoker` (`packages/desktop/preload/channel-invoker.ts`); the
compiler checks the table against the API interface. A new channel goes in the
table. The AI core's channels (status, preferences, models, catalogs, chat,
turns) are Gezel's app kit's: main's `registerAiHostIpc` and the preload's
`createAiHostBridge` define and serve them under `AI_KIT_CHANNEL_PREFIX`, and
the table holds only what DocBlocks adds (device check, fact check, images).
`packages/desktop/test/ipc-channel-table.test.ts` fails on a string
literal naming a channel anywhere in main or the preload. Adapters take the registrar as a parameter where they can, so
they are unit tested without Electron (`packages/desktop/test/ipc-fs-v2.test.ts`).

### Failures leave a record; the desktop recovers its renderer

A failure the app deliberately continues past calls `noteSwallowed(scope,
error)` (`packages/core/src/host/diagnostics.ts`) instead of an empty `catch`.
Every surface keeps the latest entries in memory; the desktop writes them, and
renderer errors, to a rotating `main.log` in the OS logs folder (Help › Show
Log Files). Nothing leaves the device. When the desktop renderer dies, main
reloads it (`packages/desktop/main/renderer-recovery.ts`, two a minute, then it
asks) and the recovery journal restores unsaved typing; a hung renderer gets a
Wait/Reload question. Android rebuilds its activity when the WebView renderer
ends (`RenderProcessRecovery.java`); iOS's Capacitor already reloads.

### AI is an optional Gezel sidecar behind `host.ai`

`packages/core/src/host/ai.ts` names no provider; `packages/react` renders it
and never learns what is behind it. Load-bearing rules, each with a test:

- **Opt-out starts nothing**: no Gezel connection, grant request or hosted
  fallback until the person ticks the box.
- **Only a gesture can prompt**: startup and re-enabling reuse a stored grant
  or fall back to DocBlocks' private host, never a new consent dialog.
- **Every stream ends exactly once**, scoped to the renderer that started it.
- **Models never write**: Ask stages changes on cards; diagrams and charts are
  compiled from JSON specs and menus, never written by the model (except
  Illustration, at 16K+ context); prompts and gates for slides and study cards
  live in Squisq.
- **docbench measures what the editor sends**: keep AI logic headless
  (`@bendyline/docblocks-engine/ai`) and bump `DOCBENCH_VERSION` when a change
  moves a score.

The full account (Gezel connection, knowledge, tool turns, hosted service,
native payload staging, diagrams, charts, table analysis, design graphics,
summaries, study cards) is in [`docs/architecture/ai.md`](docs/architecture/ai.md).

### Speech runs natively behind `host.speech`

Dictation and narration are desktop and phone features behind
`packages/core/src/host/speech.ts`, sibling to `host.ai`. Desktop runs
`gezel-whisper-server` and Kokoro in a `utilityProcess`, never in main, and
downloads models only from a Settings gesture. Voice notes live in
`packages/react/src/VoiceNotes/`. See [`docs/speech.md`](docs/speech.md) and
[`docs/voice-notes.md`](docs/voice-notes.md).

### The CLI has one current command contract

[`docs/cli.md`](docs/cli.md) is authoritative for every `docblocks` command.
Register each command once in `packages/cli/src/program.ts`; export any
programmatic API from the side-effect-free `packages/cli/src/index.ts`; keep
`packages/cli/README.md` in step. Direct build/convert/video commands run with
the invoking process's filesystem authority; do not describe them as having MCP
root grants, and do not bypass the artifact-first boundary in MCP to imitate them.

### MCP is artifact-first and Squisq-registry-backed

[`docs/mcp.md`](docs/mcp.md) is authoritative. Wire types and parsers live in
`packages/core/src/mcp/`; agent tools register from
`packages/cli/src/mcp/agentic-tools.ts` behind the one surface `server.ts`
assembles. Sources are inline Markdown, root ID plus path, or session artifact
URIs; root IDs never grant authority (startup `--allow-read`/`--allow-write`
do). Results are session-scoped `ArtifactRef`s; durable output is an explicit
`save_artifact`. The linked Squisq CLI registry is the conversion capability
source of truth: `MCP_FORMAT_CAPABILITIES` accounts for every registry format,
and `packages/cli/test/documentation.test.ts` keeps the docs aligned.

### Layout is one form-factor system, stamped as `data-db-*`

`packages/react/src/layout/` owns every breakpoint from the shell's measured
box; `docblocks.css` keys off the stamped attributes and has no width- or
hover-based `@media` rules (`packages/react/test/adaptive-styles.test.ts`).
Both panes stay mounted (the drawer hides with `visibility`), and the open
drawer sets `transform: none`. Details in
[`docs/architecture/layout.md`](docs/architecture/layout.md).

### `<DocBlocksShell>` is the canonical editor shell — for site, desktop and phones

The VS Code webview is the documented exception: it mounts Squisq's
`EditorShell` directly ([packages/vscode/webview/src/VscodeEditor.tsx](packages/vscode/webview/src/VscodeEditor.tsx)).
New UI inside the shell chrome belongs in `packages/react/src/`; editor-area
features that must work in VS Code go in Squisq or are wired into both.

### Documents beyond Markdown, and folder settings

- **Outside-in documents** (HTML, DOCX, PDF, PPTX, XLSX, and images) are edited
  through a hidden companion; companion rules live in
  `@bendyline/squisq-formats/outside-in`. See [`docs/outside-in.md`](docs/outside-in.md).
- **Workspace settings** live in `<root>/.docblocks/workspace.json`, created
  on the first explicit Save and never for all-default settings; one
  implementation in `packages/core/src/workspace-settings/`. Every durable
  commit reaches `afterWorkspaceCommit`; a new mutation path calls
  `notifyWorkspaceChanged` with the workspace it acted on. See
  [`docs/workspace-settings.md`](docs/workspace-settings.md).
- **Tasks, journals, Unfiled and chats are folders of Markdown files**, kinds
  recorded only in `<folder>/.docblocks/folder.json`; Ask's model never writes.
  See [`docs/architecture/folders-and-ask.md`](docs/architecture/folders-and-ask.md)
  and [`docs/home-and-folders.md`](docs/home-and-folders.md).

### Squisq is a dependency, not a fork

Editor-internal behavior (caret, selection, formatting, toolbar, plugins) lives in the optional `..\squisq` checkout and ships as `@bendyline/squisq*`. Patch upstream — never reach into `node_modules/@bendyline/squisq*` from this repo. Use `npm run link:squisq` for parallel development.

## Hard rules (enforced by ESLint or convention)

- **No `any`.** `@typescript-eslint/no-explicit-any: error` outside test files. Use proper types, generics, or `unknown` + a type guard.
- **No `console.log`.** `no-console: error` outside test files and CJS scripts. Surface errors through proper channels (VS Code `OutputChannel`, host API, CLI stderr).
- **No renderer-side Electron / Node imports.** Renderer = `packages/desktop/renderer/` + `packages/site/src/` + `packages/mobile/src/` + `packages/vscode/webview/`. These run in a browser context; importing `electron` or `node:fs` breaks the build for some surfaces and the security model for others.
- **No `vscode` import in the webview.** The VS Code webview is a sandboxed browser context. The host ↔ webview boundary is `packages/core/src/vscode/messages.ts` (runtime-validated discriminated unions) over `postMessage`.
- **Wire types live in `packages/core`.** Anything that crosses IPC, postMessage, HTTP, or MCP boundaries belongs in `core` — the host contract under `host/`, desktop IPC channels in `host/host-channels.ts`, storage in `filesystem/v2.ts`. Surface packages should not define their own copy.
- **A new desktop IPC channel is defined in the channel table**, registered with `handleTrustedChannel` and exposed with `invoker`; never pair a string literal in main and preload by hand.
- **A failure you continue past leaves a record.** Call `noteSwallowed(scope, error)` from `@bendyline/docblocks/host` in the `catch`, with the reason in a comment; an empty `catch` hides the failure from every log.
- **Kit code never imports product code** (`docs/architecture/layers.md`), and the platform layer names the app only through `AppIdentity`.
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
- **The canonical assurance gate is `npm run all`.** CI invokes it rather than copying its steps. It includes shipped-bundle budgets, desktop packaging configuration, packed public-package consumers, generated guidance freshness, all TypeScript surfaces, unit/integration tests, and every site, VS Code Web, source-desktop, and packaged-desktop E2E suite runnable on the current OS. Cross-platform CI jobs still cover desktop behavior and artifacts for the other operating systems. Off CI, Playwright reuses a server it finds on a default E2E port (5220 site dev, 5230 offline preview), so the gate never lets its E2E steps run there when one is taken: it assigns each step free ports (`DOCBLOCKS_E2E_SITE_PORT`, `DOCBLOCKS_E2E_OFFLINE_PORT`, read through `scripts/e2e-server-ports.ts`), and on an assigned port a suite always starts its own server. It names whatever holds a default port before the build — pid, command, the command that launched it, whether that launcher has exited (an orphan) and how to stop it — and after each E2E step reports any server the step left running. On macOS it holds `caffeinate -i` for its run, because a Mac that idle-sleeps on battery mid-run fails every test in flight at once on wake; closing the lid still sleeps it, and the site and VS Code Web suites then name the sleep and retry the test it broke once the lid is open.
- **Conventional Commits.** multi-semantic-release derives every published version bump from the commit messages that land on `main` (for a squash merge, the PR title). A message with no type is ignored for versioning, so a fix merged under one never ships a release. **Nothing enforces the convention** — there is no CI check and no local hook; `npx commitlint --from origin/main` checks a branch locally.
- **Dependency changes cool down for seven days.** Keep registry dependencies exact-pinned and let `.npmrc` enforce `min-release-age=7`; our own `@bendyline/*` packages (Squisq, Gezel, and their first-party siblings) are the only exception, and changing it is a policy change that must update the checker and `docs/dependency-governance.md` together. A release owner can admit one third-party version early only with a command-line exclusion naming that package alone, recorded in that document's override table; never by editing `.npmrc`. Every install script must have an exact-version approval in root `package.json#allowScripts`, and `npm run check:dependency-governance` must agree with the complete cross-platform lockfile. Follow `docs/dependency-governance.md`; never blanket-approve scripts or use `npm audit fix --force` to bypass the policy.
- **Git management is the user's job — never do it for them.** Do not create pull requests, create new branches, or create git worktrees. The user owns all branch, PR, and worktree management. Commit only when explicitly asked; otherwise leave the working tree and git state alone.

## Mobile host

`packages/mobile/src/host.ts` installs the native bridge before loading the shared shell; storage implements the v2 contract through the generic host provider, with process-scoped atomicity and no `watch` (the open document is re-checked on return, on a change hint, and on a heartbeat). Mobile AI and speech use Gezel's Capacitor SDK behind the same optional `host.ai` / `host.speech` seams, opt-in, gesture-only downloads, every stream terminal exactly once; never patch installed SDK files. Use `npm run mobile:build`, `npm run mobile:check`, and `npm run mobile:test:available`; no test may clear the personal app's documents. The full account (iCloud, Android storage, the Mac cloud helper) is in [`docs/architecture/mobile.md`](docs/architecture/mobile.md).

## Gotchas worth knowing

The longer explanations are in [`docs/architecture/gotchas.md`](docs/architecture/gotchas.md).

- **Run GitHub CLI outside the sandbox.** Authenticated/networked `gh` operations do not work inside the Codex filesystem sandbox in this workspace. Invoke `gh` with host execution (requesting sandbox escalation when required), keep the command narrowly scoped, and never print, export, or otherwise expose the authentication token.
- **The `app://` custom protocol** in the Electron renderer is load-bearing. It gives IndexedDB a stable origin (so workspaces persist across launches) and lets Monaco web workers load. Don't switch to `file://`.
- **VS Code dual build.** `extension.js` runs in the Node-backed host; `extension.web.js` runs in vscode.dev. Don't let Node-only imports (`fs`, `path` with Node semantics, `child_process`) sneak into the web bundle.
- **Workspace-roots whitelist.** `packages/desktop/main/workspace-roots.ts` enforces that the renderer can only read/write inside folders the user has explicitly granted. New filesystem operations must respect it.
- **Electron workspace paths are display-only.** Filesystem, reveal, FFmpeg, and Git detection IPC accept a registered workspace ID, never `WorkspaceDescriptor.rootPath`. Export, external-file, and repository operations use owner-scoped opaque grants.
- **Media resolves sidecar first, then document-relative (site and desktop)**, read-only, media only, never above the workspace root; writes always land in the sidecar.
- **Electron workspace identity is main-authoritative.** New roots use canonical-path SHA-256 IDs. Main repairs legacy collisions before registering roots, and the renderer reconciles/remaps its IndexedDB descriptors from `workspaces.list()` before restoring hash or last-session state.
- **Git repository expansion is explicit, but never a startup modal**: a nested or externally linked repository gets a quiet one-time offer (`GitGrantNotice`), never a confirmation on the detection path.
- **Clone cleanup owns staging only.** Reserve the final directory exclusively, clone into a hidden operation-owned staging tree, and publish with no-replace entry creation. Never recursively delete the final target on failure or cancellation.
- **Launch-file requests supersede startup navigation.** Main queues OS and second-instance argv received before a window exists; preload installs the `open-request` IPC listener before React mounts and retains a bounded FIFO backlog until the renderer subscribes. The shell claims a navigation generation as soon as each OS request arrives, before reading or decoding the resource; workspace-file requests await main-authoritative descriptor reconciliation, while async startup restoration and welcome seeding stop when that generation is superseded.
- **VS Code edits are complete coalescible snapshots.** The webview scopes every edit to its mounted host branch. Host ingress may collapse superseded client revisions into the latest snapshot, but close/save/external-change boundaries must drain that snapshot before acting.
- **CLI preview is local and allowlisted.** `docblocks serve` binds `127.0.0.1` unless network exposure is explicitly authorized, physically contains every read, and serves only documented preview asset types. Hidden paths, credentials, keys, and arbitrary repository files stay inaccessible.
- **Root mutation stays forbidden twice.** Core providers reject it semantically and Electron main rejects it again after physical root resolution. Never weaken either check.
- **Provider lifetime is explicit.** Persisted providers are retained/released by the shell; transient providers are owned by the transient registry. React effect cleanup must use the Strict-Mode-safe lease helper rather than call `dispose()` directly.
- **Squisq links need provenance verification.** `npm install` can replace the sibling symlinks with registry packages. `scripts/check-linked-squisq.ts` verifies the actual package realpaths, source/build freshness, commit/fingerprint, and registry/schema parity; run `npm run test:mcp:linked` when auditing MCP/API parity. It rebuilds and links the sibling checkout, runs the focused upstream format/media contracts, and then runs the MCP suite against that source.
- **MCP is local stdio today.** Session artifacts, root aliases, quotas, and cancellation assume one local server process. Do not describe them as remote URLs or durable jobs; a future HTTP transport requires authentication, principal isolation, Origin checks, and durable task cleanup.
- **`@semantic-release/github` must stay out of the `publish` step**, or every package release creates an asset-less GitHub Release that shadows `desktop-v*` and the updater claims the app is up to date.
- **No `AGENTS.md` per package.** Conventions live here at the root. Per-package READMEs cover package-specific scripts.
- **Mocha, not Vitest.** The test runner is Mocha (`packages/*/test/**/*.test.ts`) with `tsx` as the loader and Chai for assertions. Don't introduce a second runner.
- **There is no pixel-baseline suite.** Screenshot comparison was removed: baselines drifted with every intended UI change and never held across runner images. Cover layout numerically (computed geometry and colors, as `e2e/app.spec.ts` and `packages/desktop/e2e/titlebar-layout.spec.ts` do) and use `npm run ux:crawl` for human visual review.
- **The desktop editor toolbar shifts after first paint.** It registers a Print control _after_ first paint, so everything left of it shifts when the control lands; the status bar's word, character and proofing-issue counters settle asynchronously on top of that. Both geometries are covered numerically by `packages/desktop/e2e/titlebar-layout.spec.ts`.
- **The interface font is a user preference** (bundled `DocBlocks Fixed UI` by default, `System` to opt out), published only as `data-db-interface-font='system'` on the document root; there is no monospace metadata face.
- **Playwright covers source and shipped surfaces.** Root (`playwright.config.ts`) drives the site, `packages/desktop/e2e/playwright.config.ts` launches source Electron, the packaged desktop config boots the electron-builder artifact, and `packages/vscode/e2e/playwright.config.ts` uses VS Code for Web on port 3100. `packages/desktop/e2e/playwright.perf.config.ts` runs the memory guards (`perf/*.perf.ts`, kept out of the desktop suite by name): heap growth across repeated document opens, which caught a file-explorer leak at 113 KB per open, and no proofing engine while proofing is off. Run it after memory work and before a release; its bounds are set from the measurements noted in the test.
- **`packages/react` unit tests use happy-dom + a custom `renderHook` helper.** See `packages/react/test/helpers/renderHook.ts` — it's a ~50-line wrapper around React's `act` and `createRoot`, deliberately chosen over `@testing-library/react` to keep deps small. Mocha registers happy-dom globally via `packages/react/test/setup.ts` (loaded by root `.mocharc.yml`). Active-document persistence is tested through `DocumentSession`; do not reintroduce an independent autosave hook.
- **Theme fonts are served by each surface**, not by `packages/react`; `npm run check:site-fonts` fails when a surface cannot render a Squisq font stack.
- **Document exports draw diagrams as pictures** in the app (`Export/run-export.ts`); the CLI and MCP converters have no renderer and still export diagram source. Which diagrams each format pictures is one table, `DIAGRAM_POLICIES` in `@bendyline/docblocks-engine/export`; `docblocks convert` warns per output about the diagrams it left as source.
- **Proofing ships the engine, it never downloads one**: both harper binaries, a module-scope provider released after two idle minutes, `'wasm-unsafe-eval'` in `script-src`, and dismissals and the dictionary host-persisted, never in the document.
- **Linking Squisq silently invalidates Vite's dependency cache**: every dev-server Vite config keeps pinning `cacheDir` to `squisqAwareViteCacheDir`.
- **Late dependency discovery reloads the dev app**: a new `?worker` module belongs in its surface's `appEntries` for `squisqAwareScanEntries`.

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

| Task                           | Start with                                                                                                                             |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------- |
| Add a storage backend          | `filesystem/v2.ts`, `workspace-path.ts`, `fs-error.ts`, then the shared conformance fixture                                            |
| Add an Electron capability     | `core/src/host/types.ts` → a channel in `core/src/host/host-channels.ts` → `desktop/main/ipc-*.ts` → `desktop/preload/preload.ts`      |
| Add or change an AI pipeline   | `packages/engine/src/ai/` (headless; export it from `ai/index.ts`) → the panel in `packages/react/src/Ai/` → `docs/architecture/ai.md` |
| Change an export rule          | `packages/engine/src/export/` (both the app's `Export/run-export.ts` and the CLI's `convert` read it)                                  |
| Add a CLI command              | `docs/cli.md` → `packages/cli/src/commands/` → register in `packages/cli/src/program.ts`                                               |
| Add a VS Code message          | `packages/core/src/vscode/messages.ts` (runtime-validated discriminated union) — handle on both sides                                  |
| Add a shared UI component      | `packages/react/src/` — kit or product folder per `docs/architecture/layers.md`; exported via `src/index.ts`                           |
| Add a workspace setting        | `core/src/workspace-settings/settings.ts` + `schema.ts` → `react/src/Settings/WorkspaceSettingsControls.tsx`                           |
| Add a folder kind or task rule | `packages/core/src/folders/` → `packages/react/src/Home/pages.tsx` → `docs/home-and-folders.md`                                        |
| Add a new format converter     | Linked Squisq CLI registry in `..\squisq`; then `docs/mcp.md` and MCP target/fidelity exposure                                         |
| Change theming                 | `packages/react/src/styles/docblocks.css` + verify in all three surfaces and both themes                                               |
| Retone the Squisq editor       | The `--squisq-*` bridge in `docblocks.css` (search "Squisq chrome palette") — not a new per-selector rule                              |
| Change study cards             | Squisq (`@bendyline/squisq/study`, `editor-react/src/study/`); here only `react/src/Study/` and `docs/study-cards.md`                  |
