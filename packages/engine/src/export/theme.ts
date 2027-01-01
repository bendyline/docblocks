/**
 * Which theme an export uses. One rule for every path that exports: the
 * app's Export dialog, the CLI's `convert`, `build` and `serve`.
 *
 * A document's own theme (its frontmatter) comes first, then the workspace
 * default (`documents.defaultTheme` in `.docblocks/workspace.json`), then
 * Standard. A theme the person chooses for this export beats all three.
 * Imports nothing, so a toolbar can use it without loading any exporter.
 */

/** Squisq's default theme, which every exporter uses when given none. */
export const STANDARD_THEME_ID = 'standard';

export interface ExportThemeFacts {
  /** The theme the person chose for this export, if they chose one. */
  readonly requested?: string | null;
  /** The theme the document names in its frontmatter, if any. */
  readonly documentThemeId?: string | null;
  /** The workspace's default theme for documents that name none, if any. */
  readonly workspaceThemeId?: string | null;
}

/** The theme an export starts on, as the editor previews the document. */
export function exportDialogThemeId(facts: ExportThemeFacts): string {
  return facts.documentThemeId || facts.workspaceThemeId || STANDARD_THEME_ID;
}

/**
 * The theme id to hand Squisq's exporters, or undefined to let them read the
 * document's own (and fall back to Standard).
 *
 * - A requested theme is passed through, except Standard for a document that
 *   names no theme: that is the exporters' own default. Choosing Standard
 *   over a themed document must say so, or the export keeps its theme.
 * - With nothing requested, a document that names a theme keeps it (the
 *   exporters read it); one that names none takes the workspace default.
 */
export function exporterThemeId(facts: ExportThemeFacts): string | undefined {
  const { requested, documentThemeId, workspaceThemeId } = facts;
  if (requested) {
    return requested === STANDARD_THEME_ID && !documentThemeId ? undefined : requested;
  }
  if (documentThemeId) return undefined;
  return workspaceThemeId || undefined;
}
