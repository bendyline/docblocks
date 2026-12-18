import type { AiChatKnowledge, AiChatKnowledgeSource, AiResult } from './ai.js';
import { AI_WIRE_LIMITS } from './ai-wire-policy.js';
import { HOST_WIRE_LIMITS, isBoundedString } from './wire-policy.js';

/** Provider-neutral catalog management. IDs never authorize filesystem access. */
export interface AiKnowledgeCatalog {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly version: string;
  readonly installedVersion: string | null;
  readonly enabled: boolean;
  readonly updateAvailable: boolean;
  readonly downloadBytes: number | null;
  readonly documents: number | null;
  readonly state: 'available' | 'installed' | 'downloading' | 'error';
  readonly percent: number | null;
  readonly message: string | null;
}

export interface AiKnowledgeState {
  readonly catalogs: readonly AiKnowledgeCatalog[];
  /**
   * The one-time download of the model that finds relevant passages, sized
   * for Settings. A catalog in use finds next to nothing without it, so hosts
   * start it when a catalog is installed or enabled; this is non-null while
   * that download runs and while the model is still missing (an earlier
   * install, or a download that failed). Null otherwise: installed,
   * unavailable, or no enabled catalog would use it. The provider decides.
   */
  readonly improvement: { readonly downloadBytes: number; readonly downloading: boolean } | null;
}

export type AiKnowledgeAction =
  | {
      readonly action: 'install' | 'remove' | 'enable' | 'disable' | 'cancel';
      readonly catalogId: string;
    }
  /** Start the `improvement` download by hand, when it did not start with a catalog. */
  | { readonly action: 'improve' };

export interface AiKnowledgeAPI {
  state(): Promise<AiResult<AiKnowledgeState>>;
  update(action: AiKnowledgeAction): Promise<AiResult<null>>;
  /**
   * Passages from the person's enabled catalogs that bear on `query`, held to
   * the bar a chat request's passages are, in the order to cite them. Null
   * when no catalog is enabled. For a turn with tools, whose request names no
   * knowledge query: the caller numbers the passages and offers them itself.
   * Absent on hosts that cannot.
   */
  find?(query: string): Promise<AiResult<AiChatKnowledge | null>>;
  /**
   * The articles in enabled catalogs that bear on `query`, best first, as a
   * title and a line each, for a model to choose what to read (`read`). Not
   * held to the relevance bar: the page wanted may rank below the passages
   * `find` admits. Null where the provider cannot list articles (and so
   * cannot `read` one either); empty when none bears on the query.
   */
  search?(query: string): Promise<AiResult<readonly AiKnowledgeArticle[] | null>>;
  /** One page of an article from an enabled catalog. */
  read?(request: AiKnowledgeArticleRequest): Promise<AiResult<AiKnowledgeArticlePage>>;
}

/** How many articles a list offers, and how much of one article a page may hold. */
export const AI_KNOWLEDGE_ARTICLE_LIMITS = Object.freeze({
  articles: 20,
  descriptionCharacters: 400,
  pageCharacters: 24_000,
  uriCharacters: 2_048,
});

/** An article in one of the person's catalogs, as a list a model chooses from names it. */
export interface AiKnowledgeArticle {
  /** Its `knowledge://` reference, without a passage fragment. */
  readonly uri: string;
  readonly catalogId: string;
  /** The catalog's display name, or its id when the provider did not name it. */
  readonly catalogName: string;
  readonly title: string;
  readonly description: string | null;
}

/** One article to read from `offset` (characters into its Markdown), at most `maxCharacters`. */
export interface AiKnowledgeArticleRequest {
  readonly uri: string;
  readonly offset?: number;
  readonly maxCharacters: number;
}

/** A page of one article. `nextOffset` is null on its last page. */
export interface AiKnowledgeArticlePage {
  readonly uri: string;
  readonly catalogId: string;
  readonly title: string;
  readonly text: string;
  readonly offset: number;
  readonly nextOffset: number | null;
  readonly totalCharacters: number;
}

const offsetValue = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

/** A catalog article's reference: never a person's own (`knowledge://local/…`), never a passage. */
const articleUri = (value: unknown): value is string =>
  isBoundedString(value, AI_KNOWLEDGE_ARTICLE_LIMITS.uriCharacters, 1) &&
  value.startsWith('knowledge://') &&
  !value.startsWith('knowledge://local/') &&
  !value.includes('#');

export function parseAiKnowledgeArticles(value: unknown): AiKnowledgeArticle[] | null {
  if (!Array.isArray(value) || value.length > AI_KNOWLEDGE_ARTICLE_LIMITS.articles) return null;
  const articles: AiKnowledgeArticle[] = [];
  for (const raw of value) {
    if (
      !record(raw) ||
      !exact(raw, ['uri', 'catalogId', 'catalogName', 'title', 'description']) ||
      !articleUri(raw.uri) ||
      !label(raw.catalogId) ||
      !label(raw.catalogName) ||
      !label(raw.title) ||
      !(
        raw.description === null ||
        isBoundedString(raw.description, AI_KNOWLEDGE_ARTICLE_LIMITS.descriptionCharacters)
      )
    )
      return null;
    articles.push({
      uri: raw.uri,
      catalogId: raw.catalogId,
      catalogName: raw.catalogName,
      title: raw.title,
      description: raw.description,
    });
  }
  return articles;
}

export function parseAiKnowledgeArticleRequest(value: unknown): AiKnowledgeArticleRequest | null {
  if (!record(value)) return null;
  const keys =
    value.offset === undefined ? ['uri', 'maxCharacters'] : ['uri', 'offset', 'maxCharacters'];
  if (
    !exact(value, keys) ||
    !articleUri(value.uri) ||
    !(value.offset === undefined || offsetValue(value.offset)) ||
    !offsetValue(value.maxCharacters) ||
    value.maxCharacters < 1 ||
    value.maxCharacters > AI_KNOWLEDGE_ARTICLE_LIMITS.pageCharacters
  )
    return null;
  return {
    uri: value.uri,
    ...(value.offset === undefined ? {} : { offset: value.offset }),
    maxCharacters: value.maxCharacters,
  };
}

export function parseAiKnowledgeArticlePage(value: unknown): AiKnowledgeArticlePage | null {
  if (
    !record(value) ||
    !exact(value, [
      'uri',
      'catalogId',
      'title',
      'text',
      'offset',
      'nextOffset',
      'totalCharacters',
    ]) ||
    !articleUri(value.uri) ||
    !label(value.catalogId) ||
    !label(value.title) ||
    !isBoundedString(value.text, AI_KNOWLEDGE_ARTICLE_LIMITS.pageCharacters) ||
    !offsetValue(value.offset) ||
    !(value.nextOffset === null || offsetValue(value.nextOffset)) ||
    !offsetValue(value.totalCharacters)
  )
    return null;
  return {
    uri: value.uri,
    catalogId: value.catalogId,
    title: value.title,
    text: value.text,
    offset: value.offset,
    nextOffset: value.nextOffset,
    totalCharacters: value.totalCharacters,
  };
}

/** A catalog search the renderer may ask for: one bounded, non-blank query. */
export function parseAiKnowledgeQuery(value: unknown): string | null {
  return isBoundedString(value, AI_WIRE_LIMITS.knowledgeQueryCharacters, 1) && value.trim()
    ? value
    : null;
}

/** A reference passage a provider gave the model, as a host receives it. */
export interface AiKnowledgePassage {
  readonly title: string;
  readonly catalogId: string;
  readonly text: string;
  readonly uri?: string;
}

/** Group cited passages by catalog, in the order the provider ranked them. */
export function knowledgeSources(
  passages: readonly AiKnowledgePassage[],
  names: ReadonlyMap<string, string> | undefined,
): AiChatKnowledgeSource[] {
  const sources = new Map<string, { name: string; titles: string[] }>();
  for (const passage of passages) {
    let source = sources.get(passage.catalogId);
    if (!source) {
      if (sources.size >= AI_WIRE_LIMITS.knowledgeSources) continue;
      const name = names?.get(passage.catalogId) ?? passage.catalogId;
      source = { name: name.slice(0, 256), titles: [] };
      sources.set(passage.catalogId, source);
    }
    const title = passage.title.trim().slice(0, AI_WIRE_LIMITS.knowledgeTitleCharacters);
    if (
      title &&
      !source.titles.includes(title) &&
      source.titles.length < AI_WIRE_LIMITS.knowledgeTitles
    ) {
      source.titles.push(title);
    }
  }
  return [...sources].map(([catalogId, { name, titles }]) => ({ catalogId, name, titles }));
}

/**
 * The `knowledge` chat event for one retrieval: what was cited, or that
 * nothing was. Null when no catalog is enabled, so no indicator appears.
 */
export function knowledgeChatEvent(
  status: 'used' | 'none' | 'skipped',
  passages: readonly AiKnowledgePassage[],
  names: ReadonlyMap<string, string> | undefined,
  anyEnabled: boolean,
): AiChatKnowledge | null {
  if (status === 'used')
    return {
      outcome: 'used',
      sources: knowledgeSources(passages, names),
      // In citation order: the model was asked to cite `evidence[0]` as [1].
      evidence: passages.map((passage) => ({
        title: passage.title.trim().slice(0, AI_WIRE_LIMITS.knowledgeTitleCharacters),
        catalogId: passage.catalogId,
        text: passage.text,
        ...(passage.uri?.startsWith('knowledge://') &&
        passage.uri.length <= AI_WIRE_LIMITS.workspacePassageUriCharacters
          ? { uri: passage.uri }
          : {}),
      })),
    };
  return anyEnabled ? { outcome: status } : null;
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function exact(value: Record<string, unknown>, keys: readonly string[]): boolean {
  return (
    Object.keys(value).length === keys.length &&
    keys.every((key) => Object.prototype.hasOwnProperty.call(value, key))
  );
}
const label = (value: unknown): value is string =>
  isBoundedString(value, HOST_WIRE_LIMITS.labelCharacters, 1);
const message = (value: unknown): value is string | null =>
  value === null || isBoundedString(value, HOST_WIRE_LIMITS.messageCharacters);
const count = (value: unknown): value is number | null =>
  value === null || (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0);

export function parseAiKnowledgeAction(value: unknown): AiKnowledgeAction | null {
  if (!record(value)) return null;
  if (value.action === 'improve' && exact(value, ['action'])) return { action: value.action };
  if (!exact(value, ['action', 'catalogId']) || !label(value.catalogId)) return null;
  switch (value.action) {
    case 'install':
    case 'remove':
    case 'enable':
    case 'disable':
    case 'cancel':
      return { action: value.action, catalogId: value.catalogId };
    default:
      return null;
  }
}

export function parseAiKnowledgeState(value: unknown): AiKnowledgeState | null {
  if (
    !record(value) ||
    !exact(value, ['catalogs', 'improvement']) ||
    !Array.isArray(value.catalogs) ||
    value.catalogs.length > 512
  )
    return null;
  let improvement: AiKnowledgeState['improvement'] = null;
  if (value.improvement !== null) {
    const raw = value.improvement;
    if (
      !record(raw) ||
      !exact(raw, ['downloadBytes', 'downloading']) ||
      typeof raw.downloadBytes !== 'number' ||
      !count(raw.downloadBytes) ||
      typeof raw.downloading !== 'boolean'
    )
      return null;
    improvement = { downloadBytes: raw.downloadBytes, downloading: raw.downloading };
  }
  const catalogs: AiKnowledgeCatalog[] = [];
  const ids = new Set<string>();
  for (const raw of value.catalogs) {
    if (
      !record(raw) ||
      !exact(raw, [
        'id',
        'name',
        'description',
        'version',
        'installedVersion',
        'enabled',
        'updateAvailable',
        'downloadBytes',
        'documents',
        'state',
        'percent',
        'message',
      ])
    )
      return null;
    if (
      !label(raw.id) ||
      ids.has(raw.id) ||
      !label(raw.name) ||
      !isBoundedString(raw.description, HOST_WIRE_LIMITS.messageCharacters) ||
      !label(raw.version) ||
      !(raw.installedVersion === null || label(raw.installedVersion)) ||
      typeof raw.enabled !== 'boolean' ||
      typeof raw.updateAvailable !== 'boolean' ||
      !count(raw.downloadBytes) ||
      !count(raw.documents) ||
      !message(raw.message)
    )
      return null;
    if (
      raw.state !== 'available' &&
      raw.state !== 'installed' &&
      raw.state !== 'downloading' &&
      raw.state !== 'error'
    )
      return null;
    if (
      raw.percent !== null &&
      !(
        typeof raw.percent === 'number' &&
        Number.isFinite(raw.percent) &&
        raw.percent >= 0 &&
        raw.percent <= 100
      )
    )
      return null;
    ids.add(raw.id);
    catalogs.push({
      id: raw.id,
      name: raw.name,
      description: raw.description,
      version: raw.version,
      installedVersion: raw.installedVersion,
      enabled: raw.enabled,
      updateAvailable: raw.updateAvailable,
      downloadBytes: raw.downloadBytes,
      documents: raw.documents,
      state: raw.state,
      percent: raw.percent,
      message: raw.message,
    });
  }
  return { catalogs, improvement };
}
