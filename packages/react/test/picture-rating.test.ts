import { expect } from 'chai';

import { segmentPassages } from '../src/Ai/illustrate-passages.js';
import {
  WORDS_PER_PICTURE,
  buildPictureRatingRequest,
  parsePictureRating,
  pictureAllowance,
} from '../src/Ai/picture-rating.js';

const passage = segmentPassages(
  '## Pests\n\nPick slugs off at dusk, set beer traps, net the brassicas and rotate crops each year.\n',
  { everyBlock: true },
)[0]!;

describe('picture rating', () => {
  it('asks whether the kind fits, with the passage and what the picture shows', () => {
    const request = buildPictureRatingRequest({
      title: 'Garden handbook',
      passage,
      picture: {
        kind: 'steps',
        title: 'Pest control',
        summary:
          '4 steps in order: 1. Pick slugs, 2. Beer traps, 3. Net brassicas, 4. Rotate crops.',
      },
    });
    const user = request.messages.at(-1)!.content;
    expect(user).to.contain('Document: Garden handbook');
    expect(user).to.contain('Section: Pests');
    expect(user).to.contain('Pick slugs off at dusk');
    expect(user).to.contain('Kind: Steps');
    expect(user).to.contain('Shows: 4 steps in order');
    // The fit question is the one for this kind.
    expect(user).to.match(/fits: Does the passage say these are done one after another/u);
    expect(user).not.to.contain('Separate topics side by side');
    // The request says nothing about who drew the picture, and searches no catalog.
    expect(request.messages[0]!.content).not.to.match(/\byou (drew|made)\b/iu);
    expect(request.searchKnowledge).to.equal(false);
    expect(request.responseFormat?.name).to.equal('picture_rating');
    expect(request.temperature).to.equal(0);
  });

  it('reads a score, its reason and the checks', () => {
    expect(
      parsePictureRating(
        '{"fits":false,"central":true,"faithful":true,"reason":"No order is stated.","score":30}',
      ),
    ).to.deep.equal({
      score: 30,
      reason: 'No order is stated.',
      checks: { fits: false, central: true, faithful: true },
    });
    expect(parsePictureRating('<think>hmm</think>{"reason":"Fine.","score":"72"}')).to.deep.equal({
      score: 72,
      reason: 'Fine.',
    });
    expect(parsePictureRating('{"score":140}')).to.deep.equal({ score: 100, reason: '' });
    expect(parsePictureRating('{"score":-5}')?.score).to.equal(0);
    expect(parsePictureRating('{"reason":"No score."}')).to.equal(null);
    expect(parsePictureRating('{"score":"high"}')).to.equal(null);
    expect(parsePictureRating('Looks good.')).to.equal(null);
  });

  it('has room for a picture per stretch of prose, less the sections that show one', () => {
    const paragraph = (words: number) => Array.from({ length: words }, () => 'word').join(' ');
    const sections = (picture: string) =>
      [1, 2, 3, 4]
        .map(
          (n) =>
            `## Part ${String(n)}\n\n${paragraph(WORDS_PER_PICTURE)}\n\n${n === 2 ? picture : ''}`,
        )
        .join('\n');
    expect(pictureAllowance(sections(''))).to.equal(4);
    expect(pictureAllowance(sections('```mermaid\nflowchart LR\n  A --> B\n```\n'))).to.equal(3);
    // Headings and code are not read as prose; a short document still has room for one.
    expect(
      pictureAllowance(`# Title\n\n${paragraph(40)}\n\n\`\`\`js\n${paragraph(900)}\n\`\`\`\n`),
    ).to.equal(1);
  });
});
