import React from 'react';
import { render } from '@testing-library/react';

import {
  MathNode,
  mathKind,
  normalizeMathDelimiters,
  setLatexTypesetter
} from '../../src/markdown-math';

const typeset = jest.fn();

describe('normalizeMathDelimiters', () => {
  it('rewrites backslash delimiters for remark-math', () => {
    expect(normalizeMathDelimiters('so \\(x_i\\) holds')).toBe(
      'so $x_i$ holds'
    );
    expect(normalizeMathDelimiters('\\[ a^2 \\]')).toBe('\n$$\na^2\n$$\n');
  });

  it('leaves code spans and fences alone', () => {
    const code = '`\\(x\\)` and\n```\nre = r"\\[a\\]"\n```';
    expect(normalizeMathDelimiters(code)).toBe(code);
  });

  it('keeps prices from being read as math', () => {
    expect(normalizeMathDelimiters('between $5 and $10 total')).toBe(
      'between \\$5 and \\$10 total'
    );
    expect(normalizeMathDelimiters('$5-$10')).toBe('\\$5-\\$10');
  });

  it('keeps real inline math, including math that starts with a digit', () => {
    expect(normalizeMathDelimiters('$x^2$ and $2^n$')).toBe('$x^2$ and $2^n$');
    expect(normalizeMathDelimiters('a $$\nE=mc^2\n$$ b')).toBe(
      'a $$\nE=mc^2\n$$ b'
    );
  });

  it('puts display delimiters on their own lines so the block closes', () => {
    const reply =
      'system:\n$$\\begin{cases}\nU = 1 \\\\[6pt]\nV = 2\n\\end{cases}$$\nwith speed';
    expect(normalizeMathDelimiters(reply)).toBe(
      'system:\n$$\n\\begin{cases}\nU = 1 \\\\[6pt]\nV = 2\n\\end{cases}\n$$\n\nwith speed'
    );
  });

  it('keeps a display block inside its list item', () => {
    expect(normalizeMathDelimiters('- bound:\n  $$a \\le 1$$\n- next')).toBe(
      '- bound:\n  $$\n  a \\le 1\n  $$\n\n- next'
    );
  });

  it('fences a display block that is still streaming in', () => {
    expect(normalizeMathDelimiters('$$\\begin{cases}\nU = 1')).toBe(
      '$$\n\\begin{cases}\nU = 1\n'
    );
  });

  it('keeps $$...$$ inside a sentence inline', () => {
    expect(normalizeMathDelimiters('so $$x^2$$ holds')).toBe(
      'so $$x^2$$ holds'
    );
  });

  it('does not treat a TeX line break as a \\[ delimiter', () => {
    expect(
      normalizeMathDelimiters(
        '\\[ \\begin{aligned} a \\\\[2pt] b \\end{aligned} \\]'
      )
    ).toBe('\n$$\n\\begin{aligned} a \\\\[2pt] b \\end{aligned}\n$$\n');
  });

  it('leaves a fence that is still streaming in alone', () => {
    const open = '```python\nprint(r"\\(x\\)")';
    expect(normalizeMathDelimiters(open)).toBe(open);
  });
});

describe('mathKind', () => {
  it('recognises the classes remark-math puts on its code elements', () => {
    expect(mathKind('language-math math-inline')).toBe('inline');
    expect(mathKind('language-math math-display')).toBe('display');
    expect(mathKind('language-python')).toBeNull();
    expect(mathKind(undefined)).toBeNull();
  });
});

describe('MathNode', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    typeset.mockClear();
    setLatexTypesetter({ typeset });
  });

  afterEach(() => {
    setLatexTypesetter(null);
    jest.useRealTimers();
  });

  it('typesets inline math in a span', () => {
    const { container } = render(
      <MathNode tex="E_k = m v^2" display={false} />
    );
    const math = container.querySelector('span.nbi-math')!;
    expect(math.textContent).toBe('\\(E_k = m v^2\\)');
    expect(typeset).not.toHaveBeenCalled();
    jest.runAllTimers();
    expect(typeset).toHaveBeenCalledWith(math);
  });

  it('typesets display math in a block', () => {
    const { container } = render(
      <MathNode tex={'\\int_0^1 x'} display={true} />
    );
    expect(container.querySelector('div.nbi-math')!.textContent).toBe(
      '\\[\\int_0^1 x\\]'
    );
  });

  it('gives a formula that changes while streaming a fresh element', () => {
    const { container, rerender } = render(
      <MathNode tex="a" display={false} />
    );
    const first = container.querySelector('span.nbi-math');
    rerender(<MathNode tex="a+b" display={false} />);
    const second = container.querySelector('span.nbi-math')!;
    expect(second).not.toBe(first);
    expect(second.textContent).toBe('\\(a+b\\)');
    jest.runAllTimers();
    // The incomplete "a" was replaced before its delay ran out, so only the
    // final formula reaches MathJax.
    expect(typeset).toHaveBeenCalledTimes(1);
    expect(typeset).toHaveBeenCalledWith(second);
  });

  it('shows the TeX when JupyterLab has no typesetter', () => {
    setLatexTypesetter(null);
    const { container } = render(<MathNode tex="x^2" display={false} />);
    expect(container.querySelector('span.nbi-math')!.textContent).toBe(
      '\\(x^2\\)'
    );
    expect(typeset).not.toHaveBeenCalled();
  });
});
