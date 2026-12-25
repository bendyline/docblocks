# Layers

DocBlocks is the first of several apps built the same way: an Electron
desktop app, a Capacitor phone app and a web build around one React shell,
editing documents with Squisq and reaching AI through Gezel. This page
decides which code is the pattern and which code is DocBlocks, so the next
app reuses the first kind instead of copying everything.

Status: decided 2026-12-15. The layers are drawn inside the existing
packages first. A layer becomes its own published package only once two apps
use it.

## The layers

Each layer may use the layers below it, never the ones above.

| Layer | Name      | What it is                                                                                                                                                                                                                                           | Where it lives today                                                                                                                                                                                                                                                |
| ----- | --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 4     | Product   | What makes the app DocBlocks: Home, Tasks, Ask, Voice notes, Study cards, presentation and video assistants, the prompts and rules behind its AI features, welcome content, marketing pages.                                                         | `packages/react/src/{Ai,AutoVideo,Home,Presentation,QuickJot,Study,Tasks,VoiceNotes}`, product parts of `DocBlocksShell/`, `packages/site/public/`                                                                                                                  |
| 3     | Shell kit | The app chrome any document app needs: workspace and file explorer, folder picker, settings framework, app menu, dialogs, layout and form-factor system, preferences, the design tokens, the editor host wiring.                                     | `packages/react/src/{AppMenu,Calculation,components,FileExplorer,FolderPicker,Git,hooks,layout,preferences,Proofing,WorkspaceIndex,WorkspacePicker,WorkspaceSettings}`, generic parts of `DocBlocksShell/`, the token and layout sections of `styles/docblocks.css` |
| 2     | Engine    | Headless document work: convert, export, render, inspect, index, and AI tasks over documents, with no window. Each host supplies capabilities it has (a renderer that can draw, a model).                                                            | `packages/engine` (`@bendyline/docblocks-engine`: the AI pipelines and export planning), `packages/cli` (convert, build, video, MCP)                                                                                                                                |
| 1     | Host kit  | Everything between a page and a device: the host contract and capability derivation, wire validation, IPC channels, storage (v2 contract, backends, conformance suite), the document session and recovery, diagnostics, and each host's native half. | `packages/core`, `packages/desktop/{main,preload}`, `packages/mobile/src/host.ts` and its native projects, the VS Code host                                                                                                                                         |
| 0     | Platforms | Squisq (editor, formats, rendering) and Gezel (models, knowledge, speech).                                                                                                                                                                           | sibling repositories, pinned exactly                                                                                                                                                                                                                                |

A surface app (`packages/site`, `packages/desktop/renderer`,
`packages/mobile/src`) is a thin composition of layers 1 to 4: it picks a
host, mounts the shell, and passes product features in. The desktop renderer
is 36 lines; keep it that way.

## Rules

- **Down only.** Kit code never imports product code. ESLint enforces it for
  the shell kit folders in `packages/react` (`SHELL_KIT_FOLDERS` and
  `PRODUCT_FOLDERS` in `eslint.config.js`); `packages/core` cannot import
  React at all. When kit code needs a product feature, the feature comes in
  as a prop, a slot or a registration, never as an import.
- **Identity is one value.** The host kit says which app it serves only
  through `AppIdentity` (`packages/core/src/host/app-identity.ts`): product
  name, renderer origin, deep-link scheme, Gezel app id, Documents folder.
  Desktop main reads it from `main/app-identity.ts`. Packaging identity stays
  in `electron-builder.yml` and the Capacitor projects. Prose in dialogs still
  names DocBlocks; it moves to the identity when main's kit is extracted.
- **Contracts live in layer 1.** Anything that crosses a process or a host
  boundary is defined in `packages/core`: the host API, its capabilities, the
  storage contract, the IPC channel table (`@bendyline/docblocks/host/ipc`),
  the Capacitor wire (`@bendyline/docblocks/host/mobile`).
- **Engine work is headless.** A pipeline that needs no window must not need
  one: it takes its transport and capabilities as arguments, so the app, the
  CLI, MCP and docbench all run the same code. `packages/engine` may not
  import React, the editor, Squisq's React packages or Gezel's app kit's
  `/react` entry (its root, the AI wire and reference helpers, is headless and
  allowed): ESLint refuses it, and
  `packages/engine/test/headless.test.ts` loads every entry in plain Node with
  those packages unresolvable. Picture placement, for one, takes Squisq's
  source-editing helpers as an argument (`MarkdownSourceEditing`) because they
  ship inside the editor package.

## What is not yet in its layer

These are known and tracked in
`reports/architecture-review-20261215/REPORT.md` (gitignored):

- `DocBlocksShell.tsx` holds layer 3 and layer 4 in one component. Moved out so
  far: preferences (`preferences/use-persisted-preference.ts`), opening a
  folder (`open-folder.ts`), opening and switching saved workspaces
  (`workspace-providers.ts`), and the launch order (`startup-plan.ts`). Still in
  it: the effects that run those plans, document opening, and the product
  pages, which should become registrations.
- `docblocks.css` is one file for tokens, layout, kit and product styles.
- The AI pipelines moved to `packages/engine` (2026-12-15); what still needs
  a browser stays in `packages/react`: the auto-video run (speech synthesis,
  the video encoder) and narration recording. The product prompts and chart
  and diagram rules ride along in the engine for now: a second app replaces
  them by swapping the pipelines it calls, not by editing the engine.
- The app and the CLI still export through two pipelines (`Export/run-export.ts`
  over Squisq's formats, `cli/src/commands/convert.ts` over the Squisq CLI
  registry), but they share one plan (`@bendyline/docblocks-engine/export`):
  file names, the theme rule, and which diagrams each format pictures. Only
  the app can draw diagrams; the CLI says which ones it left as source text.
  Squisq's source-editing helpers still live in its editor package; moving
  them to `@bendyline/squisq/markdown` would drop the engine's argument.
- Desktop main is generic in what it does but still spells DocBlocks in
  dialog text and `DOCBLOCKS_*` environment variables.

## How the next app starts

Build it in this repository, against these folders, before extracting
anything. The second app is the test of every seam above: whatever it has to
copy instead of import is the next thing to move down a layer. Promote a
layer to a published package once both apps import it; extracting earlier
adds a third linked-dependency loop beside Squisq and Gezel.
