// Copyright (c) Mehmet Bektas <mbektasgh@outlook.com>

import { withoutFinishedToolNotices } from '../../src/chat-tool-notices';

const text = (content: string) => ({ content });
const notice = (content: string) => ({
  content,
  contentDetail: { title: 'Parameters', content: '{}' }
});

describe('withoutFinishedToolNotices', () => {
  it('shows the call in progress', () => {
    const contents = [text('Running.'), notice('run_cell')];
    expect(withoutFinishedToolNotices(contents, true)).toEqual(contents);
  });

  it('removes a call once something follows it', () => {
    expect(
      withoutFinishedToolNotices(
        [notice('a'), text('Next.'), notice('b')],
        true
      )
    ).toEqual([text('Next.'), notice('b')]);
  });

  it('removes the last call when the turn ends', () => {
    expect(
      withoutFinishedToolNotices([text('Done.'), notice('save')], false)
    ).toEqual([text('Done.')]);
  });

  it('keeps every reply', () => {
    const contents = [text('One.'), text('Two.')];
    expect(withoutFinishedToolNotices(contents, false)).toEqual(contents);
  });
});
