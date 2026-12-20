# The mobile host

Capacitor for iOS and Android. Build, packaging and device commands are in `packages/mobile/README.md`.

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
