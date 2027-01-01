/**
 * Mocha setup for the React package: install a DOM via happy-dom before
 * any test imports React. Required because `react-dom/client` looks up
 * `document` at import time and our hooks call `localStorage`.
 *
 * Registered globally for the workspace (see root .mocharc.yml) — the
 * other packages don't read DOM globals, so this is benign for them.
 */
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createRequire } from 'node:module';
import { TransformStream, WritableStream } from 'node:stream/web';
import { fileURLToPath } from 'node:url';

if (typeof (globalThis as { window?: unknown }).window === 'undefined') {
  GlobalRegistrator.register({
    url: 'http://localhost/',
    settings: {
      fetch: {
        interceptor: {
          // happy-dom performs a synchronous request in a child Node process.
          // No unit test needs one, but Node libraries that see these browser
          // globals think they are in a page: Playwright's bundled
          // source-map-support reads source files through synchronous XHR, and
          // every attempt spawned a child that crashed on localhost:80. Answer
          // without touching the network so it falls back to the filesystem.
          beforeSyncRequest: ({ request, window }) => ({
            status: 404,
            statusText: 'Not Found',
            ok: false,
            url: request.url,
            redirected: false,
            headers: new window.Headers(),
            body: null,
          }),
        },
      },
    },
  });
}

// happy-dom installs Node's classic stream classes as the web ones
// (`TransformStream = Stream.Transform`), so a transform's `writable` is a
// boolean, not a stream. Node's own web streams are the standard classes, and
// code that streams through them needs them back: Gezel's turn route, run in
// process by the desktop tests, answers with Server-Sent Events over one.
Object.assign(globalThis, { TransformStream, WritableStream });

// happy-dom does not implement Document.compatMode. Report standards mode, as
// every DocBlocks surface serves `<!doctype html>`; KaTeX otherwise warns at
// import and replaces katex.render with a function that always throws.
if (!('compatMode' in document)) {
  Object.defineProperty(document, 'compatMode', { configurable: true, value: 'CSS1Compat' });
}

// Parallel ../squisq and ../gezel checkouts are linked into this repository
// for local development. Node resolves dependencies from a symlink's physical
// target, which would give linked React packages ../squisq/node_modules/react
// (or Gezel's) instead of this test renderer's React instance. Alias the
// linked CommonJS cache keys to the host peers so hooks always use the
// renderer's dispatcher. Registry packages already resolve to the same files,
// making this a no-op for them.
const hostRequire = createRequire(import.meta.url);
const linkedRequires = ['@bendyline/squisq-editor-react', '@bendyline/gezel-app-kit/react'].map(
  (specifier) => createRequire(fileURLToPath(import.meta.resolve(specifier))),
);

for (const request of ['react', 'react/jsx-runtime', 'react/jsx-dev-runtime']) {
  const hostPath = hostRequire.resolve(request);
  for (const linkedRequire of linkedRequires) {
    const linkedPath = linkedRequire.resolve(request);
    if (linkedPath === hostPath) continue;

    hostRequire(request);
    const hostModule = hostRequire.cache[hostPath];
    if (hostModule) hostRequire.cache[linkedPath] = hostModule;
  }
}

// React 18's `act` checks this flag to decide whether to apply test-mode
// scheduling semantics. Without it, every `act` call logs "The current
// testing environment is not configured to support act(...)".
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
