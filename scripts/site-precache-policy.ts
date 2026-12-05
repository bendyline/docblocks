// The two harper proofing binaries are the largest precached assets at ~15.1
// and ~14.9 MiB; Monaco's ts.worker is a distant third at ~5.7 MiB. Ratcheted
// down from 32 MiB when the GPL-licensed ffmpeg.wasm core (~30.9 MiB) stopped
// being distributed.
export const SITE_PRECACHE_MAX_BYTES = 18 * 1024 * 1024;
/**
 * Fail before one deploy grows into an unreasonable first-install cache.
 *
 * Raised from 64 MiB when proofing shipped, then by 2 MiB for IronCalc's
 * formula engine, then lowered from 98 MiB when ffmpeg.wasm was removed from
 * every surface — the eligible total measured 91.0 MiB before and 60.1 MiB
 * after. These optional features still have to work on a plane like every
 * other feature.
 *
 * Raised by 10 MiB for media edits (audio cleanup), measured 72.9 MiB: the
 * RNNoise engine (~4.8 MiB, WASM embedded) ships inside the media-edit worker,
 * which must be one IIFE-capable bundle for the VS Code webview, and again as
 * the lazy chunk behind the main-thread fallback used when a worker cannot
 * start. Since 2026-12-02 the site builds with Squisq's `rnnoiseWasmPlugin`:
 * RNNoise ships once, as `rnnoise.wasm` (~3.4 MiB), and the worker shrank
 * from ~5.1 to ~0.5 MiB (total measured 99.29 MiB).
 *
 * Raised by 4 MiB for the full Squisq player, measured 77.9 MiB: a rendered
 * HTML export of a document with a Mermaid diagram (which AI illustrations
 * add) embeds the full player, because the light one leaves Mermaid out. It
 * loads only for such exports, and like every optional feature it must work
 * offline.
 *
 * Raised to 96 MiB at a measured 80.03 MiB. Routine Squisq releases and shell
 * features grow the total a few hundred KiB at a time, and precaching costs
 * only background bandwidth, so the ceiling keeps ~20% headroom and fails
 * only on a major jump such as a new engine binary.
 *
 * Raised to 120 MiB at a measured 103.69 MiB, when squisq-formats 2.8.17
 * embedded PDF fonts for CJK (~13.4 MiB), Hangul (~7.9 MiB), and emoji
 * (~1.1 MiB). They load only when a PDF export needs those glyphs, and they
 * are precached so a Japanese, Chinese, or Korean PDF exports offline too.
 * Since squisq-formats 2.8.30 those fonts ship as .ttf/.otf files instead of
 * base64 JavaScript, a third smaller: measured 92.91 MiB.
 */
export const SITE_PRECACHE_MAX_TOTAL_BYTES = 120 * 1024 * 1024;

export const SITE_PRECACHE_EXTENSIONS = Object.freeze([
  'html',
  'json',
  'js',
  'css',
  'png',
  'webp',
  // The hull-lettering art in _res/siteimages/ — the D marks on the editor's
  // boot splash and app menu, the wordmarks on every product page.
  'svg',
  'ttf',
  // Squisq's Font Awesome faces (`fa-*-400/900.otf`), which DOCX, PDF, EPUB
  // and outlined plain-HTML exports embed for inline icons. Since
  // squisq-formats 2.8.30 they ship as font files fetched on first use, so
  // without this an offline export loses its icons.
  'otf',
  'woff2',
  'webmanifest',
  'txt',
  'xml',
  'wasm',
  // pdf.js ships its worker only as an ES module (`pdf.worker.min.mjs`);
  // without it a PDF cannot be imported offline.
  'mjs',
]);

export const SITE_PRECACHE_GLOB = `**/*.{${SITE_PRECACHE_EXTENSIONS.join(',')}}`;
