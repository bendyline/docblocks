import { expect } from 'chai';

import { searchTopic } from '../src/Ai/search-topic.js';

describe('searchTopic', () => {
  it('searches for what a request is about, not for the asking', () => {
    const cases: Array<[string, string]> = [
      ['Can you create a document about the history of Yakima?', 'the history of Yakima'],
      ['Can you create a document about Spokane?', 'Spokane'],
      [
        'can you create a document that is a summary of the history of automobiles?',
        'the history of automobiles',
      ],
      [
        'hi there, can you create 12 documents with fun ideas for the 12 days of christmas',
        'fun ideas for the 12 days of christmas',
      ],
      ['Make 12 notes for the 12 days of christmas', 'the 12 days of christmas'],
      ['Write about the hotel.', 'the hotel'],
      ['Add a sentence about when the wiki moved.', 'when the wiki moved'],
      ['Please write a short note on glacier formation, thanks', 'glacier formation'],
      ['Could you tell me about the Yakima River?', 'the Yakima River'],
      ['I’d like you to draft an overview of Seattle parks', 'Seattle parks'],
      ['Can you find my notes on aphids?', 'aphids'],
    ];
    for (const [request, topic] of cases) expect(searchTopic(request), request).to.equal(topic);
  });

  it('keeps a request that asks for nothing to be made as typed', () => {
    for (const request of [
      'When do aphids come?',
      'What eats them?',
      'Keep working on it',
      'History of Yakima',
      'Spokane',
    ]) {
      expect(searchTopic(request), request).to.equal(request);
    }
    // Drops only a greeting or a "can you" when that is all the asking there is.
    expect(searchTopic('Hi, when do aphids come?')).to.equal('when do aphids come');
    expect(searchTopic('Can you help with my garden plan?')).to.equal('help with my garden plan');
  });

  it('never searches for less than the request names', () => {
    expect(searchTopic('Write a note')).to.equal('Write a note');
    expect(searchTopic('Make it')).to.equal('Make it');
  });
});
