# CLAUDE.md

Read [`AGENTS.md`](AGENTS.md) first. It is the canonical guidance for every
coding agent in this repository: the packages, the commands, the seams and
the hard rules. This file does not repeat it, so the two cannot disagree.

Then, for the area you are changing:

- [`docs/architecture/layers.md`](docs/architecture/layers.md) — which code is
  the reusable kit (host, engine, shell) and which is the DocBlocks product,
  and the rules between them
- [`docs/architecture/`](docs/architecture/) — the full account behind each
  seam `AGENTS.md` summarizes (document session, storage, AI, layout, folders
  and Ask, mobile, gotchas)
- [`docs/cli.md`](docs/cli.md) and [`docs/mcp.md`](docs/mcp.md) — the CLI and
  MCP contracts

## Claude skills

Invoke with `/<name>`; each writes its report to `reports/`, which is
gitignored.

- `/developmentarchitect` — architecture review of the whole repository or one area
- `/qualitymanager` — test-suite coverage and quality audit
- `/a11yreview` — WCAG 2.1 AA audit across the surfaces
- `/uxreview` — visual and UX critique with multi-surface parity
- `/run-mcp-content-evals` — the MCP content evaluation harness

A skill's inventory of the codebase can go stale; where it disagrees with
`AGENTS.md` or the code, they win.
