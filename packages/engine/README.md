# @bendyline/docblocks-engine

Headless DocBlocks document work: the AI pipelines and the export planning,
with no window. The DocBlocks app, its command line, its MCP server and the
docbench model benchmark all run this code, so a document comes out the same
whichever one handles it.

It needs no DOM, no React and no editor. What a pipeline needs from those
comes in as an argument: a model transport (`ai: { chat }`), a Mermaid
validator, the editor's source-editing helpers.

## Installation

```bash
npm install @bendyline/docblocks-engine
```

## Entry points

### `@bendyline/docblocks-engine/ai`

The AI pipelines the editor's panels call: review, drafting, pictures and
diagrams, charts, study aids, presentation planning, narration rewrites, note
clean-up and Ask with workspace tools. Request builders, reply readers,
repairs and retries are all here, so another host drives them exactly as the
app does.

Every pipeline takes an `ai` object with the `chat` method of
`DocBlocksHostAiAPI` from `@bendyline/docblocks/host`; any transport that
honours it works.

```ts
import { reviewDocument, startReviewRun } from '@bendyline/docblocks-engine/ai';

// `contextWindow` is the model's, in tokens, or null when it is not known.
const start = startReviewRun(markdown, 'general', contextWindow);
if (start.kind === 'run') {
  const result = await reviewDocument(ai, start.run);
}
```

Placing pictures in a document (`illustrateDocument`, `planInsertions`)
takes Squisq's Markdown source-editing helpers as `editing`. They ship with
`@bendyline/squisq-editor-react`; `@bendyline/docblocks-react/ai` passes them
for you.

Each module is also importable on its own
(`@bendyline/docblocks-engine/ai/chart-plan`). Those paths serve the
DocBlocks app's panels and may change between releases; `/ai` is the stable
surface.

### `@bendyline/docblocks-engine/export`

The decisions every export makes:

- **File name and type**: `exportFileName`, `EXPORT_FORMAT_FILES`.
- **Theme**: `exporterThemeId` decides which theme to hand Squisq's exporters.
  A theme chosen for the export wins. Otherwise the document's own theme is
  used, then the workspace default, then Standard. `exportDialogThemeId`
  picks the theme an export dialog starts on.
- **Diagrams**: `DIAGRAM_POLICIES` says which diagram kinds each format draws
  as pictures. `diagramsLeftAsSource` lists the diagrams that an export with
  no renderer leaves as source text.

`formats` and `theme` import nothing (`@bendyline/docblocks-engine/export/formats`),
so a toolbar can use them without loading an exporter.

## License

MIT
