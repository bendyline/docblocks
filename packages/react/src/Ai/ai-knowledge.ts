import { useEffect, useState } from 'react';
import { AI_WIRE_LIMITS } from '@bendyline/docblocks/host';
import { mergeAiKnowledge } from '@bendyline/gezel-app-kit';
import type {
  AiChatKnowledge,
  AiFactCheck,
  AiFactCheckRequest,
  DocBlocksHostAiAPI,
} from '@bendyline/docblocks/host';

export { mergeAiKnowledge };

export { useAiKnowledge } from '@bendyline/gezel-app-kit/react';

/**
 * A fact check of `text` against what its run was shown, or null when the
 * text is too long to check. Passages past the host's bounds are dropped,
 * which can only add flags, never hide one.
 */
export function factCheckRequest(
  text: string,
  knowledge: AiChatKnowledge | null,
  given: string,
  citable: boolean,
): AiFactCheckRequest | null {
  if (text.length > AI_WIRE_LIMITS.factCheckTextCharacters) return null;
  const evidence: string[] = [];
  let total = 0;
  for (const passage of knowledge?.outcome === 'used' ? knowledge.evidence : []) {
    total += passage.text.length;
    if (
      evidence.length >= AI_WIRE_LIMITS.factCheckEvidence ||
      total > AI_WIRE_LIMITS.factCheckEvidenceCharacters
    ) {
      break;
    }
    evidence.push(passage.text);
  }
  return {
    text,
    evidence,
    given: given.slice(0, AI_WIRE_LIMITS.factCheckGivenCharacters),
    // Passages were numbered for citing only when there were passages.
    citations: citable && evidence.length > 0,
  };
}

/**
 * A story, tale, fable, poem or other fiction. Its characters and numbers are
 * invented on purpose, so the fact check is not run on what it asked for. "The
 * story of the hotel" is history and "a user story" is a work item, so the
 * definite article and those compounds do not count, and neither does
 * non-fiction.
 */
const STORY_REQUEST =
  /(?<!\b(?:the|this|that|user|success|news|cover|origin|non)[\s-]+)\b(?:fairy ?tales?|fan ?fiction|fanfic|stor(?:y|ies)|tales?|fables?|poems?|poetry|limericks?|haikus?|sonnets?|fiction|screenplays?)\b(?!\s+points?\b)|\bonce upon a time\b/iu;

/** Whether the person's own words ask for a story or other fiction: their request, never the document. */
export function asksForStory(request: string): boolean {
  return STORY_REQUEST.test(request);
}

/**
 * Gezel's bar for refusing a document write, used here to ask first: any
 * unsourced year, number, month or quotation, or three sentences of unsourced
 * names. One stray name alone is too often a false alarm.
 */
export function factsNeedReview(check: AiFactCheck): boolean {
  return check.unsourced.some((sentence) => sentence.strong) || check.unsourced.length >= 3;
}

/**
 * Check `text` once it settles, and again after each pause in editing. The
 * last result stays on screen while the next is worked out.
 */
export function useFactCheck(
  ai: Pick<DocBlocksHostAiAPI, 'checkFacts'>,
  text: string | null,
  knowledge: AiChatKnowledge | null,
  given: string,
  citable: boolean,
): AiFactCheck | null {
  const [result, setResult] = useState<AiFactCheck | null>(null);
  useEffect(() => {
    const request =
      text?.trim() && ai.checkFacts ? factCheckRequest(text, knowledge, given, citable) : null;
    if (!request) {
      setResult(null);
      return;
    }
    let live = true;
    const timer = setTimeout(() => {
      ai.checkFacts?.(request).then(
        (checked) => {
          if (live) setResult(checked.ok ? checked.value : null);
        },
        () => {
          if (live) setResult(null);
        },
      );
    }, 400);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [ai, text, knowledge, given, citable]);
  return result;
}
