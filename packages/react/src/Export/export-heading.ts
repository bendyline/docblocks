/**
 * The document's top heading as the Export dialog shows it, so the author can
 * see which document they are saving.
 */

import { extractPlainText, parseMarkdown } from '@bendyline/squisq/markdown';

/**
 * The words of the first `# ` heading: no `{[title …]}` tag, `{#id}` or
 * emphasis marks. Only that line is parsed, however long the document is.
 */
export function exportHeading(markdownSource: string): string | undefined {
  const line = /^#[ \t]+\S.*$/m.exec(markdownSource)?.[0];
  const heading = line ? parseMarkdown(line).children[0] : undefined;
  return (heading && extractPlainText(heading).trim()) || undefined;
}
