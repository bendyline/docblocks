import { expect } from 'chai';
import {
  knowledgeChatEvent,
  parseAiKnowledgeAction,
  parseAiKnowledgeArticlePage,
  parseAiKnowledgeArticleRequest,
  parseAiKnowledgeArticles,
  parseAiKnowledgeState,
} from '../src/host/ai-knowledge.js';
import { parseAiChatEvent } from '../src/host/ai-wire-policy.js';

describe('AI knowledge wire policy', () => {
  const state = { catalogs: [], improvement: { downloadBytes: 24_000_000, downloading: false } };
  it('accepts the exact provider-neutral state', () => {
    expect(parseAiKnowledgeState(state)).to.deep.equal(state);
    expect(parseAiKnowledgeState({ ...state, improvement: null })).to.deep.equal({
      ...state,
      improvement: null,
    });
  });
  it('rejects unknown fields and malformed or unbounded state', () => {
    for (const value of [
      { ...state, path: 'C:/secret' },
      { ...state, improvement: { ...state.improvement, path: 'secret' } },
      { ...state, improvement: { ...state.improvement, downloadBytes: null } },
      { ...state, improvement: { ...state.improvement, downloadBytes: -1 } },
      { catalogs: [] },
      { ...state, catalogs: Array(513).fill(null) },
    ])
      expect(parseAiKnowledgeState(value)).to.equal(null);
  });
  it('accepts catalog actions but rejects extra authority', () => {
    expect(parseAiKnowledgeAction({ action: 'install', catalogId: 'science' })).to.deep.equal({
      action: 'install',
      catalogId: 'science',
    });
    expect(parseAiKnowledgeAction({ action: 'improve' })).to.deep.equal({ action: 'improve' });
    for (const value of [
      { action: 'install', catalogId: 'science', path: 'C:/secret' },
      { action: 'improve', model: 'untrusted' },
      { action: 'prepare-reranker' },
      { action: 'remove', catalogId: '\0' },
    ])
      expect(parseAiKnowledgeAction(value)).to.equal(null);
  });
});

describe('the knowledge chat event', () => {
  it("carries each passage's citation so a workspace note can be opened", () => {
    const event = knowledgeChatEvent(
      'used',
      [
        {
          title: 'Aphid',
          catalogId: 'pnw',
          text: 'Sap-sucking.',
          uri: 'knowledge://pnw/wiki/aphid',
        },
        {
          title: 'Rose bed',
          catalogId: 'workspace',
          text: 'Aphids on new growth.',
          uri: 'knowledge://local/ws-1/garden/roses.md#line=3-9',
        },
        { title: 'Untraced', catalogId: 'pnw', text: 'No citation.', uri: 'https://x.test/a' },
      ],
      new Map([['workspace', 'This workspace']]),
      true,
    );
    expect(event).to.deep.include({ outcome: 'used' });
    const evidence = event?.outcome === 'used' ? event.evidence : [];
    expect(evidence.map((entry) => entry.uri)).to.deep.equal([
      'knowledge://pnw/wiki/aphid',
      'knowledge://local/ws-1/garden/roses.md#line=3-9',
      undefined,
    ]);
    expect(parseAiChatEvent({ kind: 'knowledge', knowledge: event })).to.deep.equal({
      kind: 'knowledge',
      knowledge: event,
    });
  });
  describe('catalog articles', () => {
    const uri = 'knowledge://wiki/pnw/78146';
    const article = {
      uri,
      catalogId: 'pnw',
      catalogName: 'Pacific Northwest',
      title: 'Yakima, Washington',
      description: 'City in Washington',
    };
    it('accepts a list of catalog articles, and nothing else', () => {
      expect(parseAiKnowledgeArticles([article])).to.deep.equal([article]);
      for (const bad of [
        [{ ...article, uri: 'knowledge://local/ws/notes.md' }],
        [{ ...article, uri: `${uri}#chunk=history` }],
        [{ ...article, uri: 'file:///etc/passwd' }],
        [{ ...article, extra: true }],
        Array.from({ length: 21 }, () => article),
      ]) {
        expect(parseAiKnowledgeArticles(bad)).to.equal(null);
      }
    });
    it('reads only a catalog article, within the page bound', () => {
      expect(parseAiKnowledgeArticleRequest({ uri, maxCharacters: 8000 })).to.deep.equal({
        uri,
        maxCharacters: 8000,
      });
      expect(
        parseAiKnowledgeArticleRequest({ uri, offset: 120, maxCharacters: 8000 }),
      ).to.deep.equal({ uri, offset: 120, maxCharacters: 8000 });
      for (const bad of [
        { uri: 'knowledge://local/ws/notes.md', maxCharacters: 10 },
        { uri, maxCharacters: 0 },
        { uri, maxCharacters: 24_001 },
        { uri, offset: -1, maxCharacters: 10 },
        { uri, maxCharacters: 10, path: '/etc' },
      ]) {
        expect(parseAiKnowledgeArticleRequest(bad)).to.equal(null);
      }
      const page = {
        uri,
        catalogId: 'pnw',
        title: 'Yakima, Washington',
        text: 'History.',
        offset: 0,
        nextOffset: null,
        totalCharacters: 8,
      };
      expect(parseAiKnowledgeArticlePage(page)).to.deep.equal(page);
      expect(parseAiKnowledgeArticlePage({ ...page, nextOffset: -2 })).to.equal(null);
    });
  });
});
