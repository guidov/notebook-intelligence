// Copyright (c) Mehmet Bektas <mbektasgh@outlook.com>

import React, { useEffect, useRef } from 'react';
import type { ILatexTypesetter } from '@jupyterlab/rendermime';

// JupyterLab's own typesetter (MathJax), so chat math matches notebook
// markdown. Null when no LaTeX plugin is loaded: math then shows as TeX.
let latexTypesetter: ILatexTypesetter | null = null;

export function setLatexTypesetter(typesetter: ILatexTypesetter | null): void {
  latexTypesetter = typesetter;
}

// Code spans and fences pass through unchanged, so a regex or shell snippet
// containing \( or \[ is never turned into math.
const CODE = /(```[\s\S]*?(?:```|$)|`[^`\n]*`)/;

/**
 * Escape every `$` that does not open inline math by Pandoc's rule: the span
 * neither starts nor ends with whitespace, and its closing `$` is not followed
 * by a digit. remark-math alone reads "between $5 and $10" as the formula
 * "5 and ". `$$` blocks and backslash escapes pass through.
 */
function escapeTextDollars(text: string): string {
  let out = '';
  let i = 0;
  while (i < text.length) {
    const char = text[i];
    if (char === '\\') {
      out += text.slice(i, i + 2);
      i += 2;
    } else if (char !== '$') {
      out += char;
      i += 1;
    } else if (text[i + 1] === '$') {
      const end = text.indexOf('$$', i + 2);
      const stop = end < 0 ? text.length : end + 2;
      out += text.slice(i, stop);
      i = stop;
    } else {
      const close = text.indexOf('$', i + 1);
      const tex = close < 0 ? '' : text.slice(i + 1, close);
      const isMath =
        tex !== '' &&
        !tex.includes('\n') &&
        !/^\s|\s$/.test(tex) &&
        !/\d/.test(text[close + 1] ?? '');
      if (isMath) {
        out += text.slice(i, close + 1);
        i = close + 1;
      } else {
        out += '\\$';
        i += 1;
      }
    }
  }
  return out;
}

// A `$$` block: closed, or still open at the end while it streams in.
const DISPLAY = /(\$\$[\s\S]*?(?:\$\$|$))/;

/**
 * Put a display block's `$$` delimiters on their own lines.
 *
 * remark-math reads `$$` like a code fence: text after an opening `$$` on the
 * same line is dropped as an info string, and a closing `$$` only counts on a
 * line of its own. So `$$\begin{cases} ... \end{cases}$$` loses its first line
 * and never closes, swallowing the rest of the reply. Each new line repeats the
 * block's indentation so a formula inside a list item stays in it. A `$$x$$`
 * inside a sentence is inline math and is left alone.
 */
function fenceDisplayMath(block: string, indent: string | null): string {
  if (indent === null) {
    return block;
  }
  const closed = block.length >= 4 && block.endsWith('$$');
  const tex = (closed ? block.slice(2, -2) : block.slice(2))
    .trim()
    .split('\n')
    .map(line => indent + line.trimStart())
    .join('\n');
  return `$$\n${tex}\n${closed ? `${indent}$$\n` : ''}`;
}

/**
 * Rewrite `\(...\)` and `\[...\]` as `$...$` and `$$...$$`. Models often use
 * these, which remark-math does not parse and markdown shows as escaped
 * brackets. A `\\[6pt]` line break inside TeX is not a delimiter.
 */
function convertBackslashDelimiters(text: string): string {
  return text
    .replace(
      /(?<!\\)\\\[([\s\S]+?)\\\]/g,
      (_, tex) => `\n$$\n${tex.trim()}\n$$\n`
    )
    .replace(/(?<!\\)\\\(([\s\S]+?)\\\)/g, (_, tex) => `$${tex.trim()}$`);
}

/**
 * Prepare chat markdown for remark-math: fence display blocks, convert the
 * backslash delimiters outside them, and escape dollar signs that are not math.
 * Code spans and fences pass through untouched.
 */
export function normalizeMathDelimiters(markdown: string): string {
  let out = '';
  markdown.split(CODE).forEach((part, index) => {
    if (index % 2 === 1) {
      out += part;
      return;
    }
    part.split(DISPLAY).forEach((piece, pieceIndex) => {
      out +=
        pieceIndex % 2 === 1
          ? fenceDisplayMath(piece, /(?:^|\n)([ \t]*)$/.exec(out)?.[1] ?? null)
          : escapeTextDollars(convertBackslashDelimiters(piece));
    });
  });
  return out;
}

// How long a formula must stay unchanged before it is typeset. While a reply
// streams, each chunk replaces the formula, and typesetting every incomplete
// version flashes MathJax's error box; meanwhile the TeX shows as plain text.
const TYPESET_DELAY_MS = 250;

function TypesetMath(props: { tex: string; display: boolean }) {
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    const element = ref.current!;
    element.textContent = props.display
      ? `\\[${props.tex}\\]`
      : `\\(${props.tex}\\)`;
    const typesetter = latexTypesetter;
    if (!typesetter) {
      return;
    }
    const timer = setTimeout(
      () => typesetter.typeset(element),
      TYPESET_DELAY_MS
    );
    return () => clearTimeout(timer);
  }, []);
  return props.display ? (
    <div ref={ref as React.RefObject<HTMLDivElement>} className="nbi-math" />
  ) : (
    <span ref={ref as React.RefObject<HTMLSpanElement>} className="nbi-math" />
  );
}

/**
 * One formula. Keyed on its source, so a formula still streaming in gets a
 * fresh element per change: MathJax typesets asynchronously, and rewriting an
 * element it is still working on would leave the stale render in place.
 */
export function MathNode(props: { tex: string; display: boolean }) {
  return <TypesetMath key={props.tex} {...props} />;
}

const MATH_CLASS = /\bmath-(inline|display)\b/;

/** `inline` or `display` when remark-math produced this code element. */
export function mathKind(className: unknown): 'inline' | 'display' | null {
  const match = MATH_CLASS.exec(typeof className === 'string' ? className : '');
  return match ? (match[1] as 'inline' | 'display') : null;
}
