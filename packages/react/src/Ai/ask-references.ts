/**
 * Articles from the person's knowledge catalogs that an Ask turn may read.
 *
 * Passages found for a question are a fixed cut: for "the history of Yakima"
 * the city's own History section ranked 8th, and only a museum's and a
 * library's passages made it in (2026-12-12). So a turn is also shown the top
 * articles as a list, a title and a line each, and chooses what to read, as
 * it chooses which notes to read: `read_reference` opens one a page at a
 * time, numbered as a source like a note, and `search_references` lists
 * articles on another subject.
 */
import type {
  AiKnowledgeArticle,
  AiKnowledgeArticlePage,
  AiKnowledgeArticleRequest,
  AiTurnTool,
  AiTurnToolCallPayload,
  AiTurnToolResult,
} from '@bendyline/docblocks/host';

import type { AskSources, AskStep } from './ask-tools.js';

/** What a turn can do with the catalogs' articles; absent where the host cannot read them. */
export interface AskReferences {
  /** The articles found for the question before the turn, best first. */
  readonly articles: readonly AiKnowledgeArticle[];
  /** Articles for another subject; null when the catalogs could not be searched. */
  readonly search: (query: string) => Promise<readonly AiKnowledgeArticle[] | null>;
  /** One page of an article; null when it could not be read. */
  readonly read: (request: AiKnowledgeArticleRequest) => Promise<AiKnowledgeArticlePage | null>;
}

/** Most of one article a single read returns; the rest comes in further parts. */
const READ_PAGE_CHARACTERS = 12_000;
/** Below this a page is not worth the call: the room left in the context decides. */
const MIN_PAGE_CHARACTERS = 1_000;
/** Most of a turn's context the article list may take. */
const LIST_CHARACTERS = 5_000;

export const READ_REFERENCE_TOOL: AiTurnTool = {
  name: 'read_reference',
  description:
    'Read an article from the person’s knowledge catalogs: one listed under "Reference articles", or one search_references found. Give its title. A long article comes back in parts: read on with from.',
  parameters: {
    type: 'object',
    properties: {
      article: { type: 'string', description: 'The article’s title, as listed.' },
      from: {
        type: 'integer',
        description: 'Where to read on from, as the previous part said. Defaults to the start.',
      },
    },
    required: ['article'],
  },
  core: true,
};

export const SEARCH_REFERENCES_TOOL: AiTurnTool = {
  name: 'search_references',
  description:
    'List articles in the person’s knowledge catalogs about a subject, to read with read_reference.',
  parameters: {
    type: 'object',
    properties: {
      query: {
        type: 'string',
        description: 'The subject: names and key words, not a request.',
      },
    },
    required: ['query'],
  },
};

const REFERENCE_TOOLS = new Set([READ_REFERENCE_TOOL.name, SEARCH_REFERENCES_TOOL.name]);

/** One article as a list line: its title, its catalog, and the catalog's line about it. */
function articleLine(article: AiKnowledgeArticle): string {
  return `- ${article.title} (${article.catalogName})${
    article.description ? `: ${article.description}` : ''
  }`;
}

const ARTICLE_LIST_INTRO =
  'Reference articles in the person’s knowledge catalogs that may bear on this message, best first. Read the ones that do with read_reference before writing from them.';

/** The context block listing `articles`, cut to `budget`; empty when none fits. */
export function articleListBlock(articles: readonly AiKnowledgeArticle[], budget: number): string {
  const room = Math.min(LIST_CHARACTERS, budget);
  const lines: string[] = [];
  let used = ARTICLE_LIST_INTRO.length;
  for (const article of articles) {
    const line = articleLine(article);
    if (used + line.length + 1 > room) break;
    lines.push(line);
    used += line.length + 1;
  }
  return lines.length > 0 ? [ARTICLE_LIST_INTRO, ...lines].join('\n') : '';
}

/** Case, spacing and punctuation folded, so a title the model retypes still matches. */
const fold = (title: string) =>
  title
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

export interface AskReferenceRunner {
  readonly tools: readonly AiTurnTool[];
  handles(name: string): boolean;
  run(call: AiTurnToolCallPayload): Promise<AiTurnToolResult>;
}

/** The reference tools of one turn, numbering what they read in `sources`. */
export function createReferenceRunner(
  references: AskReferences,
  context: { readonly sources: AskSources; onStep(step: AskStep): void },
): AskReferenceRunner {
  // Every article the turn has been shown, by its title and by its reference.
  const shown = new Map<string, AiKnowledgeArticle>();
  const remember = (articles: readonly AiKnowledgeArticle[]) => {
    for (const article of articles) {
      if (!shown.has(fold(article.title))) shown.set(fold(article.title), article);
      shown.set(article.uri, article);
    }
  };
  remember(references.articles);

  const find = (wanted: string): AiKnowledgeArticle | 'several' | null => {
    const exact = shown.get(wanted) ?? shown.get(fold(wanted));
    if (exact) return exact;
    const needle = fold(wanted);
    if (!needle) return null;
    const close = [...new Set(shown.values())].filter((article) =>
      fold(article.title).includes(needle),
    );
    return close.length === 1 ? close[0]! : close.length > 1 ? 'several' : null;
  };

  const problem = (tool: string, message: string): AiTurnToolResult => {
    context.onStep({ kind: 'failed', tool, message });
    return { text: message, isError: true };
  };

  const read = async (call: AiTurnToolCallPayload): Promise<AiTurnToolResult> => {
    const wanted = typeof call.arguments.article === 'string' ? call.arguments.article.trim() : '';
    if (!wanted) return problem(call.name, 'Give the title of an article to read.');
    const article = find(wanted);
    if (article === 'several')
      return problem(call.name, `Several articles match "${wanted}". Give one title exactly.`);
    if (!article)
      return problem(
        call.name,
        `No article listed for this turn is called "${wanted}". Use a title from "Reference articles", or search_references.`,
      );
    const from = call.arguments.from;
    const offset = typeof from === 'number' && Number.isSafeInteger(from) && from > 0 ? from : 0;
    const page = await references.read({
      uri: article.uri,
      ...(offset > 0 ? { offset } : {}),
      // Room for the heading and the note on what follows.
      maxCharacters: Math.max(
        MIN_PAGE_CHARACTERS,
        Math.min(READ_PAGE_CHARACTERS, call.budgetCharacters - 400),
      ),
    });
    if (!page) return problem(call.name, `"${article.title}" could not be read. Try again.`);
    const number = context.sources.reference(
      { title: page.title, catalogId: page.catalogId, text: page.text, uri: page.uri },
      page.text.length,
    );
    context.onStep({
      kind: 'reference',
      title: page.title,
      catalog: article.catalogName,
      continued: page.offset > 0,
      more: page.nextOffset !== null,
    });
    const where =
      page.offset > 0 || page.nextOffset !== null
        ? ` (characters ${page.offset + 1}–${page.offset + page.text.length} of ${page.totalCharacters})`
        : '';
    const more =
      page.nextOffset === null
        ? ''
        : `\n\n[The article goes on: read_reference with from ${page.nextOffset}.]`;
    return {
      text: `Source [${number}]: ${page.title} (${article.catalogName})${where}\n\n${page.text}${more}`,
    };
  };

  const search = async (call: AiTurnToolCallPayload): Promise<AiTurnToolResult> => {
    const query = typeof call.arguments.query === 'string' ? call.arguments.query.trim() : '';
    if (!query) return problem(call.name, 'Say what to look for.');
    const found = await references.search(query);
    if (!found) return problem(call.name, 'The catalogs could not be searched. Try again.');
    remember(found);
    context.onStep({ kind: 'references', query, hits: found.length });
    return {
      text:
        found.length > 0
          ? `Articles about "${query}", best first:\n${found.map(articleLine).join('\n')}`
          : `No article in the catalogs is about "${query}".`,
    };
  };

  return {
    tools: [READ_REFERENCE_TOOL, SEARCH_REFERENCES_TOOL],
    handles: (name) => REFERENCE_TOOLS.has(name),
    async run(call) {
      try {
        return call.name === READ_REFERENCE_TOOL.name ? await read(call) : await search(call);
      } catch {
        return problem(call.name, 'The catalogs could not answer. Try again.');
      }
    },
  };
}
