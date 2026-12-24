<!-- GENERATED FILE - run npm run generate:notices -->

# Third-Party Notices

This file is the distribution-level entry point for third-party software used by DocBlocks. The generated per-surface notices below are authoritative for their artifacts; they are derived from `package-lock.json`, workspace manifests, and the actual Vite/Rollup output graphs. This inventory is provided for engineering and review purposes and is not legal advice.

## Distribution notices

| Distribution                            | Notice shipped with the artifact                                                             | Inventory basis       |
| --------------------------------------- | -------------------------------------------------------------------------------------------- | --------------------- |
| DocBlocks Capacitor distribution        | [packages/mobile/THIRD_PARTY_NOTICES.txt](packages/mobile/THIRD_PARTY_NOTICES.txt)           | 223 locked components |
| @bendyline/docblocks npm package        | [packages/core/THIRD_PARTY_NOTICES.txt](packages/core/THIRD_PARTY_NOTICES.txt)               | 114 locked components |
| @bendyline/docblocks-engine npm package | [packages/engine/THIRD_PARTY_NOTICES.txt](packages/engine/THIRD_PARTY_NOTICES.txt)           | 146 locked components |
| @bendyline/docblocks-react npm package  | [packages/react/THIRD_PARTY_NOTICES.txt](packages/react/THIRD_PARTY_NOTICES.txt)             | 393 locked components |
| @bendyline/docblocks-cli npm package    | [packages/cli/THIRD_PARTY_NOTICES.txt](packages/cli/THIRD_PARTY_NOTICES.txt)                 | 354 locked components |
| DocBlocks site distribution             | [packages/site/public/THIRD_PARTY_NOTICES.txt](packages/site/public/THIRD_PARTY_NOTICES.txt) | 214 locked components |
| DocBlocks VS Code extension (VSIX)      | [packages/vscode/THIRD_PARTY_NOTICES.txt](packages/vscode/THIRD_PARTY_NOTICES.txt)           | 207 locked components |
| DocBlocks desktop distribution          | [packages/desktop/THIRD_PARTY_NOTICES.txt](packages/desktop/THIRD_PARTY_NOTICES.txt)         | 268 locked components |

The public npm package notices are explicitly included by each package's `files` allowlist. The VSIX content check requires its notice. The site precaches its notice and component manifest. Electron Builder copies the desktop notice, Electron license, and Chromium notices into every desktop distribution, and the packaged-desktop smoke test verifies them.

## Material non-JavaScript distributions

- The site ships 17 font-family license files from [packages/site/public/fonts/licenses](packages/site/public/fonts/licenses). The font binaries and their license files are copied together.
- Site, desktop renderer, and VS Code webview builds ship @ironcalc/wasm@0.8.4 as a deferred formula engine, together with the selected upstream MIT license.
- Desktop distributions embed Electron 43.8.13. Electron's MIT license and its Chromium third-party notice are copied from the pinned Electron distribution into the application resources directory.

## Major runtime components

- Squisq packages: @bendyline/squisq-calc@2.11.3, @bendyline/squisq-cli@2.9.50, @bendyline/squisq-editor-react@2.15.1, @bendyline/squisq-formats@2.9.1, @bendyline/squisq-graph@2.13.2, @bendyline/squisq-grid-react@2.11.62, @bendyline/squisq-react@2.13.1, @bendyline/squisq-video-react@2.5.49, @bendyline/squisq-video@2.4.39, @bendyline/squisq@2.15.1.
- MCP SDK: @modelcontextprotocol/sdk@1.32.1.
- Monaco Editor: monaco-editor@0.50.0.
- Archive and PDF tooling: jszip@3.10.1, pdf-lib@1.17.1, pdfjs-dist@4.10.38, and @pdf-lib/upng@1.0.1.

## Distribution review flags

The following upstream npm archives declare a license identifier but omit a package-local license/copying/notice file:

- @pdf-lib/fontkit@1.1.1 (MIT); affected artifact: @bendyline/docblocks-cli npm package, @bendyline/docblocks-engine npm package, @bendyline/docblocks-react npm package, DocBlocks Capacitor distribution, DocBlocks VS Code extension (VSIX), DocBlocks desktop distribution, DocBlocks site distribution; source: https://github.com/Hopding/fontkit.
- @sqlite.org/sqlite-wasm@3.53.4-build2 (Apache-2.0); affected artifact: @bendyline/docblocks-react npm package; source: https://github.com/sqlite/sqlite-wasm.
- fastdom@1.0.12 (MIT); affected artifact: @bendyline/docblocks-cli npm package, @bendyline/docblocks-react npm package, DocBlocks Capacitor distribution, DocBlocks VS Code extension (VSIX), DocBlocks desktop distribution, DocBlocks site distribution; source: https://github.com/wilsonpage/fastdom.
- lazy-val@1.0.5 (MIT); affected artifact: DocBlocks desktop distribution; source: https://github.com/develar/lazy-val.
- onnxruntime-common@1.30.0 (MIT); affected artifact: DocBlocks desktop distribution; source: https://github.com/Microsoft/onnxruntime.
- onnxruntime-node@1.30.0 (MIT); affected artifact: DocBlocks desktop distribution; source: https://www.npmjs.com/package/onnxruntime-node.
- strictdom@1.0.1 (MIT); affected artifact: @bendyline/docblocks-cli npm package, @bendyline/docblocks-react npm package; source: https://github.com/wilsonpage/strictdom.

## Development-only repository inputs

The root workspace pins Mocha 11.3.0 and Vite 6.4.6 for testing and building. It also pins ffmpeg-static 5.2.0 (GPL-3.0-or-later) as a local development/test fallback. These root development dependencies are not included by the generated DocBlocks distribution manifests. No shipped surface distributes an ffmpeg build: the GPL-2.0-or-later @ffmpeg/core WebAssembly core was removed from every distribution, and browser video export uses WebCodecs with the MIT-licensed mp4-muxer instead.

## Regeneration and drift checking

Run `npm run generate:notices` after dependency or bundle changes. `npm run check:notices` regenerates the expected content in memory and fails on drift; the canonical `npm run all` release gate runs it automatically. Artifact-specific checks additionally verify that the generated notices are present in npm tarballs, the VSIX, the site/PWA, and packaged desktop resources.
