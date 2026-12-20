import { expect } from 'chai';
import type { AiChatKnowledge } from '@bendyline/docblocks/host';

import { AI_WIRE_LIMITS } from '@bendyline/docblocks/host';

import {
  asksForStory,
  factCheckRequest,
  factsNeedReview,
  mergeAiKnowledge,
} from '../src/ai/ai-knowledge.js';

const used = (catalogId: string, ...titles: string[]): AiChatKnowledge => ({
  outcome: 'used',
  sources: [{ catalogId, name: catalogId.toUpperCase(), titles }],
  evidence: titles.map((title) => ({ title, catalogId, text: `${title} passage.` })),
});

describe('mergeAiKnowledge', () => {
  it('lets any citation in a run outrank a later request that found nothing', () => {
    const first = used('pnw', 'Panama Hotel');
    expect(mergeAiKnowledge(first, { outcome: 'none' })).to.deep.equal(first);
    expect(mergeAiKnowledge({ outcome: 'skipped' }, first)).to.deep.equal(first);
  });

  it('prefers a search that found nothing over one that never ran', () => {
    expect(mergeAiKnowledge({ outcome: 'skipped' }, { outcome: 'none' })).to.deep.equal({
      outcome: 'none',
    });
    expect(mergeAiKnowledge({ outcome: 'none' }, { outcome: 'skipped' })).to.deep.equal({
      outcome: 'none',
    });
    expect(mergeAiKnowledge(null, { outcome: 'skipped' })).to.deep.equal({ outcome: 'skipped' });
  });

  it('unions catalogs and articles without duplicates or mutating either side', () => {
    const first = used('pnw', 'Panama Hotel');
    const merged = mergeAiKnowledge(first, {
      outcome: 'used',
      sources: [
        { catalogId: 'pnw', name: 'PNW', titles: ['Panama Hotel', 'Nihonmachi'] },
        { catalogId: 'law', name: 'LAW', titles: ['Statute'] },
      ],
      evidence: [
        { title: 'Panama Hotel', catalogId: 'pnw', text: 'Panama Hotel passage.' },
        { title: 'Nihonmachi', catalogId: 'pnw', text: 'Nihonmachi passage.' },
        { title: 'Statute', catalogId: 'law', text: 'Statute passage.' },
      ],
    });
    expect(merged).to.deep.equal({
      outcome: 'used',
      sources: [
        { catalogId: 'pnw', name: 'PNW', titles: ['Panama Hotel', 'Nihonmachi'] },
        { catalogId: 'law', name: 'LAW', titles: ['Statute'] },
      ],
      evidence: [
        { title: 'Panama Hotel', catalogId: 'pnw', text: 'Panama Hotel passage.' },
        { title: 'Nihonmachi', catalogId: 'pnw', text: 'Nihonmachi passage.' },
        { title: 'Statute', catalogId: 'law', text: 'Statute passage.' },
      ],
    });
    expect(first).to.deep.equal(used('pnw', 'Panama Hotel'));
  });
});

describe('fact check requests', () => {
  it('checks against every passage the run was shown, and nothing past the host bounds', () => {
    expect(factCheckRequest('Draft.', used('pnw', 'A', 'B'), 'Given.', true)).to.deep.equal({
      text: 'Draft.',
      evidence: ['A passage.', 'B passage.'],
      given: 'Given.',
      citations: true,
    });
    // Numbers that may mean different passages are not checked as citations.
    expect(factCheckRequest('Draft.', used('pnw', 'A'), '', false)?.citations).to.equal(false);
    expect(factCheckRequest('Draft.', { outcome: 'none' }, '', true)).to.deep.include({
      evidence: [],
      citations: false,
    });
    const big = 'x'.repeat(AI_WIRE_LIMITS.factCheckEvidenceCharacters - 10);
    const many: AiChatKnowledge = {
      outcome: 'used',
      sources: [{ catalogId: 'a', name: 'A', titles: [] }],
      evidence: [
        { title: 'A', catalogId: 'a', text: big },
        { title: 'B', catalogId: 'a', text: 'one too many' },
      ],
    };
    expect(factCheckRequest('Draft.', many, '', true)?.evidence).to.deep.equal([big]);
    expect(
      factCheckRequest('x'.repeat(AI_WIRE_LIMITS.factCheckTextCharacters + 1), null, '', true),
    ).to.equal(null);
    expect(
      factCheckRequest(
        'Draft.',
        null,
        'g'.repeat(AI_WIRE_LIMITS.factCheckGivenCharacters + 5),
        true,
      )?.given.length,
    ).to.equal(AI_WIRE_LIMITS.factCheckGivenCharacters);
  });

  it("asks before inserting at Gezel's bar for refusing a write", () => {
    const sentence = (strong: boolean) => ({
      text: 'S.',
      problem: 'unsourced' as const,
      missing: ['X'],
      strong,
    });
    expect(factsNeedReview({ checked: 4, unsourced: [] })).to.equal(false);
    expect(factsNeedReview({ checked: 4, unsourced: [sentence(true)] })).to.equal(true);
    // One or two sentences of unsourced names alone are too often a false alarm.
    expect(factsNeedReview({ checked: 4, unsourced: [sentence(false), sentence(false)] })).to.equal(
      false,
    );
    expect(
      factsNeedReview({
        checked: 4,
        unsourced: [sentence(false), sentence(false), sentence(false)],
      }),
    ).to.equal(true);
  });

  it('knows a request for a story, whose details are invented on purpose', () => {
    for (const request of [
      'Write a bedtime story about a reindeer who is afraid of the dark.',
      'Tell me a short story set at the North Pole',
      'Make 12 Christmas stories for the kids',
      'a fairytale about the garden gnomes',
      'Write a poem for the card',
      'A limerick about our cat',
      'Some fan fiction where the elves go on strike',
      'Start it with "Once upon a time"',
    ]) {
      expect(asksForStory(request), request).to.equal(true);
    }
    for (const request of [
      'Make 12 documents for the 12 days of christmas',
      'Tell me the story of how the Panama Hotel was built',
      'Turn these notes into user stories with story points',
      'Write up our success story for the newsletter',
      'Recommend some non-fiction about the history of Seattle',
      'Who wrote the poem "A Visit from St. Nicholas"?',
      'Add a storyboard for the launch video',
    ]) {
      expect(asksForStory(request), request).to.equal(false);
    }
  });
});
