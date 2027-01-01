import { expect } from 'chai';
import type {
  AiChatCompletion,
  AiChatRequest,
  DocBlocksHostAiAPI,
} from '@bendyline/docblocks/host';
import {
  changedParagraphs,
  cleanSpokenText,
  cleanUpNotes,
  cleanUpNotesQuickly,
} from '@bendyline/docblocks-engine/ai/notes-cleanup';

describe('Clean up notes: the quick pass', () => {
  it('takes out fillers, stutters and words or phrases said twice', () => {
    expect(cleanSpokenText('So um I think I think we should, uh, go.')).to.equal(
      'So I think we should, go.',
    );
    expect(cleanSpokenText('Erm, th- the plan is the the plan.')).to.equal('The plan is the plan.');
    expect(cleanSpokenText('I- I mean it... hmm, really.')).to.equal('I mean it really.');
  });

  it('keeps the white space around a run, and repeats that mean something', () => {
    expect(cleanSpokenText(' uh hello ')).to.equal(' hello ');
    expect(cleanSpokenText('It was very very good, no no.')).to.equal(
      'It was very very good, no no.',
    );
  });

  it('leaves headings, code, links and media lines alone', async () => {
    const source = [
      '# Um the title',
      '',
      '{[audio src=n_files/audio/a.m4a anchor=document]}',
      '',
      'Um, we we need to [um see](https://example.com/um) the the code.',
      '',
      '- uh first item',
      '- second second item',
      '',
      '```',
      'um uh code code',
      '```',
      '',
    ].join('\n');
    const result = await cleanUpNotesQuickly(source);
    expect(result.refused).to.equal(false);
    expect(result.output).to.equal(
      [
        '# Um the title',
        '',
        '{[audio src=n_files/audio/a.m4a anchor=document]}',
        '',
        'We need to [um see](https://example.com/um) the code.',
        '',
        '- first item',
        '- second item',
        '',
        '```',
        'um uh code code',
        '```',
        '',
      ].join('\n'),
    );
    expect(result.changed).to.equal(3);
  });

  it('never empties a paragraph that was only a filler', async () => {
    const result = await cleanUpNotesQuickly('Um.\n\nReal words here.\n');
    expect(result.output).to.equal('Um.\n\nReal words here.\n');
  });

  it('lists the paragraphs that changed', () => {
    expect(changedParagraphs('A\n\nB um\n\nC', 'A\n\nB\n\nC')).to.deep.equal([
      { before: 'B um', after: 'B' },
    ]);
  });
});

/** A model that answers each request with `reply(text)`. */
function fakeAi(reply: (text: string) => string | Error): Pick<DocBlocksHostAiAPI, 'chat'> & {
  requests: AiChatRequest[];
} {
  const requests: AiChatRequest[] = [];
  return {
    requests,
    chat(request) {
      requests.push(request);
      const transcript = (
        JSON.parse(String(request.messages[1]!.content)) as { transcript: string }
      ).transcript;
      const answer = reply(transcript);
      const done =
        answer instanceof Error
          ? Promise.resolve({
              ok: false as const,
              error: { code: 'provider-error' as const, message: answer.message },
            })
          : Promise.resolve({
              ok: true as const,
              value: { text: answer, finishReason: 'stop' } as AiChatCompletion,
            });
      return { done, cancel: () => undefined } as ReturnType<DocBlocksHostAiAPI['chat']>;
    },
  };
}

describe('Clean up notes: with AI', () => {
  it('tidies plain paragraphs and leaves formatted ones to the quick pass', async () => {
    const ai = fakeAi((text) => text.replace('gonna', 'going to'));
    const source = [
      '# Plan',
      '',
      'We are gonna ship it on Friday morning.',
      '',
      'See **the** plan, we are gonna win.',
      '',
    ].join('\n');
    const result = await cleanUpNotes(source, { ai, signal: new AbortController().signal });
    expect(result.output).to.equal(
      [
        '# Plan',
        '',
        'We are going to ship it on Friday morning.',
        '',
        'See **the** plan, we are gonna win.',
        '',
      ].join('\n'),
    );
    expect(result.rewritten).to.equal(1);
    expect(ai.requests).to.have.length(1);
    expect(ai.requests[0]!.searchKnowledge).to.equal(false);
  });

  it('keeps a paragraph whose rewrite fails or changes its length too much', async () => {
    const source = 'First paragraph has enough words.\n\nSecond paragraph has enough words.\n';
    const ai = fakeAi((text) =>
      text.startsWith('First') ? new Error('model went away') : 'Too short.',
    );
    const result = await cleanUpNotes(source, { ai, signal: new AbortController().signal });
    expect(result.output).to.equal(source);
    expect(result.rewritten).to.equal(0);
    expect(result.kept).to.equal(2);
  });

  it('escapes what AI writes, so it stays prose', async () => {
    const ai = fakeAi(() => '# Not a heading, <b>bold</b> now.');
    const result = await cleanUpNotes('This line here has enough words now.\n', {
      ai,
      signal: new AbortController().signal,
    });
    expect(result.output).to.equal('\\# Not a heading, \\<b\\>bold\\</b\\> now.\n');
  });

  it('stops when asked', async () => {
    const controller = new AbortController();
    const ai = fakeAi((text) => {
      controller.abort();
      return text;
    });
    const error = await cleanUpNotes('A paragraph with plenty of words.\n', {
      ai,
      signal: controller.signal,
    }).catch((caught: unknown) => caught);
    expect(error).to.be.instanceOf(Error);
  });
});
