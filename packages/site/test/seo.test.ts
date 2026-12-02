import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { expect } from 'chai';
import { E2E_SERVERS } from '../../../scripts/e2e-server-ports.js';
import { SITE_PRECACHE_EXTENSIONS } from '../../../scripts/site-precache-policy.js';

const SITE_ROOT = path.join(process.cwd(), 'packages', 'site');
const PUBLIC_ROOT = path.join(SITE_ROOT, 'public');
const MARKETING_ROUTES = [
  'apps',
  'web',
  'desktop',
  'vscode',
  'cli',
  'formats',
  'docs',
  'privacy',
  'terms',
] as const;
const STATIC_CSP_PAGES = [...MARKETING_ROUTES, '404'] as const;
const ONLINE_VIDEO_FRAME_SOURCES = [
  'https://www.youtube-nocookie.com',
  'https://player.vimeo.com',
  'https://www.loom.com',
  'https://fast.wistia.net',
];

async function read(relativePath: string): Promise<string> {
  return readFile(path.join(SITE_ROOT, relativePath), 'utf8');
}

function parseContentSecurityPolicy(html: string): Map<string, string[]> {
  const policy = html.match(
    /<meta\s+http-equiv="Content-Security-Policy"\s+content="([^"]+)"/u,
  )?.[1];
  expect(policy, 'Content-Security-Policy meta content').to.be.a('string');
  return new Map<string, string[]>(
    (policy ?? '')
      .split(';')
      .map((directive) => directive.trim())
      .filter(Boolean)
      .map((directive) => {
        const [name, ...sources] = directive.split(/\s+/u);
        return [name, sources];
      }),
  );
}

function readPngDimensions(image: Buffer): { width: number; height: number } {
  const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  expect(image.subarray(0, pngSignature.length).equals(pngSignature), 'PNG signature').to.equal(
    true,
  );
  return { width: image.readUInt32BE(16), height: image.readUInt32BE(20) };
}

/** The `[...]` body of the custom worker's root navigation allowlist. */
function extractAllowlistSource(serviceWorker: string): string {
  const source = serviceWorker.match(/allowlist:\s*\[([^\]]*)\]/)?.[1];
  expect(source, 'NavigationRoute allowlist literal').to.be.a('string');
  return source ?? '';
}

/** Rebuild the regex literals written in the config as real RegExp objects. */
function parseRegexLiterals(source: string): RegExp[] {
  return [...source.matchAll(/\/((?:[^/\\]|\\.)+)\/([gimsuy]*)/g)].map(
    ([, pattern, flags]) => new RegExp(pattern, flags),
  );
}

/** Quoted string values of a manifest key, e.g. `start_url` or `url`. */
function extractManifestValues(config: string, key: string): string[] {
  return [...config.matchAll(new RegExp(String.raw`\b${key}:\s*'([^']+)'`, 'g'))].map(
    ([, value]) => value,
  );
}

/**
 * Mirror of workbox's NavigationRoute matching: the allowlist regexes are
 * tested against the concatenated pathname and search, not the pathname
 * alone (workbox-routing/NavigationRoute.js).
 */
function matchesAllowlist(allowlist: RegExp[], url: string): boolean {
  const parsed = new URL(url, 'https://docblocks.com');
  const pathnameAndSearch = parsed.pathname + parsed.search;
  return allowlist.some((pattern) => pattern.test(pathnameAndSearch));
}

function expectIndexableDocument(html: string, canonicalUrl: string): void {
  expect(html).to.include('<html lang="en">');
  expect(html).to.match(/<title>[^<]+<\/title>/);
  expect(html).to.match(/<meta\s+name="description"/);
  expect(html).to.include('name="robots" content="index, follow, max-image-preview:large"');
  expect(html).to.include(`<link rel="canonical" href="${canonicalUrl}"`);
  expect(html).to.include(`property="og:url" content="${canonicalUrl}"`);
  expect(html).to.include('property="og:image" content="https://docblocks.com/og.png"');
  expect(html).to.include('name="twitter:card" content="summary_large_image"');
  expect(html).to.match(/<main(?:\s|>)/);
  expect(html).to.match(/<h1(?:\s|>)/);
}

describe('site SEO surface', () => {
  it('allows local Blob media and supported player frames without weakening script policy', async () => {
    const html = await read('index.html');
    const policyDirectives = parseContentSecurityPolicy(html);

    expect(policyDirectives.get('default-src')).to.deep.equal(["'none'"]);
    // Remote images only from the online video thumbnail host (YouTube posters).
    expect(policyDirectives.get('img-src')).to.deep.equal([
      "'self'",
      'blob:',
      'data:',
      'https://i.ytimg.com',
    ]);
    expect(policyDirectives.get('media-src')).to.deep.equal(["'self'", 'blob:', 'data:']);
    expect(policyDirectives.get('connect-src')).to.deep.equal(["'self'", 'blob:', 'data:']);
    // 'wasm-unsafe-eval' is the narrow WebAssembly grant, not an eval() grant:
    // it ungates WASM compilation (the proofing and formula engines) while
    // leaving 'unsafe-eval' and 'unsafe-inline' refused. Widening this list any
    // further is what this assertion exists to catch.
    expect(policyDirectives.get('script-src')).to.deep.equal(["'self'", "'wasm-unsafe-eval'"]);
    expect(policyDirectives.get('manifest-src')).to.deep.equal(["'self'"]);
    expect(policyDirectives.get('object-src')).to.deep.equal(["'none'"]);
    expect(policyDirectives.get('base-uri')).to.deep.equal(["'none'"]);
    expect(policyDirectives.get('form-action')).to.deep.equal(["'none'"]);
    expect(policyDirectives.get('frame-src')).to.deep.equal(ONLINE_VIDEO_FRAME_SOURCES);
    expect(html).to.include('<meta name="referrer" content="no-referrer" />');
  });

  it('ships stable root metadata, structured data, and crawlable bootstrap content', async () => {
    const html = await read('index.html');
    expectIndexableDocument(html, 'https://docblocks.com/');
    expect(html).to.include('<title>DocBlocks — Local-First Markdown Editor</title>');
    expect(html).to.include('<script type="application/ld+json">');
    expect(html).to.include('"@type": "SoftwareApplication"');
    expect(html).to.include('The Markdown editor that turns one file into anything.');
    expect(html).to.include('class="db-seo-bootstrap-sidebar"');
    expect(html).to.include('class="db-seo-bootstrap-toolbar"');
    expect(html).to.include('class="db-seo-bootstrap-document"');
    expect(html).to.include('<script src="/bootstrap-theme.js"></script>');
    expect(html).to.match(/\.db-seo-bootstrap h1\s*\{[^}]*font-size:\s*1rem;/s);
    expect(html).to.match(
      /\.db-seo-bootstrap-document\s*\{[^}]*width:\s*100%;[^}]*padding:\s*16px 24px 72px;/s,
    );
    expect(html).to.include('class="db-seo-bootstrap-toolbar-spacer"');
    expect(html).to.include('<path d="M8 10.5V1.75" />');
    expect(html).to.include('Still loading&hellip;');
    expect(html).to.include('href="https://github.com/bendyline/docblocks/issues/new"');

    const jsonLdText = html.match(
      /<script type="application\/ld\+json">\s*([\s\S]*?)\s*<\/script>/,
    )?.[1];
    expect(jsonLdText).to.be.a('string');
    expect(() => JSON.parse(jsonLdText ?? '')).not.to.throw();
  });

  it('matches the saved appearance before the React shell mounts', async () => {
    const bootstrap = await read('public/bootstrap-theme.js');
    expect(bootstrap).to.include("globalThis.localStorage.getItem('docblocks:themePreference')");
    expect(bootstrap).to.include("preference === 'light' || preference === 'dark'");
    expect(bootstrap).to.include("globalThis.localStorage.getItem('docblocks:accentColor')");
    expect(bootstrap).to.include("'rust', 'green', 'blue', 'purple', 'maroon', 'orange', 'gray'");
    expect(bootstrap).to.include(
      'globalThis.document.documentElement.dataset.dbAccent = accentColor',
    );
    expect(bootstrap).to.include(
      'globalThis.document.documentElement.dataset.dbTheme = resolvedTheme',
    );
  });

  it('ships unique, indexable static product and policy pages', async () => {
    const titles = new Set<string>();
    for (const route of MARKETING_ROUTES) {
      const html = await read(`public/${route}/index.html`);
      expectIndexableDocument(html, `https://docblocks.com/${route}/`);
      expect(html).to.include('href="/"');
      expect(html).to.include('href="/web/"');
      expect(html.indexOf('href="/web/"')).to.be.lessThan(html.indexOf('href="/desktop/"'));
      expect(html, `${route} footer`).to.match(
        // Where DocBlocks is free, since the phone apps and store editions are not.
        /DocBlocks is open-source software by\s*<a href="https:\/\/bendyline\.com">Bendyline<\/a>, free on the web\s*and desktop\./,
      );
      const title = html.match(/<title>([^<]+)<\/title>/)?.[1];
      expect(typeof title, `${route} title type`).to.equal('string');
      expect(title?.length ?? 0, `${route} title length`).to.be.greaterThan(0);
      titles.add(title ?? '');
    }
    expect(titles.size).to.equal(MARKETING_ROUTES.length);
  });

  it('denies active content and networking on static pages except the release API', async () => {
    for (const route of STATIC_CSP_PAGES) {
      const html = await read(route === '404' ? 'public/404.html' : `public/${route}/index.html`);
      const policy = parseContentSecurityPolicy(html);
      const label = `${route} CSP`;

      expect(policy.get('default-src'), label).to.deep.equal(["'none'"]);
      expect(policy.get('style-src'), label).to.deep.equal(["'self'"]);
      expect(policy.get('img-src'), label).to.deep.equal(["'self'"]);
      expect(policy.get('font-src'), label).to.deep.equal(["'self'"]);
      for (const directive of [
        'media-src',
        'worker-src',
        'object-src',
        'base-uri',
        'form-action',
        'frame-src',
      ]) {
        expect(policy.get(directive), `${label} ${directive}`).to.deep.equal(["'none'"]);
      }
      expect(html, `${route} referrer policy`).to.include(
        '<meta name="referrer" content="no-referrer" />',
      );
      expect(html.indexOf('http-equiv="Content-Security-Policy"'), label).to.be.lessThan(
        html.indexOf('rel="stylesheet"'),
      );

      if (route === 'desktop') {
        expect(policy.get('connect-src'), label).to.deep.equal(['https://api.github.com']);
        const script = html.match(/<script>([\s\S]*?)<\/script>/u)?.[1];
        expect(script, 'desktop inline release script').to.be.a('string');
        const hash = createHash('sha256')
          .update(script ?? '')
          .digest('base64');
        expect(policy.get('script-src'), label).to.deep.equal([`'sha256-${hash}'`]);
        expect(script).to.include("const API_URL = 'https://api.github.com/repos/'");
      } else {
        expect(policy.get('connect-src'), label).to.deep.equal(["'none'"]);
        expect(policy.get('script-src'), label).to.deep.equal(["'none'"]);
        expect(html, `${route} scripts`).not.to.match(/<script(?:\s|>)/u);
      }

      expect(html, label).not.to.include("'unsafe-inline'");
      expect(html, label).not.to.include("'unsafe-eval'");
    }
  });

  it('publishes exact crawl files and omits app states from the sitemap', async () => {
    const robots = await read('public/robots.txt');
    const sitemap = await read('public/sitemap.xml');

    expect(robots.replace(/\r\n?/gu, '\n')).to.equal(
      'User-agent: *\nAllow: /\n\nSitemap: https://docblocks.com/sitemap.xml\n',
    );
    expect(sitemap).to.include('<loc>https://docblocks.com/</loc>');
    for (const route of MARKETING_ROUTES) {
      expect(sitemap).to.include(`<loc>https://docblocks.com/${route}/</loc>`);
    }
    const locations = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((match) => match[1]);
    expect(locations.every((url) => !url.includes('#') && !url.includes('?'))).to.equal(true);
    expect(locations.some((url) => url.includes('/app/'))).to.equal(false);
  });

  it('keeps the service-worker fallback scoped to the root editor', async () => {
    const [config, serviceWorker] = await Promise.all([
      read('vite.config.ts'),
      read('src/service-worker.ts'),
    ]);
    expect(config).to.include("appType: 'mpa'");
    expect(config).to.include("strategies: 'injectManifest'");
    expect(config).to.include('SITE_PRECACHE_GLOB');
    for (const extension of ['webmanifest', 'txt', 'xml', 'wasm', 'mjs', 'svg']) {
      expect(SITE_PRECACHE_EXTENSIONS).to.include(extension);
    }
    expect(serviceWorker).to.include("createHandlerBoundToURL('index.html')");
    expect(config).not.to.include('CROSS_ORIGIN_ISOLATION_HEADERS');
    expect(serviceWorker).not.to.include('Cross-Origin-Opener-Policy');
    expect(serviceWorker).not.to.include('Cross-Origin-Embedder-Policy');

    const allowlist = parseRegexLiterals(extractAllowlistSource(serviceWorker));
    expect(allowlist.length, 'NavigationRoute allowlist entries').to.be.greaterThan(0);

    // The root editor is the app shell and must fall back to index.html.
    expect(matchesAllowlist(allowlist, '/'), '/').to.equal(true);

    // Everything else owns its own precached response — the fallback must
    // never replace a static product page, a crawl file, or the custom 404.
    for (const route of MARKETING_ROUTES) {
      expect(matchesAllowlist(allowlist, `/${route}/`), `/${route}/`).to.equal(false);
    }
    for (const file of ['/robots.txt', '/sitemap.xml', '/404.html', '/og.png']) {
      expect(matchesAllowlist(allowlist, file), file).to.equal(false);
    }
  });

  it('ships a one-time migration from the legacy catch-all navigation worker', async () => {
    const [config, serviceWorker, migration] = await Promise.all([
      read('vite.config.ts'),
      read('src/service-worker.ts'),
      read('public/pwa-route-migration.js'),
    ]);

    expect(config).to.include("filename: 'sw.ts'");
    expect(serviceWorker).to.include("serviceWorker.importScripts('pwa-route-migration.js')");
    expect(serviceWorker).to.include("type: 'SKIP_WAITING'");
    expect(serviceWorker).to.include('ServiceWorkerRuntime).skipWaiting()');
    expect(serviceWorker).to.include('if (firstInstallation) await serviceWorker.clients.claim()');
    expect(migration).to.include('root-only-navigation-v1');
    expect(migration).to.include('self.skipWaiting()');
    expect(migration).to.include('self.clients.claim()');
    expect(migration).to.include("markerCacheName = 'docblocks-pwa-migrations'");
  });

  it('publishes separate copyable CLI installation and invocation commands', async () => {
    const html = await read('public/cli/index.html');
    expect(html).to.include('npm install -g @bendyline/docblocks-cli');
    expect(html).to.include('docblocks --help');
    expect(html).not.to.include('@bendyline/docblocks-cli docblocks --help');
  });

  it('publishes customer quick-start, recovery, version, and support guidance', async () => {
    const html = await read('public/docs/index.html');
    expect(html).to.include('id="quick-start"');
    // The guide names the backup action exactly as the app menu and footer do.
    expect(html).to.include('Back up all workspaces');
    expect(html).to.include('id="troubleshooting"');
    expect(html).to.include('A site page opens the editor');
    expect(html).to.include('About DocBlocks');
    expect(html).to.include('https://github.com/bendyline/docblocks/releases');
    expect(html).to.include('https://github.com/bendyline/docblocks/issues');
  });

  it('makes the format table keyboard-scrollable and cues narrow-screen overflow', async () => {
    const [html, css] = await Promise.all([
      read('public/formats/index.html'),
      read('public/marketing/marketing.css'),
    ]);

    expect(html).to.include('id="format-table-scroll-hint"');
    expect(html).to.include('aria-describedby="format-table-scroll-hint"');
    expect(html).to.include('tabindex="0"');
    expect(css).to.include('.table-scroll-hint');
    expect(css).to.include('min-width: 700px');
  });

  it('explains the Web value proposition, sandbox boundaries, and install path', async () => {
    const html = await read('public/web/index.html');

    expect(html).to.include('No account, installer, or server upload');
    expect(html).to.include('Browser storage is not a backup');
    expect(html).to.include('Folder support varies');
    expect(html).to.include('Install DocBlocks&hellip;');
    expect(html).to.include('href="/desktop/"');
  });

  it('puts Apps in the primary navigation and keeps desktop downloads one click away', async () => {
    const primaryNav = (html: string): string =>
      html.match(/<nav class="site-nav"[\s\S]*?<\/nav>/u)?.[0] ?? '';
    const footerNav = (html: string): string =>
      html.match(/<nav class="footer-nav"[\s\S]*?<\/nav>/u)?.[0] ?? '';

    for (const route of STATIC_CSP_PAGES) {
      const html = await read(route === '404' ? 'public/404.html' : `public/${route}/index.html`);
      // Six links: at phone width the nav is two fixed rows of three.
      expect(
        [...primaryNav(html).matchAll(/href="([^"]+)"/gu)].map(([, href]) => href),
        `${route} primary nav`,
      ).to.deep.equal(['/apps/', '/web/', '/vscode/', '/cli/', '/formats/', '/docs/']);
      // The Mac App Store and Microsoft Store listings name docblocks.com as
      // where the desktop apps are free, so the download page stays reachable
      // from every page.
      expect(footerNav(html), `${route} footer nav`).to.include('href="/desktop/"');
    }
  });

  it('titles every page and section plainly, with no label above the heading', async () => {
    for (const route of STATIC_CSP_PAGES) {
      const html = await read(route === '404' ? 'public/404.html' : `public/${route}/index.html`);
      // A heading says what the page or section is. The small uppercase label
      // that used to sit above each one is gone; do not bring it back.
      expect(html, `${route} eyebrow`).not.to.include('class="eyebrow"');
    }
    const css = await read('public/marketing/marketing.css');
    expect(css).not.to.include('.eyebrow');
  });

  it('lists every app with its store, its price, and no claim it cannot keep', async () => {
    const [apps, desktop, docs, root] = await Promise.all([
      read('public/apps/index.html'),
      read('public/desktop/index.html'),
      read('public/docs/index.html'),
      read('index.html'),
    ]);

    expect(apps).to.include('https://apps.apple.com/us/app/docblocks-markdown-editor/id6792768923');
    expect(apps).to.include(
      'https://play.google.com/store/apps/details?id=com.bendyline.docblocks',
    );
    expect(apps).to.include('alt="Download on the App Store"');
    expect(apps).to.include('alt="Get it on Google Play"');
    expect(apps).to.include('$9.99');
    expect(apps).to.include('href="/desktop/"');
    for (const anchor of ['phones', 'computer', 'tools']) {
      expect(apps, `#${anchor}`).to.include(`id="${anchor}"`);
    }
    // Store review holds the site to the same words as the listings: nothing
    // is a beta or a preview, and DocBlocks itself does not sync.
    for (const page of [apps, docs]) {
      expect(page).not.to.match(/\bbeta\b/iu);
      expect(page).not.to.match(/mobile preview|preview build|in development/iu);
    }
    expect(apps).not.to.match(/\bsyncs?\b/iu);
    expect(root).to.include('href="/apps/"');
    // The app's welcome screen links here.
    expect(docs).to.include('id="apps"');

    // A store that has not approved DocBlocks shows a plate of our own; its
    // badge waits in a comment and never links anywhere until it is live.
    const withoutComments = (html: string): string => html.replace(/<!--[\s\S]*?-->/gu, '');
    for (const page of [apps, desktop]) {
      for (const store of ['mac-app-store', 'microsoft-store']) {
        const pending = page.includes(`store:${store} pending`);
        const badge = withoutComments(page).includes(`/marketing/stores/${store}-badge.svg`);
        expect(pending !== badge, `${store} is either pending or live, never both`).to.equal(true);
      }
      expect(withoutComments(page), 'placeholder Store ID').not.to.include('STORE_ID');
    }
  });

  it('ships the store badges and phone screenshots the apps page shows', async () => {
    const apps = await read('public/apps/index.html');
    for (const badge of [
      'app-store-badge.svg',
      'google-play-badge.png',
      'mac-app-store-badge.svg',
      'microsoft-store-badge.svg',
    ]) {
      const file = await stat(path.join(PUBLIC_ROOT, 'marketing', 'stores', badge));
      expect(file.size, badge).to.be.greaterThan(1_000);
    }
    const screenshots = [
      ...apps.matchAll(/src="\/marketing\/(docblocks-phone-[a-z]+\.webp)"/gu),
    ].map(([, name]) => name);
    expect(screenshots.length).to.equal(3);
    for (const name of screenshots) {
      const file = await stat(path.join(PUBLIC_ROOT, 'marketing', name));
      expect(file.size, name).to.be.greaterThan(10_000);
      expect(file.size, name).to.be.lessThan(200_000);
    }
  });

  it('ships dark-mode marketing surfaces with real product imagery', async () => {
    const [css, web, desktop, vscode, docs, editorImage, vscodeImage, editorPng, vscodePng] =
      await Promise.all([
        read('public/marketing/marketing.css'),
        read('public/web/index.html'),
        read('public/desktop/index.html'),
        read('public/vscode/index.html'),
        read('public/docs/index.html'),
        stat(path.join(PUBLIC_ROOT, 'marketing', 'docblocks-editor.png')),
        stat(path.join(PUBLIC_ROOT, 'marketing', 'docblocks-vscode.png')),
        readFile(path.join(PUBLIC_ROOT, 'marketing', 'docblocks-editor.png')),
        readFile(path.join(PUBLIC_ROOT, 'marketing', 'docblocks-vscode.png')),
      ]);

    expect(css).to.include('@media (prefers-color-scheme: dark)');
    expect(css).to.include('color-scheme: light dark');
    expect(web).to.include('/marketing/docblocks-editor.png');
    expect(desktop).to.include('/marketing/docblocks-editor.png');
    expect(vscode).to.include('/marketing/docblocks-vscode.png');
    expect(docs).to.include('/marketing/docblocks-editor.png');
    expect(editorImage.size).to.be.greaterThan(50_000);
    expect(vscodeImage.size).to.be.greaterThan(50_000);
    expect(editorImage.size).to.be.lessThan(500_000);
    expect(vscodeImage.size).to.be.lessThan(500_000);
    expect(readPngDimensions(editorPng)).to.deep.equal({ width: 1280, height: 720 });
    expect(readPngDimensions(vscodePng)).to.deep.equal({ width: 1280, height: 720 });
  });

  it('uses the Bendyline typography on every shared marketing surface', async () => {
    const css = await read('public/marketing/marketing.css');

    expect(css).to.include("--font-main: 'Hanken Grotesk'");
    expect(css).to.include("--font-accent: 'PT Serif'");
    expect(css).to.include("src: url('/fonts/hanken-grotesk-400.woff2')");
    expect(css).to.include("src: url('/fonts/pt-serif-700.woff2')");
    expect(css).to.include('font-family: var(--font-main)');
    expect(css).to.include('font-family: var(--font-accent)');
    expect(css).to.include('font-size: clamp(2.5rem, 5vw, 4.5rem)');
  });

  it('resolves every manifest entry point through the navigation fallback', async () => {
    // Regression guard: workbox matches the allowlist against
    // `url.pathname + url.search`, so a root-only `/^\/$/` silently excludes
    // the "New document" shortcut's `/?action=new` — the jump-list entry then
    // hits the network and shows a browser error page offline. Any URL the
    // manifest advertises as an entry point has to survive the allowlist.
    const [config, serviceWorker] = await Promise.all([
      read('vite.config.ts'),
      read('src/service-worker.ts'),
    ]);
    const allowlist = parseRegexLiterals(extractAllowlistSource(serviceWorker));

    const entryPoints = [
      ...extractManifestValues(config, 'start_url'),
      ...extractManifestValues(config, 'url'),
    ];
    expect(entryPoints, 'manifest entry points').to.include('/?action=new');

    for (const entryPoint of entryPoints) {
      expect(matchesAllowlist(allowlist, entryPoint), entryPoint).to.equal(true);
    }
  });

  it('lets interactive development fall forward while keeping each E2E run on one port', async () => {
    const [viteConfig, playwrightConfig] = await Promise.all([
      read('vite.config.ts'),
      readFile(path.join(process.cwd(), 'playwright.config.ts'), 'utf8'),
    ]);

    expect(viteConfig).to.include(`port: ${E2E_SERVERS.site.defaultPort}`);
    expect(viteConfig).to.include('strictPort: false');
    expect(viteConfig).to.include("name: 'serve-static-directory-indexes'");
    for (const route of MARKETING_ROUTES) {
      expect(viteConfig).to.include(`'/${route}/'`);
    }
    expect(playwrightConfig).to.include(
      'npm run dev -w docblocks-site -- --port ${site.port} --strictPort',
    );
    expect(playwrightConfig).to.include('url: site.url');
  });

  it('ships a noindex custom 404 and a correctly sized social card', async () => {
    const [notFound, web] = await Promise.all([
      read('public/404.html'),
      read('public/web/index.html'),
    ]);
    expect(notFound).to.include('name="robots" content="noindex, follow"');
    expect(notFound).to.include('Page not found — DocBlocks');
    // The 404 is a page like the others: same skip link, same primary nav.
    expect(notFound).to.include('<a class="skip-link" href="#content">Skip to content</a>');
    const primaryNavHrefs = (html: string): string[] =>
      [
        ...(html.match(/<nav class="site-nav"[\s\S]*?<\/nav>/u)?.[0] ?? '').matchAll(
          /href="([^"]+)"/gu,
        ),
      ].map(([, href]) => href);
    expect(primaryNavHrefs(notFound), '404 primary nav').to.deep.equal(primaryNavHrefs(web));

    const socialCardPath = path.join(PUBLIC_ROOT, 'og.png');
    const [socialCard, socialCardBytes] = await Promise.all([
      stat(socialCardPath),
      readFile(socialCardPath),
    ]);
    expect(socialCard.size).to.be.greaterThan(10_000);
    expect(socialCardBytes.readUInt32BE(16)).to.equal(1200);
    expect(socialCardBytes.readUInt32BE(20)).to.equal(630);
  });
});
