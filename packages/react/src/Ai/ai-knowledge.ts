import { useEffect, useState } from 'react';
import type { AiChatKnowledge, AiFactCheck, DocBlocksHostAiAPI } from '@bendyline/docblocks/host';
import { factCheckRequest } from '@bendyline/docblocks-engine/ai/ai-knowledge';

export { useAiKnowledge } from '@bendyline/gezel-app-kit/react';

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
