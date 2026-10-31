// Copyright (c) Mehmet Bektas <mbektasgh@outlook.com>

import { appendCellIndex } from '../../src/notebook-cells';

const code = (source: string) => ({ cell_type: 'code', source });

describe('appendCellIndex', () => {
  it('goes after the last cell', () => {
    expect(appendCellIndex([code('a'), code('b'), code('c')])).toBe(3);
  });

  it('keeps a trailing blank code cell last', () => {
    expect(appendCellIndex([code('a'), code('')])).toBe(1);
  });

  it('fills a new notebook from the top', () => {
    expect(appendCellIndex([code('')])).toBe(0);
  });

  it('does not treat a blank markdown cell as the blank to keep', () => {
    expect(appendCellIndex([{ cell_type: 'markdown', source: '' }])).toBe(1);
  });

  it('handles a notebook with no cells', () => {
    expect(appendCellIndex([])).toBe(0);
  });
});
