# Tasks, journals, Unfiled, and Ask

See also `docs/home-and-folders.md`. Code: `packages/core/src/folders/`, `packages/react/src/Home/`, `packages/react/src/Ai/` (panels), `packages/engine/src/ai/` (the Ask pipeline).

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
  remind about, the host keeps, re-arms and fires them. Word a reminder for the
  day it goes off, not the day it is scheduled: a closed phone app cannot
  reword it.
- Ask's model never writes. With tool turns (`host.ai.runTurn`, tools in
  `packages/engine/src/ai/ask-tools.ts`) its write tools only stage a change
  (`ask-changes.ts`); nothing reaches a file until the person accepts that
  change's card, an edit keeps a version first (`Home/keep-version.ts`) and is
  merged with the note as it is now, and a change is written only to the
  workspace it was proposed in. Do not add a tool that writes, deletes, or
  acts without a card. Without tool turns, what Ask suggests is structured
  output checked by `parseProposedActions` (`engine/src/ai/chat-actions.ts`): new tasks,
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
