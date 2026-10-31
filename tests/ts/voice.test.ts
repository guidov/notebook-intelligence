// Copyright (c) Mehmet Bektas <mbektasgh@outlook.com>

import { ResponseStreamDataType } from '../../src/tokens';
import {
  encodeWav,
  EndOfSpeechDetector,
  insertDictation,
  speakableSegments,
  SpeechOutcome,
  SpeechQueue,
  setSpeechGate,
  waitForSpeech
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

  it('stops counting a steady fan as talking', () => {
    const detector = new EndOfSpeechDetector();
    let ended = false;
    for (let i = 0; i < 100 && !ended; i++) {
      ended = detector.push(block(0.03, 100), sampleRate);
    }
    expect(ended).toBe(true);
  });

  it('still hears someone over a steady fan', () => {
    const detector = new EndOfSpeechDetector();
    for (let i = 0; i < 100; i++) {
      detector.push(block(0.03, 100), sampleRate);
    }
    detector.push(block(0.2, 50), sampleRate);
    expect(detector.heardSpeech).toBe(true);
  });

  it('ignores a click too short to be speech', () => {
    const detector = new EndOfSpeechDetector();
    detector.push(block(0.1, 100), sampleRate);
    expect(detector.push(block(0, 2000), sampleRate)).toBe(false);
  });
});

describe('EndOfSpeechDetector.heardSpeech', () => {
  const sampleRate = 16000;
  const block = (level: number, ms: number) =>
    new Float32Array((sampleRate * ms) / 1000).fill(level);

  it('is false in silence', () => {
    const detector = new EndOfSpeechDetector();
    detector.push(block(0, 500), sampleRate);
    expect(detector.heardSpeech).toBe(false);
  });

  it('is true as soon as someone starts talking', () => {
    const detector = new EndOfSpeechDetector();
    detector.push(block(0.1, 50), sampleRate);
    expect(detector.heardSpeech).toBe(true);
  });

  it('forgets a click once it is quiet again', () => {
    const detector = new EndOfSpeechDetector();
    detector.push(block(0.1, 50), sampleRate);
    detector.push(block(0, 50), sampleRate);
    expect(detector.heardSpeech).toBe(false);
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

describe('speakableSegments', () => {
  const text = (content: string) => ({
    type: ResponseStreamDataType.MarkdownPart,
    content
  });
  const notice = {
    type: ResponseStreamDataType.Markdown,
    content: "&#x2713; Calling tool 'run_cell'...",
    contentDetail: { title: 'Parameters', content: '{"cell_index": 3}' }
  };

  it('keeps text being written as current', () => {
    expect(speakableSegments([text('Hel'), text('lo')])).toEqual({
      finished: [],
      current: 'Hello'
    });
  });

  it('never includes a tool call or its parameters', () => {
    const { finished, current } = speakableSegments([
      text('Running step one.'),
      notice,
      text('Done.')
    ]);
    expect(finished).toEqual(['Running step one.']);
    expect(current).toBe('Done.');
  });

  it('treats a tool call card as a boundary too', () => {
    const { finished } = speakableSegments([
      text('Running.'),
      { type: ResponseStreamDataType.ToolCall, content: { name: 'x' } }
    ]);
    expect(finished).toEqual(['Running.']);
  });

  it('has nothing to say across consecutive tool calls', () => {
    expect(speakableSegments([notice, notice]).finished).toEqual([]);
  });
});

describe('SpeechQueue', () => {
  function setup(outcome: SpeechOutcome = 'finished') {
    const spoken: string[] = [];
    const releases: Array<() => void> = [];
    const onError = jest.fn();
    const queue = new SpeechQueue(
      text => {
        spoken.push(text);
        return new Promise(resolve => releases.push(() => resolve(outcome)));
      },
      jest.fn(),
      onError
    );
    const finishCurrent = async () => {
      releases.shift()?.();
      await new Promise(resolve => setTimeout(resolve));
    };
    return { queue, spoken, finishCurrent, onError };
  }

  it('does not cut off what is playing', () => {
    const { queue, spoken } = setup();
    queue.enqueue('one');
    queue.enqueue('two');
    expect(spoken).toEqual(['one']);
  });

  it('speaks everything in order, however fast it arrives', async () => {
    const { queue, spoken, finishCurrent } = setup();
    queue.enqueue('one');
    queue.enqueue('two');
    queue.enqueue('three');
    await finishCurrent();
    await finishCurrent();
    await finishCurrent();
    expect(spoken).toEqual(['one', 'two', 'three']);
    await queue.drained();
  });

  it('holds the agent back until speech has finished', async () => {
    const { queue, finishCurrent } = setup();
    setSpeechGate(() => queue.drained());
    queue.enqueue('explaining the cell');
    let ran = false;
    const run = waitForSpeech().then(() => {
      ran = true;
    });
    await new Promise(resolve => setTimeout(resolve, 150));
    expect(ran).toBe(false);
    await finishCurrent();
    await run;
    expect(ran).toBe(true);
    setSpeechGate(null);
  });

  it('stays quiet for the rest of the turn once interrupted', async () => {
    const { queue, spoken, finishCurrent } = setup('interrupted');
    queue.enqueue('one');
    queue.enqueue('dropped');
    await finishCurrent();
    await queue.drained();
    queue.enqueue('later in the turn');
    expect(spoken).toEqual(['one']);
  });

  it('speaks again on the next turn', async () => {
    const { queue, spoken, finishCurrent } = setup('interrupted');
    queue.enqueue('one');
    await finishCurrent();
    queue.reset();
    queue.enqueue('next turn');
    expect(spoken).toEqual(['one', 'next turn']);
    await finishCurrent();
  });

  it('reports a failure and stops', async () => {
    const onError = jest.fn();
    const queue = new SpeechQueue(
      () => Promise.reject(new Error('no kokoro')),
      jest.fn(),
      onError
    );
    queue.enqueue('one');
    await queue.drained();
    expect(onError).toHaveBeenCalledWith(new Error('no kokoro'));
    expect(queue.speaking).toBe(false);
  });
});
