import { expect } from 'chai';
import { checkFacts } from '../main/ai/fact-check.js';

const passage =
  'The Panama Hotel in Seattle was built in 1910 by Sabro Ozasa, the first Japanese-American ' +
  'architect in Seattle. It contains the last remaining Japanese bathhouse in the United States.';

describe('fact check of AI output', () => {
  it('reports details no passage or person shows, dates and numbers first', () => {
    const result = checkFacts({
      text:
        'The Panama Hotel was built in 1910 by Sabro Ozasa. ' +
        'It was named for the Panama Steamship Company. ' +
        'A fire damaged it on March 26, 1913. ' +
        'It is a wonderful place to visit.',
      evidence: [passage],
      given: 'Write about the Panama Hotel.',
      citations: false,
    });
    expect(result.checked).to.equal(3);
    expect(result.unsourced.map((sentence) => sentence.strong)).to.deep.equal([true, false]);
    expect(result.unsourced[0].text).to.contain('March 26, 1913');
    expect(result.unsourced[0]).to.include({ problem: 'unsourced' });
    expect(result.unsourced[0].missing).to.include('1913');
    expect(result.unsourced[1].missing).to.include.members(['Steamship', 'Company']);
  });

  it("counts the person's own words as a source", () => {
    const result = checkFacts({
      text: 'Our office opened in 1987 in Tacoma.',
      evidence: [],
      given: 'Instructions: say the office opened in 1987 in Tacoma.',
      citations: false,
    });
    expect(result).to.deep.equal({ checked: 1, unsourced: [] });
  });

  it('ignores citation markers the model was never asked for', () => {
    const result = checkFacts({
      text: 'The hotel was built in 1910 [7].',
      evidence: [passage],
      given: '',
      citations: false,
    });
    expect(result.unsourced).to.deep.equal([]);
  });

  it('accepts a plainly stated gap', () => {
    const result = checkFacts({
      text: 'The year the bathhouse closed could not be verified.',
      evidence: [passage],
      given: '',
      citations: false,
    });
    expect(result.unsourced).to.deep.equal([]);
  });

  // Twelve notes for the twelve days of Christmas flagged their own numbering,
  // titles, a suggested count and a quiz name as statements to check.
  it("leaves a composed note's numbering, labels and suggestions alone", () => {
    const result = checkFacts({
      text: [
        '# Day 1: Hot Drink Bar',
        'Day 1: A hot drink bar.',
        '',
        'Set up the Hot Drink Bar by the tree.',
        'Pick 3 films — one cozy, one classic, one a little silly — and settle in with snacks.',
        '"Guess what film" quiz with snacks as stakes.',
        'Day 9: DIY Craft Box',
        '- **Cocoa Station:** mugs and marshmallows.',
        'Host a Winter Movie Night with 2 blankets per guest.',
        'Each guest brings 2 ornaments.',
        'Guests bring 2 ornaments.',
        'On the 12th day, swap gifts.',
        'Then bake at 350 degrees for 12 minutes.',
        '"We need 3 more ribbons," said the elf.',
      ].join('\n'),
      evidence: [],
      given: 'Make 12 notes for the 12 days of christmas, one activity per day.',
      citations: false,
    });
    expect(result).to.deep.equal({ checked: 0, unsourced: [] });
  });

  it('still flags what a composed note states as fact', () => {
    const result = checkFacts({
      text: [
        '# Day 3: Carol Night',
        'The carol was first published in 1780.',
        'Charles Dickens had 10 children.',
        'Sales of cards rose 40% in a decade.',
        'In the words of Scrooge, "I will honour Christmas in my heart."',
        'The custom dates to the 16th century.',
        'Visit the market, open since 1628.',
        'The market opens on December 14.',
      ].join('\n'),
      evidence: [],
      given: 'Make 12 notes for the 12 days of christmas.',
      citations: false,
    });
    const flagged = Object.fromEntries(
      result.unsourced.map((sentence) => [sentence.text, sentence.missing]),
    );
    expect(flagged).to.deep.equal({
      'The carol was first published in 1780.': ['1780'],
      'Charles Dickens had 10 children.': ['10', 'Charles', 'Dickens'],
      'Sales of cards rose 40% in a decade.': ['40'],
      'In the words of Scrooge, "I will honour Christmas in my heart."': [
        'I will honour Christmas in my heart.',
        'Scrooge',
      ],
      'The custom dates to the 16th century.': ['16'],
      'Visit the market, open since 1628.': ['1628'],
      'The market opens on December 14.': ['14', 'December'],
    });
    expect(result.unsourced.every((sentence) => sentence.strong)).to.equal(true);
  });

  it('checks the counts and times an answer gives about what its sources name', () => {
    const result = checkFacts({
      text:
        'Your dentist appointment with Dr. Patel is on March 3 at 9:30. ' +
        'Priya booked 3 rooms for the offsite.',
      evidence: ['Dentist: Dr. Patel, March 5, 10:30. Offsite: Priya booked four rooms.'],
      given: 'When is my dentist appointment?',
      citations: false,
    });
    expect(result.unsourced.map((sentence) => sentence.missing)).to.deep.equal([
      ['9:30', '3'],
      ['3'],
    ]);
  });

  it('checks each sentence against the passage it cites, and flags made-up numbers', () => {
    const other = "Pike Place Market opened in 1907 on Seattle's waterfront.";
    const result = checkFacts({
      text:
        'The Panama Hotel was built in 1910 [1]. ' +
        'Pike Place Market opened in 1907 [1]. ' +
        'It was designed by Sabro Ozasa [3].',
      evidence: [passage, other],
      given: '',
      citations: true,
    });
    // The second sentence is true but cites the wrong passage: a slip, not an
    // invention, so it is not reported.
    expect(result.checked).to.equal(3);
    expect(result.unsourced).to.deep.equal([
      {
        text: 'It was designed by Sabro Ozasa.',
        problem: 'bad-citation',
        missing: ['[3]'],
        strong: true,
      },
    ]);
  });
});
