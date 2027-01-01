/**
 * What a request is about, for searching knowledge catalogs and notes: the
 * asking left out.
 *
 * "Can you create a document about the history of Yakima?" was searched with
 * its own words, "document" among them, and the city's history ranked 8th in
 * the Pacific Northwest catalog, behind a museum and a library whose titles
 * say "Yakima" and "history"; searched as "the history of Yakima" it ranks 2nd
 * (2026-12-12). A request that asks nothing of the kind is kept as typed:
 * "When do aphids come?" is already its own subject.
 */

const GREETING = /^(?:(?:hi|hey|hello)(?:\s+there)?\b|(?:ok(?:ay)?|alright|so)\s*,)[\s,!.:;-]*/iu;
const POLITE = /^(?:please|kindly)\s+/iu;
const ASKING =
  /^(?:(?:can|could|would|will)\s+(?:you|u)|i(?:'d|’d|\s+would)\s+like(?:\s+you)?\s+to|i\s+(?:want|need)(?:\s+you)?\s+to|let(?:'|’)?s|help\s+me(?:\s+to)?)\s+/iu;
/** Verbs that ask for something to be made or found, never what it is about. */
const VERB =
  /^(?:create|write|make|draft|generate|produce|prepare|put\s+together|compose|start|add|build|give\s+me|summari[sz]e|outline|research|find|show\s+me|tell\s+me|explain|describe)\s+/iu;
/** What is to be made: "a short document", "12 notes", "my notes". */
const OBJECT =
  /^(?:me\s+)?(?:(?:a|an|the|some|one|my|our|\d+)\s+)?(?:(?:new|short|brief|quick|detailed|full|simple|small|single|little)\s+)*(?:documents?|docs?|notes?|articles?|pages?|reports?|summar(?:y|ies)|overviews?|write-?ups?|essays?|pieces?|lists?|outlines?|guides?|posts?|entr(?:y|ies)|sections?|paragraphs?|sentences?|introductions?|intros?|files?)(?:\s+|$)/iu;
/** What joins it to its subject: "about", "that is a summary of". */
const LINK =
  /^(?:(?:that|which)\s+(?:is|are|covers?|explains?|summari[sz]es?|describes?|gives?)\s+(?:(?:a|an|the)\s+)?(?:(?:short|brief|quick)\s+)?(?:(?:summary|overview|description|introduction)\s+)?(?:of|on|about)?|about|on|of|for|with|covering|regarding|explaining|describing|summari[sz]ing)\s+/iu;

const tidy = (text: string) =>
  text
    .replace(/\s+(?:please|thanks?|thank\s+you)[\s.!?]*$/iu, '')
    .replace(/[\s?.!,;:]+$/u, '')
    .trim();

export function searchTopic(request: string): string {
  const original = request.trim();
  const opened = original.replace(GREETING, '').replace(POLITE, '');
  const asked = opened.replace(ASKING, '').replace(POLITE, '');
  const bare = asked.replace(VERB, '');
  if (bare === asked) {
    // Nothing asked for: at most a greeting or a "can you" to drop.
    return asked === original ? original : tidy(asked) || original;
  }
  const topic = tidy(bare.replace(OBJECT, '').replace(LINK, ''));
  return topic.length >= 3 ? topic : original;
}
