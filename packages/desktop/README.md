# docblocks-desktop

DocBlocks desktop application — an Electron shell around the DocBlocks editor for macOS, Windows, and Linux. The renderer mounts `<DocBlocksShell>` from `@bendyline/docblocks-react`, backed by real folders on disk instead of browser storage.

[Desktop overview and downloads](https://docblocks.com/desktop/)

Document and video exports offer **Open in app after saving** above Save. The
choice defaults to off and is remembered across documents, export formats, and
app launches; quick document export also follows it. Completed exports open in
the operating system's default application, except Markdown, which opens in
DocBlocks. Canceling or failing a save never opens a file. If opening fails,
the export remains saved and the dialog reports the opening failure separately.

## Layout

Three Electron processes, three directories:

```
main/       Main process — window lifecycle, IPC handlers, menus, tray, updater
preload/    contextBridge — exposes the host API to the renderer, nothing else
renderer/   Vite + React app — mounts <DocBlocksShell>; runs in a browser context
```

Key main-process modules:

- `ipc-fs-v2.ts` → `filesystem-v2-ipc-service.ts` → `node-workspace-filesystem-v2.ts` — the one storage bridge (`host.fsV2`); there is no text `fs` bridge
- `ipc-workspaces.ts` / `ipc-shell.ts` — other IPC handlers behind the host API
- `workspace-roots.ts` — whitelist enforcement: the renderer can only read/write inside folders the user has explicitly granted. **New filesystem operations must respect it.**
- `diagnostics.ts` / `rotating-log.ts` — `main.log` in the OS logs folder (Help › Show Log Files); `renderer-recovery.ts` reloads a renderer that died and offers a reload for one that hangs
- `menu.ts` / `tray.ts` — native menu and tray integration
- `updater.ts` — auto-update via electron-updater (checks this repo's GitHub Releases)
- `settings.ts`, `open-requests.ts`, `icloud-detect.ts` — persisted app settings, open-file handling, iCloud Drive detection
- `ipc-ai.ts` + `ai/` — optional AI through an in-process private Gezel service, with the user's standalone Gezel as an optional provider switch; off until the user opts in under Settings › AI assistance

Desktop packaging downloads the signed native archives from Gezel's releases
into `resources/gezel-native/`. The `beforePack` hook calls the exact installed
`@bendyline/gezel-inference/packaging` helper. Gezel selects its pinned release and
all published backends for the target architecture, verifies downloads before
extraction, and preserves the
release's license files and existing code signatures. Verified archives are
cached locally under `dist/gezel-native-cache/`; a corrupt cache fails packaging
and must be removed before retrying. Updating Gezel requires no separate native
version edit.

The text AI connector uses `connectDesktopEmbedding` from the App SDK host
entry point. Gezel owns stored-grant adoption, consent gating, private fallback,
model preparation, Apple model readiness, download observation, evidence
serialization, native verification, and host-environment restoration. The
state machine, renderer ownership, wire limits and IPC bridge are Gezel's app
kit (`@bendyline/gezel-app-kit`, bundled into main and the preload); DocBlocks
retains its error wording and model policy (`main/ai/ai-host.ts`),
preferences, owner-only token file (`main/ai/ai-credentials.ts` explains why not the keychain), editor prompts/transactions, and MAS seal
verification. `knowledgeContext` receives the host's prompt/message limits and
the request's knowledge query; drafts ask for numbered citations, which
`main/ai/fact-check.ts` checks with `@bendyline/gezel/grounding`;
model locality comes from SDK metadata, never from an engine name.

DocBlocks uses `@bendyline/gezel-inference` for its private host. The full
Gezel service consumes the same engines, model managers, native verification,
knowledge workers and OpenAI routes; the implementation is owned upstream once.
The inference package carries generated chat-model and knowledge-catalog data
from the pinned Gilde release, without the product UI, Office integration,
agent orchestration, MCP server or complete community catalog. `afterPack`
checks that the full service did not return and that runtime assets remain.

The desktop pins published releases exactly: `@bendyline/gezel-inference`
`1.1.12` and `@bendyline/gezel-app-sdk` `1.2.13` at runtime, plus Gezel core
`1.3.12` and the app kit `1.0.0` as dev dependencies that tsup bundles into main
(the kit into the preload as well). The inference package brings its matching
client, catalog and knowledge packages. Inference `1.1.12` selects native
release `0.1.68`. The app kit names the App SDK as an exact peer, so the two
move together; `@bendyline/docblocks-react` depends on the same kit release.
Mobile runs the same core and App SDK, which its published Capacitor plugin
pins exactly. Tool turns (`runTurn`, `POST /v1/turns`), which Ask uses to read
notes and propose changes, need App SDK `1.2.9` or later.

Kokoro narration uses Gezel core's `planKokoroSpeech` export
from `@bendyline/gezel/kokoro`, which preserves word/source ranges for the
timestamped ONNX model. The model pin itself uses an existing upstream artifact
and requires no new native
engine build. See [speech timing](../../docs/speech.md#kokoro-export-and-model-updates).

Inference fixes, including MLX's Python prompt builder, ship in
`@bendyline/gezel-inference`. Updating only `@bendyline/gezel-app-sdk` or the user's
standalone Gezel does not update DocBlocks' private hosted service. To adopt an
upstream fix, publish the corrected inference package, update the desktop's exact runtime
pin and lockfile (and any companion packages required by that release), rebuild,
and restart DocBlocks. Do not patch the installed package's Python files.
MLX's launcher loads the script from the inference package when starting the
engine; existing model weights can be reused.

For local development against `../gezel`, run `npm run link:gezel` from the
DocBlocks root. This links the desktop's SDK, inference, and core contracts to that
checkout, preserving the installed packages for `npm run unlink:gezel`.
`npm run check:gezel-linked` prints the actual package paths and checks their
built entry points. Linking does not change release pins or the lockfile.

`npm run all` (through `build`'s preflight), `npm run build`, and desktop dev
startup rebuild linked Gezel's SDK/inference runtime dependency graph in order,
under Gezel's shared dependency-read lease. No dependencies are installed and
registry-only checkouts continue to use their pinned packages, including after
`npm install` replaces all local links. A leftover link marker does not require
the sibling checkout. `npm run unlink:gezel` clears the old configuration while
preserving any packages npm has already installed; saved copies restore only
packages that are still linked or missing. A partial link set or mixed checkouts
still fail the build. The build includes copied Python assets; it never
restarts a running Electron process. Restart the desktop app after rebuilding
to load the current backend. `npm run build:gezel-linked` runs this step alone.

When evaluating reasoning settings, verify the rendered model prompt as well as
the SDK request. Service `1.2.3` dropped `chat_template_kwargs` on text-only MLX
requests without tools or images: `reasoning_effort: 'none'` reached Gezel but
the model still started in a thinking block. The stream splitter assumed the
requested setting had applied, so thinking appeared as draft text. The upstream
`prompt_reasoning_test.py` regression covers this path. Compare omitted effort
with `none` only after adopting the fix, keeping the writing prompt, model,
sampling settings, and output budget the same.

Writing requests (compose and rewrite) omit a fixed output-token cap. For local
MLX, llama.cpp, Ollama, and DS4 models, the connector requests the reported
context capacity instead of falling back to a short catalog response budget;
reasoning tokens count toward that same capacity. Remote providers and models
without reported capacity keep their provider defaults. Model/context limits
still apply, and generated text shares DocBlocks' normal document-size boundary.
The draft dialog warns before requests estimated to exceed the selected model's
reported context, including room for a comparable rewrite and thinking. This is
an advisory text-size estimate, not tokenizer accounting or a universal context
size; a local runtime may configure less context than the model advertises.
Exact, unique selections are sent once rather than duplicated in the document
context. Write-view selections use Squisq's optional `EditorSelectionInfo.markdown`
so headings, block annotations, inline formatting, and tables reach the model;
the plain-text selection remains the readable preview. Older editors fall back
to `text`. A truncated or interrupted draft stays editable and offers **Continue
draft**, which sends the original task plus the entire edited draft and appends
the response. Continuation does not discard source to make a request fit, and
may also reach the model's limit. Choose a smaller section or a larger-context
model when this happens. Known incomplete drafts require confirmation before
insertion or replacement; continuing and then applying is still one editor
undo step.
Writing also omits `reasoning_effort` so Gezel can use the selected model's
defaults. It can take longer to produce the first visible text, but reasoning
remains separate from the draft. A review on a local engine (MLX, llama.cpp,
Ollama, DS4) omits it too: in docbench's comparison (Qwen 3.8 27B and Gemma 4
E4B, December 2026) thinking raised review scores by about 7 points on both
models, and Gezel's MLX and llama.cpp engines keep a capped request's thinking
outside its cap, so the review's 8,192 tokens stay for findings. A review on a
remote model keeps `none`; it was not measured, and OpenAI counts reasoning
inside the cap. Chat, diagram, chart, study, and narration requests keep `none`:
thinking did not help them and made each 3 to 10 times slower. The connector's
real-SDK tests pin these policies.

Draft dialogs request `stream_options.include_progress` alongside usage. Gezel's
opt-in `gezel_progress` chunks carry request-local loading, queue, prefill,
reasoning, and writing status; percentages and token counters are shown only
when measured by the engine. These chunks contain no prompt or reasoning text
and remain separate from draft content and terminal events. Older services fall
back to elapsed time and received characters. Full phase reporting requires the
Gezel service progress extension, either built through the local links above or
released and adopted using the service pin/rebuild procedure; widening the SDK
types alone does not enable it in an already installed service. The connector
also validates the extension when using the current SDK's pass-through stream
parser.

After AI opt-in, and before the service starts, DocBlocks checks the engines in
the directory it supplies as the SDK's `host.nativeBinDir`. They must be the
native release this build's Gezel pins, and complete: every pinned file at its
pinned size, plus the pinned symlinks. A Mac App Store build, which Apple
re-signs, checks only that its two executables are present. This startup check
deliberately skips hashes and signatures (`checkNativePayload` in
`main/ai/gezel-staged-native.ts`). The operating system's code signing
protects an installed app, and a check inside the same app could not add to
it. Gezel's packaging helper verifies the archives against its pins when they
are staged. The Microsoft Store and Mac App Store packages are verified again
before upload, hashes and signatures included (`scripts/check-store-packages.ts`).
Every packaged build uses `distributionProfile: 'store'`, so missing or invalid
engines fail visibly instead of triggering executable downloads. Model weights
remain data downloads initiated by **Add model**. Source builds use the same
profile: `npm run stage:gezel-native` stages this machine's engines into
`dist/gezel-native/<os>-<arch>` with the packaging helper, and the app runs
them after the same check.
An absolute `DOCBLOCKS_GEZEL_NATIVE_BIN_DIR` points it at another staged
payload. A source build never downloads an engine at runtime; `dev` warns when
the staged payload is missing or older than the installed service's pin.

### The iCloud helper (macOS)

On a Mac, a folder in iCloud Drive is ordinary files to DocBlocks, which hides
the versions iCloud sets aside when two devices save the same document. A small
native helper, `docblocks-cloud-helper`, reads them and moves them into the
document's sidecar (`name_files/conflicts/`), where the editor offers them for
review. It is the `CloudHelper` target of the Swift package that also holds
the iPhone and iPad storage layer (`packages/mobile/native/ios`), so both
platforms collect versions with the same code.

`beforePack` builds it from source (`scripts/stage-cloud-helper.cjs`, needs the
Swift toolchain) and packaging places it in `Contents/Helpers`, signed by the
app's own signing pass; in the Mac App Store build that gives it the inherited
sandbox, which `scripts/check-store-packages.ts` verifies. A source checkout
stages it with `npm run stage:cloud-helper` and simply runs without it
otherwise. It needs macOS 13 or later; on macOS 12 the editor works as before
and set-aside versions stay with iCloud. The main process starts it on first
use, sends one JSON request per line (`main/cloud-helper.ts`), and decides when
to look (`main/cloud-conflicts.ts`): when a folder opens, when a document is
read or changes on disk, when the app comes forward, and when the computer
wakes. Everything it does is best effort, and it only ever adds files.

macOS distributions support Apple Silicon only; 2.7.1 is Intel Macs' final
version (see [Intel Macs](#intel-macs)). Mac App Store builds include
AI through a private service inside `userData/ai/gezel`, with standalone Gezel
discovery and external model borrowing disabled. AI remains off until opt-in.
The first MAS implementation offers Apple Intelligence through the bundled
Foundation Models helper and downloaded GGUF weights through llama.cpp/Metal.
Apple readiness failures remain visible in Settings. ML Kit GenAI is an Android
provider, not a macOS API. MLX is withheld in packaged builds until a frozen
Python runtime is bundled; bundling UV alone does not supply that runtime. MAS
packaging therefore omits UV, which would otherwise install Python packages at
runtime.

MAS packaging first verifies the upstream native pins, moves executables into
`Contents/Helpers` and Metal libraries into `Contents/Frameworks`, and preserves
their logical resource paths with sealed symlinks. It signs executables with
sandbox inheritance and libraries with the app identity and no entitlements.
The enclosing app seals a manifest of the resulting bytes, and
`check-store-packages` verifies those hashes, native locations, symlinks,
signatures and executable inheritance before upload. Direct macOS builds
preserve the upstream Developer ID signatures.

At startup, a shipped build checks only that its engines are the release its
Gezel pins and are complete: every pinned file is present at its pinned size,
or, in the Mac App Store build, which Apple re-signs (App Store and TestFlight
differently), its two executables are present. It does not hash or
signature-check them. The operating system's code signing protects the
installed app, and a check that lives inside that same app could not add to
it. Packaging is where hashes and signatures are verified. A failed check tells
the person to reinstall DocBlocks; a source build says to restage instead.

The inference pin `1.1.12` selects native release `0.1.68`.
Signed MAS build and runtime qualification remain separate release gates.
See [the native release handoff](../../docs/desktop-ai-native-release.md).

## Knowledge catalogs in AI settings

The desktop AI bridge exposes optional `host.ai.knowledge` inventory and actions.
Settings lists installed catalogs, offers curated downloads and updates, shows
progress and failures, and lets users enable, disable, or confirm removal of a
catalog. Catalogs belong to the connected provider: switching between built-in
AI and standalone Gezel switches the catalog registry. Removal from standalone
Gezel affects other apps using that registry. Catalog downloads require explicit
gestures. A catalog in use finds next to nothing until the provider's relevance
model is installed, so that one-time download (23 MB) starts with the gesture
that puts a catalog to use: downloading one or switching one on. The Add dialog
says so. While the download runs Settings says so, and while a catalog is in use
and the model is still missing (a catalog added by an earlier version, or a
download that failed) Settings says "Your catalogs need a 23 MB model to find
relevant passages" with a link that starts it. A refused model download never
fails the catalog change. Opening Settings or querying never starts it, and the
UI never calls the model a reranker.

Writing, review, and chat all call the SDK's `knowledge.retrieve` before
inference and leave ranking to the SDK: Gezel ranks passages with the relevance
model when it is installed and otherwise returns only what its own bar for
unranked catalog hits admits. Retrieved passages are bounded against the prompt
budget, marked as untrusted evidence, and retain their catalog/version
citations. Knowledge never blocks a request: when retrieval fails or answers
with anything malformed, the request goes without passages and the main process
logs one warning. No enabled catalogs or no matches produces an empty reference
context. Gezel's bundled Handboek is never offered to apps. Catalog installation
can prepare its embedding model as part of that
explicit download. Mobile hosts without this optional SDK capability do not
expose catalog management.

The pinned App SDK `1.1.4` and service `1.2.4` provide the `knowledge` grant and
`/v1/knowledge/{state,update,retrieve}`. Existing inference-only grants require
reconnection with the typed verification code; silent reconnect must never
open a consent prompt.

## Architecture rules

- **The host API is the only seam.** The contract lives in `packages/core/src/host/types.ts` (`DocBlocksHostAPI`); `main/ipc-*.ts` implements it and `preload/preload.ts` exposes it. All three must stay in sync. The renderer calls `getDocBlocksHost()` / `isElectronHost()` from `@bendyline/docblocks/host`.
- **The renderer never imports `electron` or `node:*`.** It's a browser context; everything native goes through the host API.
- **The `app://` custom protocol is load-bearing.** It gives IndexedDB a stable origin (workspaces persist across launches) and lets Monaco web workers load. Don't switch to `file://`.
- **No FFmpeg is distributed.** The renderer once packaged the pinned ffmpeg.wasm core under `dist/renderer/ffmpeg-core/`; that build is GPL-2.0-or-later and could not be reconciled with the Mac App Store's terms, so it was removed from every surface. Video export runs on WebCodecs plus the MIT-licensed `mp4-muxer`; Animated GIF is no longer offered in the editor and remains a CLI/MCP capability backed by a system FFmpeg binary. `ipc-ffmpeg.ts` still _detects_ a host-native FFmpeg but the desktop runtime never bundles one. Main still adds COOP/COEP to trusted renderer responses, now purely as hardening.

## Development

```bash
# From the monorepo root
npm run app

# Or from this package
npm run dev            # Vite dev server on port 5221 + Electron, concurrently
npm run start          # launch Electron against the last build
```

Source launches use a separate `DocBlocks-dev` Electron profile and always
start on `DocBlocks-dev` inside the operating system's Documents folder. This
keeps installed-app settings, registered workspaces, and last-document state
out of development while leaving the development workspace persistent across
restarts. An explicit `--user-data-dir` still overrides the development
profile for one-off isolated runs.

Main/preload changes rebuild on disk but **do not restart the running app**.
Save recordings and documents, then restart `npm run dev:desktop` to load those
changes. The watcher prints a reminder after each rebuild. This keeps unsaved
recordings in the renderer alive while code is edited.

Screen recording asks which screen or application window to share before
previewing. On supported macOS versions Electron uses the system picker;
elsewhere a native menu lists **Screens** and **Application windows**.
Dismissal cancels capture; it never selects the primary monitor automatically.
The recording dialog's **What to record** controls offer a whole surface or a
coordinate region, measured in captured pixels from that surface's top-left.
Region capture crops the preview and saved video, with audio unchanged.

## Build & package

Workspace file reads and writes support **1 GiB per file**. The renderer uses
4 MiB IPC chunks and main stages transfers on disk before committing through
the normal filesystem provider. Incomplete transfers never replace the target.
Transfers are scoped to the renderer/provider, expire after two idle minutes
(15 minutes total), and allow at most four active transfers with 2 GiB of spool
reservations. Individual legacy IPC messages and complete workspace snapshots
retain their separate 100 MiB budgets.

The shared recorder stops at **900 MiB total** across recording tracks and
keeps final encoder chunks intact. This is a soft threshold: delayed encoder
output can exceed it. The review dialog shows the size and provides media and
timing backup downloads, including after a failed document save. Capture is
still held in renderer memory until saved or downloaded; it is not crash-durable.

```bash
npm run build          # renderer (Vite) + main/preload (tsup) into dist/
npm run dist           # build + electron-builder for the current platform
npm run dist:mac       # or :win, :linux, :snap, :flatpak
npm run dist:dir       # unpacked smoke build for local inspection
```

electron-builder config is in `electron-builder.yml` (appId `com.bendyline.docblocks`, product name **DocBlocks**); artifacts land in `dist/artifacts/` named `DocBlocks-<version>-<os>-<arch>.<ext>`. App icons are regenerated with `npm run icons`.

On macOS, `dist:dir` disables the hardened runtime for its ad-hoc-signed local
artifact. Ad-hoc signatures have no common Team ID, so hardened library
validation otherwise rejects Electron Framework before the app can start.
Installers and release builds continue to use the hardened runtime and the
normal signing and notarization configuration.

Direct-download releases include Apple Silicon builds for macOS and x64 and
arm64 builds for Windows and Linux. Linux ships both AppImage and Debian packages
for each architecture.

### Store packages

The **Release Store Builds** workflow (`.github/workflows/store-release.yml`)
builds the Mac App Store `.pkg` and x64 and arm64 Microsoft Store packages, with
the mobile store builds, and attaches them only to a private draft release. With
`publish: testing` (the default), separate jobs send the Mac App Store `.pkg` to
TestFlight and the Windows packages to the `DocBlocks CI` package flight in the
Microsoft Store.

The flight job runs only from `main`. It stops once Microsoft accepts the
packages; certification then takes hours to days, and the flight reaches only
its tester group. Testers get the flight's package instead of the public one.
To release a build, start an update in Partner Center after the flight is
published, copy the packages from the flight on its Packages page, update What's
new, and submit. CI never touches the public listing: the submission API resends
the price with every update there, and can make the paid app free without an
error.

```bash
# MAS needs embedded.provisionprofile and the MAS signing identities.
npm run dist:mas -- -c.mas.bundleVersion=42
npm run check:store-packages -- mas 42
# Windows only; one electron-builder process per architecture.
npm run dist:appx
npm run check:store-packages -- msix
```

The workflow's run number, or its optional `build_number` override, becomes the
MAS `CFBundleVersion` through `mas.bundleVersion`. Never set `BUILD_NUMBER` in a desktop build's environment:
electron-builder appends it to the version (`2.7.8.42`), which App Store Connect
rejects. The Microsoft Store reserves the fourth MSIX version field, so a Store
resubmission needs a new desktop version. `check-store-packages.ts` reads the
built bytes: each AppX package's identity, architecture, version and minimum
Windows version against `electron-builder.yml`, that it declares exactly the
`runFullTrust`, `microphone` and `webcam` capabilities, that it holds no
`uv.exe`, and the app's own check over its unpacked Gezel engines; for MAS, the
installer and
app signatures against the embedded profile's team, the entitlements,
`Info.plist` (including the exempt-encryption declaration), the helper set, and
the app's own runtime verifier over its Gezel engines.

Every build leaves out UV (`uv.exe` on Windows, `uv` on macOS and Linux). It
only provisions Python for MLX and installs code at runtime, and shipped builds
run Gezel's store profile, which refuses both.
`stage-gezel-native.cjs` removes it and `main/ai/gezel-staged-native.ts` drops
it from the pins Gezel verifies against. Change both together. The Mac App
Store package is the one exception in how: its engines are staged whole,
because `prepare-mas-gezel.cjs` checks every pin before it removes UV itself.

`app.asar` also leaves out the MLX provider's Python sidecar and zod's
TypeScript sources (`electron-builder.yml`). Neither is read by a shipped build.

### Windows update feeds

Each release publishes three NSIS installers and one updater manifest for each:

| Manifest               | Installer                                        | Read by                                                               |
| ---------------------- | ------------------------------------------------ | --------------------------------------------------------------------- |
| `latest-win-x64.yml`   | `DocBlocks-<version>-win-x64.exe`                | x64 installs after 2.7.14                                             |
| `latest-win-arm64.yml` | `DocBlocks-<version>-win-arm64.exe`              | arm64 installs after 2.7.14, and x64 installs emulated on ARM64       |
| `latest.yml`           | `DocBlocks-<version>-win.exe` (both in one file) | 2.7.14 and earlier; later versions when their own manifest is missing |

An update therefore downloads only the build it installs, about a third of the
combined installer on arm64.

- electron-builder lists all three installers in one `latest.yml`. The release
  workflow step "Prepare Windows updater manifest" runs
  `scripts/prepare-windows-updater-manifest.ts`, which checks each installer's
  size, SHA-512 and blockmap against that entry and then writes the three
  manifests. The manifest names come from `main/updater-feed.ts` and a test
  pins them: installed apps ask every later release for them.
- Never stop publishing `latest.yml` or the combined installer. Versions up to
  2.7.14 read nothing else, and it is what a later version falls back to.
- `WindowsUpdater` (`main/updater-windows.ts`) selects the feed. An x64 build
  emulated on an ARM64 machine follows the arm64 feed, as the combined installer
  always installed the native build there.
- electron-updater builds each update from the installer that was last run,
  which it keeps in `%LOCALAPPDATA%\docblocks-desktop-updater`, and trusts that
  file to be the one its blockmap describes. Before a differential download
  `WindowsUpdater` compares the two sizes (`main/updater-differential.ts`) and
  downloads the installer whole when they differ. Without that check the update
  downloads a differential, fails its SHA-512, and downloads everything again.
  That happened to every install whose last installer was a per-architecture
  one while the feed named only the combined installer.

### Intel Macs

DocBlocks 2.7.1, published 2026-10-15, was the final version for Intel Macs
(`intel-mac-final.json`). The bundled AI and speech engines have no Intel builds.
Also, electron-updater on an Intel Mac reports a failed download for any feed
that has no Intel zip. So Intel support ended with one deliberate build rather
than a dropped architecture:

- The 2.7.1 release published one extra x64 update zip, with no `.dmg` and no
  blockmap. Every later `latest-mac.yml` adds an entry that points at it through
  `../desktop-v2.7.1/`, so an Intel install on any earlier version still updates
  to its final build. The release workflow step "Point Intel Macs at their final
  release" copies that entry from 2.7.1's published `latest-mac.yml` with
  `scripts/intel-mac-final-feed.ts`. Never delete or replace the 2.7.1 release's
  x64 zip or `latest-mac.yml`, and never publish a blockmap for the zip.
- On a real Intel Mac, that build never checks for updates. It explains this once
  at first launch and again on **Help > Check for Updates**. Rosetta-translated
  x64 builds on Apple silicon keep updating and move to arm64.
- Nothing builds for `darwin-x64` any more: `stage-gezel-native.cjs` refuses it,
  the feed script rejects any other Intel entry, and a test pins the version. The
  version is permanent; raising it would point Intel Macs at a release with no
  Intel zip.
- An Intel Mac updating from 2.6.2 or earlier shows the newest version number in
  its update banner, because that banner is the old client's, and then lands on
  2.7.1.

The editor keeps its macOS 12 minimum. Optional bundled AI and dictation require
**macOS 13.3 or later** or **Linux glibc 2.38 or later**, on both Linux
architectures. Ubuntu 24.04 and Debian 13 meet that libc floor; Ubuntu 22.04 and
Debian 12 do not. Narration has its separate macOS 14 minimum. On older systems,
Settings explains why the affected features are unavailable; editing and export
remain available. A compatible running standalone Gezel remains usable without
starting DocBlocks' bundled service.

`native-platform-policy.json` is shared by the runtime gates and packaging checks.
Both staging and `afterPack` inspect every real binary in `gezel-native`, including
shared libraries: Mach-O minimum OS load commands and ELF required symbol versions
(not arbitrary strings or exported symbols). A higher requirement fails packaging.
Because these engines are optional and gated before launch, the Debian package
does not impose their libc floor on the editor; its description states the feature
requirement. See [OS qualification](../../docs/desktop-ai-native-release.md#os-qualification)
before treating a new payload as release-qualified.

The inference runtime no longer depends on canvas, keyring, resvg, ripgrep or
sqlite-vec, so their platform variants and staging code are no longer part of
DocBlocks. ONNX Runtime platform filtering, native engine pins, OS checks,
Windows runtime coverage and MAS signature verification still run during
packaging.

## Testing

```bash
npm run test:e2e                 # fast source-build Electron flows
npm run test:e2e:packaged        # package with electron-builder, then smoke the real app
npm run test:e2e:packaged:only   # smoke an existing dist/artifacts unpacked package
```

The source fixture (`e2e/fixtures.ts`) launches `dist/main/main.cjs` with a
throwaway `--user-data-dir` and an isolated workspace root passed via
`DOCBLOCKS_E2E_DEFAULT_ROOT`, so tests never touch `DocBlocks` inside your real
operating-system Documents folder or the persistent `DocBlocks-dev` workspace.
Both directories are removed after each test. Those tests cover boot, first-launch
workspace bootstrap, persistence across relaunch, and the IPC path-traversal
guard. Automation also exits when its final window closes on macOS and uses a
forced process fallback after a bounded graceful shutdown, so a failed launch
cannot leave a headless Electron process or Playwright worker behind. An
automated run never registers the `docblocks://` handler, so a test copy cannot
take it over from the installed app.

The window opens at 1280x800, clamped to the screen. The macOS and Windows CI
runners have 1024x768 screens, so their window is about 1024x728, and the
editor beside the file pane is narrower than the 720px some two-column layouts
need (the Ask page, the Summarization designer). To run as those runners do,
set `DOCBLOCKS_E2E_WINDOW_SIZE=1024x728`, which opens every test window at that
size.

Two hooks relax a security prompt — the screen-capture picker auto-selects a
screen, and the packaged permission-probe window may open. They apply only to
unpackaged builds and to `dist:dir` packages, which stamp
`docblocksAutomationHooks` into app.asar's package.json
(`main/automation-hooks.ts`). A release package keeps both prompts whatever its
environment says; its packaged smoke run skips the capture-grant test.

The packaged smoke uses `e2e/playwright.packaged.config.ts`. It resolves the
current platform's electron-builder `--dir` output, verifies `app.asar` and the
production Electron fuse wire, launches that executable, and checks the
sandboxed renderer and shell over renderer CDP. It deliberately does not use
Playwright's Electron launcher: that launcher requires the Node inspector,
which the production `EnableNodeCliInspectArguments` fuse disables. Set
`DOCBLOCKS_PACKAGED_EXECUTABLE` to smoke a previously downloaded unpacked
artifact rather than `dist/artifacts`.

## License

MIT
