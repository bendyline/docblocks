# Storage: the v2 provider contract

The rules agents need are in AGENTS.md. This page is the full account of the v2 contract, its backends, and the shared workspace index. Code: `packages/core/src/filesystem/`.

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
