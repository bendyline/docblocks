# DocBlocks

**Mobile development:** [Capacitor iOS and Android app](packages/mobile/README.md), including native storage, device tests, and release packaging.

**A markdown document editor where one file can become anything — a Word doc, a PDF, a slide deck, an e-book, or a video — and the file stays yours.**

[Open DocBlocks in your browser](https://docblocks.com/) — no account required.

DocBlocks is a local-first document editor and management platform. You write plain markdown; DocBlocks gives you a rich WYSIWYG editing surface (powered by [Squisq](https://github.com/bendyline/squisq)), organizes your documents into workspaces, and turns them into polished output in a dozen shapes. No account, no proprietary format, no lock-in: your documents are `.md` files on disk (or in your browser's local storage), readable by you, your tools, and your AI agents.

## Try it

DocBlocks ships as **four surfaces** from this one repository:

| Surface     | What it is                                                                                                            | How to get it                                                                                              |
| ----------- | --------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| **Web**     | Full editor in the browser — files persist locally (IndexedDB) or in folders you grant via the File System Access API | [docblocks.com](https://docblocks.com/), or `npm run dev` → http://localhost:5220 (or the next free port)  |
| **Desktop** | Electron app for macOS / Windows / Linux with real folders, native menus, tray, and auto-update                       | Installers on [GitHub Releases](https://github.com/bendyline/docblocks/releases), or `npm run dev:desktop` |
| **VS Code** | A default DocBlocks editor for `*.md` files plus a Setup pane — works in desktop VS Code and VS Code for the Web      | Open `packages/vscode` in VS Code and press F5, or `npm run test:web -w docblocks-vscode`                  |
| **CLI**     | `docblocks` — build, serve, convert, video rendering, and an MCP server for AI agents                                 | `npm install -g @bendyline/docblocks-cli`                                                                  |

## What it does

- **Three views of every document** — **Editor** (rich WYSIWYG), **Markdown** (raw source), and **Play**, which presents the same file as a **Video**, **Slideshow**, **Dashboard**, **Document**, or **Page**.
- **Dashboards** — arrange every block of a document on one canvas, pick a layout and cell style, and export it as an image at any of eight named sizes or exact pixel dimensions. Available in Play mode on every surface and from the CLI/MCP as the `png` conversion target.
- **Multi-format export** — PDF, Word (DOCX), PowerPoint (PPTX), HTML, and Markdown from the editor; the CLI follows the linked Squisq registry for Markdown, DOCX, PPTX, PDF, XLSX, CSV, HTML / HTML ZIP, EPUB, DBK, **MP4 video**, GIF, and **PNG dashboard images** (with directional support varying by format).
- **Outside-in editing** — open an HTML, DOCX, PDF, PPTX, XLSX, or CSV file as Markdown while DocBlocks keeps its editable source, media, and version history in a hidden sibling `_files` folder and regenerates the visible file on every save. See [Outside-in editing](docs/outside-in.md).
- **Copy-by-link sharing** — create a bounded URL containing a compressed Markdown-only copy of the current document, optionally opening directly in Slideshow, Video, Page, Document, or Narrate mode.
- **Themes and transforms** — visual themes (documentary, cinematic, bold, …) and content transform styles (magazine, data-driven, narrative, …) applied at export or in Play mode.
- **Workspaces** — browser-local, native-folder, or desktop workspaces; documents are always plain markdown files you can open with anything else.
- **Wiki articles** — `[[foo]]` links to a neighboring article; `[[reference/blah]]` supports subfolders. Follow a missing link in Write to create it, using HTML outside-in editing when the workspace defaults to Web pages. Missing targets remain plain text in presentations. See [Wiki articles](docs/wiki-links.md).
- **Study cards** — flashcards and multiple-choice questions kept with each section of the document, made by hand or with AI in Write › Study cards and studied in Use › Flashcards. See [Study cards](docs/study-cards.md).
- **Version history** — optional per-document revisions kept in a plain `<name>_files/.versions/` sibling folder. On by default for browser workspaces, off for local folders (your files, your call).
- **AI-agent ready** — `docblocks mcp` starts a local [Model Context Protocol](https://modelcontextprotocol.io) server where agents can convert plain text or Markdown directly, optionally inspect or preview documents, retain media in DBK bundles, and materialize finished artifacts only when requested.

## Documentation

| Guide                                                  | Scope                                                                                               |
| ------------------------------------------------------ | --------------------------------------------------------------------------------------------------- |
| [CLI reference](docs/cli.md)                           | Authoritative commands, options, I/O behavior, format directions, and linked Squisq ownership.      |
| [MCP architecture and protocol guide](docs/mcp.md)     | Authoritative tools, sources, schemas, artifacts, fidelity, authority, budgets, and lifecycle.      |
| [Study cards](docs/study-cards.md)                     | Flashcards and quiz questions kept with each section; making them with AI; where they are left out. |
| [Agent/contributor guidance](AGENTS.md)                | Repository architecture, hard rules, test gates, and development conventions.                       |
| [Contributing](CONTRIBUTING.md)                        | Proposal-only contribution policy and submission terms.                                             |
| [Support](SUPPORT.md)                                  | Where and how to request help or report a problem.                                                  |
| [Security policy](SECURITY.md)                         | How to report vulnerabilities and sensitive security concerns.                                      |
| [Dependency governance](docs/dependency-governance.md) | Seven-day package cooldown, Squisq exception, and exact install-script approvals.                   |
| [Code of Conduct](CODE_OF_CONDUCT.md)                  | Expected behavior for project interactions.                                                         |

## Agent workflows

The MCP server is artifact-first. An agent can supply inline Markdown without
filesystem access, or you can grant narrow read/write roots when it needs local
documents and durable output:

```bash
docblocks mcp
docblocks mcp --allow-read ./documents --allow-write ./exports
```

For a workspace-scoped VS Code server that can finish durable files without a CLI
fallback, use `.vscode/mcp.json`:

```json
{
  "servers": {
    "docblocks": {
      "type": "stdio",
      "command": "npx",
      "args": [
        "-y",
        "@bendyline/docblocks-cli",
        "mcp",
        "--allow-read",
        "${workspaceFolder}",
        "--allow-write",
        "${workspaceFolder}"
      ],
      "cwd": "${workspaceFolder}"
    }
  }
}
```

The preferred workflow is:

1. For durable output, call `list_roots` before drafting. If no root is
   write-enabled, restart the MCP server with `--allow-write`; do not switch to a
   shell or CLI converter.
2. Pass plain text or ordinary Markdown directly to `convert_document`; no
   preflight, inspection, preview, or template annotation is required. For
   deliberate PPTX slide boundaries, use one level-one heading per slide. Conversion
   chooses compatible templates automatically.
3. Squisq annotations are optional layout hints that override automatic choices.
   Call `get_authoring_context` only
   when exact starter examples, themes, transforms, or target details are useful.
4. Use a bundle source when assets must travel with the document. Use
   `create_document_bundle` only when the same complete draft will feed two or more
   inspection, preview, or conversion operations.
5. Use `inspect_document` or `preview_document` only when document analysis or
   bounded visual evidence is explicitly useful. For previews, inspect
   `previewBasis`: Markdown/DBK are source renders, imported document artifacts
   are reconstructed previews rather than native-application pixels, and MP4
   or GIF sources return one natively extracted first-frame JPEG.
6. Call `convert_document` once for one or more targets. Conversion returns
   immutable, session-scoped artifact references rather than writing files.
7. Read a bounded artifact through `docblocks://artifacts/{id}`, pass it into
   another document operation, or explicitly persist it with `save_artifact`.

The linked Squisq registry currently covers Markdown, DOCX, PDF, PPTX, XLSX,
CSV, HTML, HTML ZIP, EPUB, DBK, MP4, GIF, and PNG (a Dashboard image); support is
directional for formats that are export-only. See the [MCP architecture and protocol guide](docs/mcp.md)
for source shapes, authority rules, the complete tool surface, and current
local-only limitations.

## Repository map

npm-workspaces monorepo, Node 24.18.0+ or 26+, with npm 12.0.2:

| Package                                          | npm name                      | Purpose                                                                                                           |
| ------------------------------------------------ | ----------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| [`packages/core`](packages/core/README.md)       | `@bendyline/docblocks`        | Shared types and seams: filesystem providers, workspace management, host API contract                             |
| [`packages/engine`](packages/engine/README.md)   | `@bendyline/docblocks-engine` | Headless document work: the AI pipelines and export planning the app, CLI and docbench share                      |
| [`packages/react`](packages/react/README.md)     | `@bendyline/docblocks-react`  | `<DocBlocksShell>` and the UI component library (file explorer, workspace picker, export dialog, …)               |
| [`packages/cli`](packages/cli/README.md)         | `@bendyline/docblocks-cli`    | The `docblocks` binary: build / serve / convert / video / mcp / parse / themes / transforms                       |
| [`packages/vscode`](packages/vscode/README.md)   | `docblocks-vscode`            | VS Code extension: default DocBlocks markdown editor + Setup pane (dual build for desktop VS Code and vscode.dev) |
| [`packages/desktop`](packages/desktop/README.md) | `docblocks-desktop`           | Electron app (main / preload / renderer), packaged with electron-builder                                          |
| [`packages/site`](packages/site/README.md)       | `docblocks-site`              | The web app — a Vite/React site that mounts `<DocBlocksShell>`                                                    |

The rich-text editor itself is **Squisq**, a sister project that ships as `@bendyline/squisq*` packages. DocBlocks consumes it as a dependency (see `npm run link:squisq` for parallel development).

## Development

```bash
npm install --global npm@12.0.2
npm install

# Use a Node version satisfying package.json#engines.
# Canonical local/CI gate — builds, checks, unit/integration tests, and every local E2E suite
npm run all

# Build everything (core → react → cli → vscode → desktop → site)
npm run build

# Package the VS Code extension as a VSIX
npm run package:vscode

# Run a surface
npm run dev            # site, preferring http://localhost:5220 and falling forward when busy
npm run app            # Rebuild stale linked Squisq + shared packages, then launch Electron + Vite on port 5221
npm run app:new        # Same as app, against a throwaway profile and Documents folder (first-run testing)
npm run site:new       # Rebuild like `npm run site`, then open the site in a browser with a throwaway profile
npm run dev:desktop    # Launch Electron + Vite without rebuilding shared packages
# VS Code: open packages/vscode in VS Code and press F5

# Sibling-source MCP assurance (never uses the npm copy)
npm run link:squisq
npm run check:squisq-linked
# Or rebuild, verify, run focused sibling tests, and run the complete MCP suite:
npm run test:mcp:linked
```

Dependency installs enforce a seven-day release cooldown and an exact
install-script allowlist. Our own internally maintained `@bendyline/*` packages
(Squisq, Gezel, and their siblings) are the only cooldown exception; see
[Dependency governance](docs/dependency-governance.md).

### Testing

```bash
npm test                  # Mocha unit tests across all packages
npm run test:e2e:all      # Every site, VS Code Web, source desktop, and packaged desktop E2E suite
npm run test:e2e          # Playwright drives the site (port 5220)
npm run test:e2e:desktop  # Playwright launches the source-built Electron app
npm run test:e2e:desktop:packaged # Smoke the electron-builder artifact that ships
npm run test:e2e:vscode   # Playwright drives VS Code for the Web (port 3100)
npm run test:a11y         # Accessibility checks against the site
```

### Conventions

- **Conventional Commits** — `multi-semantic-release` derives version bumps from them. Not enforced in CI; `npx commitlint --from origin/main` checks a branch locally.
- Releases are per-package via `multi-semantic-release` (`npm run release`, CI-driven); release workflows also package the VS Code extension as a `.vsix` artifact.
- Architecture conventions, hard rules, assurance commands, and gotchas live in [AGENTS.md](AGENTS.md) — read it before making cross-package changes.

## License

[MIT](LICENSE) © Bendyline. Third-party font and dependency notices are in [NOTICE.md](NOTICE.md).
