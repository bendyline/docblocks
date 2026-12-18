import type { ReactNode } from 'react';
import type {
  AiChatKnowledge,
  AiFactCheck,
  WorkspacePassageReference,
} from '@bendyline/docblocks/host';
import { KnowledgeSources } from '@bendyline/gezel-app-kit/react';

import { KnowledgeIcon, SourcedFactsIcon, UnsourcedFactsIcon } from '../icons.js';

export interface AiKnowledgeIndicatorProps {
  knowledge: AiChatKnowledge | null;
  /**
   * Opens a cited workspace note at its lines. Offer it only where switching
   * documents cannot cost the person work, never inside a draft dialog.
   */
  onOpenNote?: (reference: WorkspacePassageReference) => void;
}

/**
 * A small pill saying whether the person's knowledge catalogs (or workspace
 * notes) informed the AI output; it opens to list what was cited, with each
 * note's place, or explain why nothing was.
 */
export function AiKnowledgeIndicator({ knowledge, onOpenNote }: AiKnowledgeIndicatorProps) {
  return (
    <KnowledgeSources
      knowledge={knowledge}
      icon={<KnowledgeIcon />}
      {...(onOpenNote ? { onOpenNote } : {})}
    />
  );
}

/** `text` with each unsourced detail marked, so the eye lands on what to check. */
function markDetails(text: string, details: readonly string[]): ReactNode[] {
  const terms = details
    // "2020 next to Panama": the source states 2020, but not beside that name.
    .map((detail) => detail.replace(/ next to .+$/u, ''))
    .filter(Boolean)
    .map((detail) => detail.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&'))
    .sort((a, b) => b.length - a.length);
  if (terms.length === 0) return [text];
  // Whole words only, though "19" still marks the 19 in "19th".
  const pattern = new RegExp(
    `(?<![\\p{L}\\p{N}])(${terms.join('|')})(?=(?:st|nd|rd|th)?(?![\\p{L}\\p{N}]))`,
    'giu',
  );
  return text
    .split(pattern)
    .map((part, index) => (index % 2 === 1 ? <mark key={index}>{part}</mark> : part));
}

/**
 * Whether the draft states names, dates, numbers or quotations that none of
 * its sources show. Opens to list those sentences with the details marked.
 */
export function AiFactsIndicator({ check }: { check: AiFactCheck | null }) {
  if (!check || check.checked === 0) return null;
  if (check.unsourced.length === 0) {
    return (
      <details className="db-ai-knowledge db-ai-knowledge--quiet db-ai-facts--sourced">
        <summary>
          <SourcedFactsIcon />
          Details found in sources
        </summary>
        <p>
          Every name, date, figure and quotation the draft states as fact appears in your document,
          your instructions or the reference passages. The check cannot tell whether a source is
          right.
        </p>
      </details>
    );
  }
  const count = check.unsourced.length;
  return (
    <details className="db-ai-knowledge db-ai-facts">
      <summary>
        <UnsourcedFactsIcon />
        {count} {count === 1 ? 'statement' : 'statements'} to check
      </summary>
      <p>
        Neither your document, your instructions nor the reference passages show the marked details.
        The model may have written them from memory.
      </p>
      <ul>
        {check.unsourced.map((sentence, index) => (
          <li key={index}>
            {sentence.problem === 'bad-citation' ? (
              <>
                {sentence.text}{' '}
                <span className="db-ai-facts-note">
                  It cites {sentence.missing.join(', ')}, which is not one of the reference
                  passages.
                </span>
              </>
            ) : (
              markDetails(sentence.text, sentence.missing)
            )}
          </li>
        ))}
      </ul>
    </details>
  );
}
