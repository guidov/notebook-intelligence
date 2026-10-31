// Copyright (c) Mehmet Bektas <mbektasgh@outlook.com>

import { ResponseStreamDataType } from '../../src/tokens';
import {
  encodeWav,
  EndOfSpeechDetector,
  insertDictation,
  replyTextOf
} from '../../src/voice';

function readBlob(blob: Blob): Promise<ArrayBuffer> {
  return new Promise(resolve => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.readAsArrayBuffer(blob);
  });
}

function tag(view: DataView, offset: number, length: number): string {
  let text = '';
  for (let i = 0; i < length; i++) {
    text += String.fromCharCode(view.getUint8(offset + i));
  }
  return text;
}

describe('encodeWav', () => {
  it('writes a 16-bit mono PCM header at the capture rate', async () => {
    const view = new DataView(
      await readBlob(encodeWav(new Float32Array(10), 16000))
    );
    expect(tag(view, 0, 4)).toBe('RIFF');
    expect(tag(view, 8, 4)).toBe('WAVE');
    expect(view.getUint16(20, true)).toBe(1);
    expect(view.getUint16(22, true)).toBe(1);
    expect(view.getUint32(24, true)).toBe(16000);
    expect(view.getUint16(34, true)).toBe(16);
    expect(view.getUint32(40, true)).toBe(20);
  });

  it('clips samples outside the range instead of wrapping them', async () => {
    const view = new DataView(
      await readBlob(encodeWav(Float32Array.from([2, -2, 0]), 16000))
    );
    expect(view.getInt16(44, true)).toBe(0x7fff);
    expect(view.getInt16(46, true)).toBe(-0x7fff);
    expect(view.getInt16(48, true)).toBe(0);
  });
});

describe('EndOfSpeechDetector', () => {
  const sampleRate = 16000;
  const block = (level: number, ms: number) =>
    new Float32Array((sampleRate * ms) / 1000).fill(level);

  it('waits indefinitely while nothing has been said', () => {
    const detector = new EndOfSpeechDetector();
    for (let i = 0; i < 50; i++) {
      expect(detector.push(block(0, 100), sampleRate)).toBe(false);
    }
  });

  it('ends after speech followed by enough quiet', () => {
    const detector = new EndOfSpeechDetector();
    expect(detector.push(block(0.1, 500), sampleRate)).toBe(false);
    expect(detector.push(block(0, 1000), sampleRate)).toBe(false);
    expect(detector.push(block(0, 200), sampleRate)).toBe(true);
  });

  it('restarts the quiet run when speech resumes', () => {
    const detector = new EndOfSpeechDetector();
    detector.push(block(0.1, 500), sampleRate);
    detector.push(block(0, 1000), sampleRate);
    detector.push(block(0.1, 100), sampleRate);
    expect(detector.push(block(0, 1000), sampleRate)).toBe(false);
  });

  it('ignores a click too short to be speech', () => {
    const detector = new EndOfSpeechDetector();
    detector.push(block(0.1, 100), sampleRate);
    expect(detector.push(block(0, 2000), sampleRate)).toBe(false);
  });
});

describe('insertDictation', () => {
  it('fills an empty prompt without padding', () => {
    expect(insertDictation('', 'hello', 0, 0)).toEqual({
      prompt: 'hello',
      cursor: 5
    });
  });

  it('spaces the text from words on either side', () => {
    expect(insertDictation('ab cd', 'x', 2, 2).prompt).toBe('ab x cd');
    expect(insertDictation('abcd', 'x', 2, 2).prompt).toBe('ab x cd');
  });

  it('replaces the selection and leaves the cursor after the text', () => {
    const result = insertDictation('one two three', 'TWO', 4, 7);
    expect(result.prompt).toBe('one TWO three');
    expect(result.cursor).toBe(7);
  });
});

describe('replyTextOf', () => {
  it('joins streamed markdown and skips everything else', () => {
    expect(
      replyTextOf([
        { type: ResponseStreamDataType.MarkdownPart, content: 'Hel' },
        { type: ResponseStreamDataType.ToolCall, content: { name: 'x' } },
        { type: ResponseStreamDataType.MarkdownPart, content: 'lo' },
        { type: ResponseStreamDataType.Markdown, content: '.' }
      ])
    ).toBe('Hello.');
  });
});
