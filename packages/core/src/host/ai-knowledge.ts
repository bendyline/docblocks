/**
 * Knowledge catalogs: provider-neutral catalog management and article reading.
 * Catalog ids never authorize filesystem access.
 *
 * The shapes, limits and parsers are Gezel's app kit port, re-exported so
 * `@bendyline/docblocks/host` keeps its surface. Change them in the kit.
 */
export {
  AI_KNOWLEDGE_ARTICLE_LIMITS,
  knowledgeChatEvent,
  knowledgeSources,
  parseAiKnowledgeAction,
  parseAiKnowledgeArticlePage,
  parseAiKnowledgeArticleRequest,
  parseAiKnowledgeArticles,
  parseAiKnowledgeQuery,
  parseAiKnowledgeState,
} from '@bendyline/gezel-app-kit';
export type {
  AiKnowledgeAPI,
  AiKnowledgeAction,
  AiKnowledgeArticle,
  AiKnowledgeArticlePage,
  AiKnowledgeArticleRequest,
  AiKnowledgeCatalog,
  AiKnowledgePassage,
  AiKnowledgeState,
} from '@bendyline/gezel-app-kit';
