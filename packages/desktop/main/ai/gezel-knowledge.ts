import type { GezelApp, ChatMessage } from '@bendyline/gezel-app-sdk';
import {
  AI_KNOWLEDGE_ARTICLE_LIMITS,
  AI_WIRE_LIMITS,
  WORKSPACE_KNOWLEDGE_CATALOG_ID,
  WORKSPACE_KNOWLEDGE_NAME,
  knowledgeChatEvent,
  withWorkspaceCatalogId,
} from '@bendyline/docblocks/host';
import type {
  AiChatKnowledge,
  AiChatMessage,
  AiKnowledgeAction,
  AiKnowledgeArticle,
  AiKnowledgeArticlePage,
  AiKnowledgeArticleRequest,
  AiWorkspacePassage,
} from '@bendyline/docblocks/host';

interface CatalogSnapshot {
  readonly at: number;
  readonly names: ReadonlyMap<string, string>;
  readonly enabled: boolean;
}

/**
 * Catalog names and whether any is enabled, for labelling requests. Gezel
 * serves at most four knowledge requests at once, so a chat reads this at
 * most once per interval rather than once per request.
 */
const CATALOG_SNAPSHOT_MS = 30_000;
const CATALOG_STATE_TIMEOUT_MS = 2_000;
const catalogSnapshots = new WeakMap<GezelApp, CatalogSnapshot>();

function rememberCatalogs(app: GezelApp, catalogs: readonly unknown[]): CatalogSnapshot {
  const names = new Map<string, string>();
  let enabled = false;
  for (const catalog of catalogs) {
    if (typeof catalog !== 'object' || catalog === null) continue;
    const { id, name } = catalog as { id?: unknown; name?: unknown };
    if (typeof id !== 'string' || !id) continue;
    names.set(id, typeof name === 'string' && name ? name : id);
    if ((catalog as { enabled?: unknown }).enabled === true) enabled = true;
  }
  const snapshot = { at: Date.now(), names, enabled };
  catalogSnapshots.set(app, snapshot);
  return snapshot;
}

async function catalogSnapshot(
  app: GezelApp,
  signal: AbortSignal,
  needed: readonly string[],
): Promise<CatalogSnapshot | null> {
  const cached = catalogSnapshots.get(app);
  if (
    cached &&
    Date.now() - cached.at < CATALOG_SNAPSHOT_MS &&
    needed.every((id) => cached.names.has(id))
  ) {
    return cached;
  }
  try {
    const { catalogs } = await app.knowledge.state({
      signal: AbortSignal.any([signal, AbortSignal.timeout(CATALOG_STATE_TIMEOUT_MS)]),
    });
    return rememberCatalogs(app, catalogs);
  } catch {
    signal.throwIfAborted();
    // A label is never worth failing or stalling the request over.
    return cached ?? null;
  }
}

/** Project the SDK's catalog state into the provider-neutral renderer contract. */
export async function gezelKnowledgeState(app: GezelApp, signal: AbortSignal): Promise<unknown> {
  const { catalogs, improvement } = await app.knowledge.state({ signal });
  rememberCatalogs(app, catalogs);
  return {
    catalogs,
    improvement: improvement
      ? { downloadBytes: improvement.downloadBytes, downloading: improvement.downloading }
      : null,
  };
}
/**
 * Start the download of the model that finds a catalog's passages.
 *
 * Gezel returns a passage its relevance model has not judged only when the
 * passage clears a high bar of its own. In practice a catalog in use without
 * the model finds nothing: two requests about Entity Framework drew nothing
 * from the Entity Framework catalog, and the same request cited three of its
 * articles once the model was installed. So the model comes with a catalog
 * instead of being offered afterwards.
 *
 * Gezel answers an installed model with success. A refusal (no network, a
 * Gezel that predates the action) leaves the catalog change standing:
 * Settings keeps saying the model is needed and offers the download again.
 */
async function startRelevanceModel(app: GezelApp, signal: AbortSignal): Promise<void> {
  try {
    await app.knowledge.update({ action: 'prepare-reranker' }, { signal });
  } catch (error: unknown) {
    signal.throwIfAborted();
    console.warn(
      `[ai] could not start the knowledge relevance model download: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
}

export async function updateGezelKnowledge(
  app: GezelApp,
  action: AiKnowledgeAction,
  signal: AbortSignal,
): Promise<void> {
  // Enabling or disabling changes what the next request may cite.
  catalogSnapshots.delete(app);
  if (action.action === 'improve') {
    await app.knowledge.update({ action: 'prepare-reranker' }, { signal });
    return;
  }
  await app.knowledge.update(action, { signal });
  // Downloading a catalog or switching one on puts it to use.
  if (action.action === 'install' || action.action === 'enable') {
    await startRelevanceModel(app, signal);
  }
}

export interface GezelKnowledgeContext {
  readonly messages: ChatMessage[];
  /** Null when no catalog is enabled, or Gezel could not say whether one is. */
  readonly knowledge: AiChatKnowledge | null;
}

export interface GezelKnowledgeOptions {
  readonly contextWindow?: number | null;
  readonly maxTokens?: number;
  /** What to search for; the SDK otherwise searches with the last user message. */
  readonly query?: string;
  /** Number the passages and ask for `[n]` citations of them. */
  readonly citations?: boolean;
  /** Search Gezel's knowledge catalogs (default true); false offers only workspace passages. */
  readonly catalogs?: boolean;
  /**
   * Passages from the person's workspace, which Gezel ranks with the
   * catalogs' passages (its relevance model judges both against one bar).
   * They still ground the request when catalog retrieval fails or is off.
   */
  readonly workspacePassages?: readonly AiWorkspacePassage[];
}

const warned = new Set<string>();
export async function withGezelKnowledge(
  app: GezelApp,
  messages: readonly AiChatMessage[],
  signal: AbortSignal,
  options: GezelKnowledgeOptions = {},
): Promise<GezelKnowledgeContext> {
  const { knowledgeContext } = await import('@bendyline/gezel-app-sdk');
  const catalogs =
    options.catalogs === false ? undefined : (app.knowledge as GezelApp['knowledge'] | undefined);
  const workspace = options.workspacePassages?.length ? options.workspacePassages : undefined;
  const context = await knowledgeContext(catalogs ?? null, messages, {
    signal,
    contextWindow: options.contextWindow,
    maxOutputTokens: options.maxTokens,
    maxPromptCharacters: AI_WIRE_LIMITS.promptCharacters,
    maxMessages: AI_WIRE_LIMITS.messageEntries,
    // Numbered when the caller checks citations: each sentence then says which
    // passage it rests on, and is checked against exactly that passage.
    ...(options.citations ? { citations: 'numbered' as const } : {}),
    ...(options.query?.trim() ? { query: options.query } : {}),
    ...(workspace ? { candidates: workspace } : {}),
    onUnavailable(reason) {
      if (warned.has(reason)) return;
      warned.add(reason);
      console.warn(`[ai] sending AI requests without knowledge passages: ${reason}`);
    },
  });
  const cited = withWorkspaceCatalogId(context.passages);
  const snapshot = catalogs
    ? await catalogSnapshot(
        app,
        signal,
        cited
          .map((passage) => passage.catalogId)
          .filter((id) => id !== WORKSPACE_KNOWLEDGE_CATALOG_ID),
      )
    : null;
  const names = new Map(snapshot?.names ?? []);
  if (workspace) names.set(WORKSPACE_KNOWLEDGE_CATALOG_ID, WORKSPACE_KNOWLEDGE_NAME);
  return {
    messages: context.messages,
    knowledge: knowledgeChatEvent(
      context.status,
      cited,
      names,
      context.status === 'used' || snapshot?.enabled === true || workspace !== undefined,
    ),
  };
}

/**
 * The article calls of a Gezel app SDK that has them. An SDK from before them
 * has neither, and Ask then offers no articles to choose from, only the
 * passages a request is given.
 */
interface GezelArticleClient {
  articles(
    input: { query: string; maxResults: number },
    opts: { signal: AbortSignal },
  ): Promise<{
    articles: Array<{ uri: string; catalogId: string; title: string; description: string | null }>;
  }>;
  article(
    input: { uri: string; offset?: number; maxCharacters: number },
    opts: { signal: AbortSignal },
  ): Promise<{
    uri: string;
    catalogId: string;
    title: string;
    text: string;
    offset: number;
    nextOffset: number | null;
    totalCharacters: number;
  }>;
}

/** The SDK's article calls, or null where it predates them. */
export function gezelArticleClient(app: GezelApp): GezelArticleClient | null {
  const knowledge = app.knowledge as unknown as Partial<GezelArticleClient> | undefined;
  return typeof knowledge?.articles === 'function' && typeof knowledge.article === 'function'
    ? (knowledge as GezelArticleClient)
    : null;
}

/** Articles in enabled catalogs for `query`, best first, each named with its catalog. */
export async function searchGezelArticles(
  app: GezelApp,
  client: GezelArticleClient,
  query: string,
  signal: AbortSignal,
): Promise<AiKnowledgeArticle[]> {
  const { articles } = await client.articles(
    { query, maxResults: AI_KNOWLEDGE_ARTICLE_LIMITS.articles },
    { signal },
  );
  const snapshot = await catalogSnapshot(
    app,
    signal,
    articles.map((article) => article.catalogId),
  );
  return articles.map((article) => ({
    uri: article.uri,
    catalogId: article.catalogId,
    catalogName: snapshot?.names.get(article.catalogId) ?? article.catalogId,
    title: article.title,
    description: article.description,
  }));
}

/** One page of an article from an enabled catalog. */
export async function readGezelArticle(
  client: GezelArticleClient,
  request: AiKnowledgeArticleRequest,
  signal: AbortSignal,
): Promise<AiKnowledgeArticlePage> {
  const page = await client.article(request, { signal });
  return {
    uri: page.uri,
    catalogId: page.catalogId,
    title: page.title,
    text: page.text,
    offset: page.offset,
    nextOffset: page.nextOffset,
    totalCharacters: page.totalCharacters,
  };
}
