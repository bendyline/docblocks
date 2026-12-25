# AI behind `host.ai`

The load-bearing rules are in AGENTS.md. This page is the full account of how DocBlocks reaches Gezel and how each AI feature keeps the model from writing what it should not.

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
with the document's title and headings (`packages/engine/src/ai/review-knowledge.ts`),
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
`@bendyline/docblocks-engine/ai`, with request bodies from the same
`buildChatCompletionBody` (`@bendyline/docblocks/host`) the desktop transport
uses, and Gezel's `eval:docbench` judges and scores the outcomes. Keep AI
logic headless so both can share it: the review loop lives in
`engine/src/ai/review-run.ts`, which the Review panel and the pack both drive. Changing a
prompt, a reply reader or a fixture changes what docbench measures; bump
`DOCBENCH_VERSION` in `packages/bench/src/pack.ts` when it changes a score.
See [docs/docbench.md](docs/docbench.md).

**AI slide wording is Squisq's protocol; DocBlocks only makes the calls.**
"Suggest with AI" in the presentation designer
(`packages/engine/src/ai/presentation-ai.ts`) asks the model to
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
the transport in `engine/src/ai/study-ai.ts`: `purpose: 'study'`, the reply format,
`searchKnowledge: false`, one request at a time, sized by the model's window
and reply cap. "Create quiz…" and "Create flashcards…" in the AI menu open
the view; they never start a run. Do not restate a card rule here — change it
in Squisq. Every reader that treats a document as the person's writing —
the workspace index and Ask, Review, Compose, Illustrate, the catalog —
leaves accessory blocks out (`workspace-index/content-source.ts`,
`engine/src/ai/ai-accessories.ts`).
