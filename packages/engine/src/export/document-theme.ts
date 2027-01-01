/**
 * The theme a document names for itself, read the way Squisq's exporters
 * read it. Kept apart from `theme.ts` because it loads Squisq's Markdown
 * parser, which a toolbar should not pay for.
 */

import {
  parseFrontmatter,
  readFrontmatterThemeId,
  splitFrontmatterBlock,
  type MarkdownDocument,
} from '@bendyline/squisq/markdown';

/** The theme `source`'s frontmatter names, or undefined when it names none. */
export function documentThemeId(source: string | MarkdownDocument): string | undefined {
  if (typeof source !== 'string') return readFrontmatterThemeId(source.frontmatter) || undefined;
  const block = splitFrontmatterBlock(source).frontmatter;
  const firstBreak = block ? block.indexOf('\n') : -1;
  if (!block || firstBreak < 0) return undefined;
  const yaml = block.slice(firstBreak + 1).replace(/\r?\n---(?:\r?\n)?$/, '');
  return readFrontmatterThemeId(parseFrontmatter(yaml) ?? undefined) || undefined;
}
