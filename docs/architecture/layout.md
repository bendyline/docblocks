# Layout: one form-factor system

The rules agents need are in AGENTS.md. Code: `packages/react/src/layout/`.

`packages/react/src/layout/` owns every breakpoint. `form-factor.ts` classifies
the shell's **measured box** (a `ResizeObserver` on `.db-shell`, not
`window.matchMedia` — that is what makes Stage Manager, split-screen, and any
embedded mount correct) into a width class, an input modality, an orientation,
and a layout mode. `useFormFactorAttributes` stamps the result on
`document.documentElement` _and_ the shell root, because Squisq portals its
menus onto `<body>`.

Width and input modality are classified **separately**. Conflating them is why
an iPad in landscape used to inherit hover-reveal affordances it can never
trigger. Hover comes from `(any-hover: hover)`, not `(hover: hover)`, so an iPad
with a Magic Keyboard gets 44px targets _and_ hover reveals.

There is no PostCSS in this repo, so `@custom-media` is unavailable and CSS
cannot read a custom property inside a media condition. TypeScript therefore
owns the numbers and `docblocks.css` keys off the attributes. **There are no
width- or hover-based `@media` rules in that stylesheet** — only
`prefers-color-scheme`, `prefers-reduced-motion`, and `display-mode`, and
`packages/react/test/adaptive-styles.test.ts` fails the build if one returns.
Adaptive values are tokens (`--db-target-min`, `--db-input-font-size`,
`--db-safe-*`, `--db-drawer-*`) switched by a single `[data-db-pointer='coarse']`
block.

Two traps the drawer layout has already hit, both guarded by tests:

- **Both panes stay mounted.** The sidebar becomes an absolutely-positioned
  drawer hidden with `visibility`, never `display: none` and never unmounted.
  Unmounting tore down Tiptap, Monaco, undo history, scroll position, and tree
  expansion on every toggle. `inert` keeps the hidden pane out of the tab order.
- **The open drawer must set `transform: none`.** Any non-`none` transform makes
  the sidebar the containing block for `position: fixed` descendants, and sizes
  and clips them to the drawer. `Dialog` portals `.db-dialog-overlay` to
  `<body>` for the same reason: Squisq's toolbar is a size container, which the
  Chromium in VS Code 1.85–1.97 also made a containing block, so Export and
  Settings opened above the top of the webview.

Never set `padding-bottom` on `.squisq-status-bar` to apply a safe-area or
keyboard inset: it replaces Squisq's own padding rather than adding to it. Put
the inset on `.db-shell-editor-area`, the pane DocBlocks owns.
