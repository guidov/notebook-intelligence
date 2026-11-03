// Copyright (c) Mehmet Bektas <mbektasgh@outlook.com>

import { URLExt } from '@jupyterlab/coreutils';
import { ServerConnection } from '@jupyterlab/services';
import { requestAPI, withLocale } from './handler';
import { getTrans } from './i18n';
import { ResponseStreamDataType } from './tokens';

export interface IVoiceStatus {
  stt: boolean;
  tts: boolean;
  voice: string;
  unavailable: string[];
}

export type SpeechOutcome = 'finished' | 'interrupted';

export function fetchVoiceStatus(): Promise<IVoiceStatus> {
  return requestAPI<IVoiceStatus>('voice/status');
}

export async function transcribeRecording(wav: Blob): Promise<string> {
  const { text } = await requestAPI<{ text: string }>('voice/transcribe', {
    method: 'POST',
    headers: { 'Content-Type': 'audio/wav' },
    body: wav
  });
  return text;
}

/** One chunk of speech as audio, synthesized by the server. */
async function fetchSpeechAudio(
  text: string,
  signal: AbortSignal
): Promise<Blob> {
  const settings = ServerConnection.makeSettings();
  const url = withLocale(
    URLExt.join(settings.baseUrl, 'notebook-intelligence', 'voice/synthesize')
  );
  const response = await ServerConnection.makeRequest(
    url,
    { method: 'POST', body: JSON.stringify({ text }), signal },
    settings
  );
  if (!response.ok) {
    const { message } = await response.json();
    throw new ServerConnection.ResponseError(response, message);
  }
  return response.blob();
}

/**
 * Plays a reply through the browser's speakers. The server cleans the text into
 * sentences and synthesizes each; this fetches the next while the current one
 * plays, so there is no gap, and a new reply or stop() ends the one in progress.
 */
export class SpeechPlayer {
  private _generation = 0;
  private _abort: AbortController | null = null;
  private _audio: HTMLAudioElement | null = null;
  private _endPlayback: (() => void) | null = null;

  stop(): void {
    this._generation += 1;
    this._abort?.abort();
    this._audio?.pause();
    this._endPlayback?.();
  }

  async speak(text: string): Promise<SpeechOutcome> {
    this.stop();
    const generation = this._generation;
    const abort = new AbortController();
    this._abort = abort;
    try {
      const { chunks } = await requestAPI<{ chunks: string[] }>(
        'voice/speech',
        { method: 'POST', body: JSON.stringify({ text }), signal: abort.signal }
      );
      const fetchChunk = (index: number): Promise<Blob> | null => {
        if (index >= chunks.length) {
          return null;
        }
        const audio = fetchSpeechAudio(chunks[index], abort.signal);
        // A fetch abandoned by stop() is not an error; one that is awaited
        // still throws its own.
        audio.catch(() => undefined);
        return audio;
      };
      let next = fetchChunk(0);
      for (let index = 0; next; index++) {
        const audio = await next;
        next = fetchChunk(index + 1);
        if (generation !== this._generation || !(await this._play(audio))) {
          return 'interrupted';
        }
      }
      return 'finished';
    } catch (error) {
      if (generation !== this._generation) {
        return 'interrupted';
      }
      throw error;
    }
  }

  /** True when the audio played to the end, false when stop() cut it short. */
  private _play(audio: Blob): Promise<boolean> {
    const url = URL.createObjectURL(audio);
    return new Promise<boolean>((resolve, reject) => {
      const element = new Audio(url);
      this._audio = element;
      this._endPlayback = () => resolve(false);
      element.onended = () => resolve(true);
      element.onerror = () => {
        const trans = getTrans();
        reject(new Error(trans.__('Audio failed to play')));
      };
      element.play().catch(reject);
    }).finally(() => {
      URL.revokeObjectURL(url);
      this._audio = null;
      this._endPlayback = null;
    });
  }
}

const speechPlayer = new SpeechPlayer();

export function speakText(text: string): Promise<SpeechOutcome> {
  return speechPlayer.speak(text);
}

export function stopSpeaking(): void {
  speechPlayer.stop();
}

export interface ISpeakableContent {
  type: ResponseStreamDataType;
  content: unknown;
  contentDetail?: unknown;
}

function isReplyText(item: ISpeakableContent): boolean {
  // A tool call's "Calling tool" notice arrives as markdown too; its parameters
  // in contentDetail are what tell it apart.
  return (
    (item.type === ResponseStreamDataType.Markdown ||
      item.type === ResponseStreamDataType.MarkdownPart) &&
    typeof item.content === 'string' &&
    !item.contentDetail
  );
}

/**
 * Splits a turn into what the agent says to the user. Each run of reply text
 * ends at the next tool call, so `finished` is what the agent has said and moved
 * on from and `current` is still being written. Tool calls are never spoken.
 */
export function speakableSegments(contents: ReadonlyArray<ISpeakableContent>): {
  finished: string[];
  current: string;
} {
  const finished: string[] = [];
  let current = '';
  for (const item of contents) {
    if (isReplyText(item)) {
      current += item.content as string;
    } else if (
      current.trim() &&
      (item.contentDetail || item.type === ResponseStreamDataType.ToolCall)
    ) {
      finished.push(current);
      current = '';
    }
  }
  return { finished, current };
}

/**
 * Speaks narration in order, one piece at a time, never cutting off what is
 * playing. run_cell waits for it through waitForSpeech, so a long explanation
 * holds the agent back rather than falling behind it.
 */
export class SpeechQueue {
  private _waiting: string[] = [];
  private _draining: Promise<void> = Promise.resolve();
  private _speaking = false;
  private _muted = false;

  constructor(
    private readonly _speak: (text: string) => Promise<SpeechOutcome>,
    private readonly _onSpeakingChanged: (speaking: boolean) => void,
    private readonly _onError: (error: Error) => void
  ) {}

  get speaking(): boolean {
    return this._speaking;
  }

  /** True after an interruption, until the next turn. */
  get muted(): boolean {
    return this._muted;
  }

  enqueue(text: string): void {
    if (this._muted) {
      return;
    }
    this._waiting.push(text);
    if (!this._speaking) {
      this._speaking = true;
      this._onSpeakingChanged(true);
      this._draining = this._drain();
    }
  }

  /** Stops accepting speech until reset(), for when the user has said enough. */
  mute(): void {
    this._muted = true;
    this._waiting = [];
  }

  /** A new turn: speech is welcome again, even after an interruption. */
  reset(): void {
    this._muted = false;
  }

  /** Resolves when nothing is playing or waiting. */
  drained(): Promise<void> {
    return this._draining;
  }

  private async _drain(): Promise<void> {
    try {
      while (this._waiting.length > 0) {
        const text = this._waiting.shift() as string;
        if ((await this._speak(text)) === 'interrupted') {
          this.mute();
        }
      }
    } catch (error) {
      this.mute();
      this._onError(error as Error);
    } finally {
      this._speaking = false;
      this._onSpeakingChanged(false);
    }
  }
}

// A narration sentence joins the queue once React has rendered the tool call
// that follows it, a moment after the run command arrives.
const SPEECH_SETTLE_MS = 100;

/** Sent for the user when a hands-free walkthrough moves on by itself. */
export const CONTINUE_PROMPT = 'Continue with the next step.';

let speechGate: (() => Promise<void>) | null = null;
let walkthroughStepsRemaining: number | null = null;

/** Registers what the run command waits on; null when no voice controls exist. */
export function setSpeechGate(gate: (() => Promise<void>) | null): void {
  speechGate = gate;
}

export async function waitForSpeech(): Promise<void> {
  if (speechGate) {
    await new Promise(resolve => setTimeout(resolve, SPEECH_SETTLE_MS));
    await speechGate();
  }
}

/** The agent says a walkthrough step ended, and how many are left. */
export function noteWalkthroughStep(stepsRemaining: number): void {
  walkthroughStepsRemaining = stepsRemaining;
}

/** What the agent reported this turn, cleared so it cannot leak into the next. */
export function takeWalkthroughStep(): number | null {
  const steps = walkthroughStepsRemaining;
  walkthroughStepsRemaining = null;
  return steps;
}

/** Splice dictated text over the selection, spaced from its neighbours. */
export function insertDictation(
  prompt: string,
  text: string,
  selectionStart: number,
  selectionEnd: number
): { prompt: string; cursor: number } {
  const before = prompt.slice(0, selectionStart);
  const after = prompt.slice(selectionEnd);
  const leading = before.length > 0 && !/\s$/.test(before) ? ' ' : '';
  const trailing = after.length > 0 && !/^\s/.test(after) ? ' ' : '';
  const inserted = `${leading}${text}${trailing}`;
  return {
    prompt: `${before}${inserted}${after}`,
    cursor: before.length + inserted.length
  };
}

/** 16-bit mono PCM WAV, the format whisper-server gets from dictate.py. */
export function encodeWav(samples: Float32Array, sampleRate: number): Blob {
  const header = 44;
  const buffer = new ArrayBuffer(header + samples.length * 2);
  const view = new DataView(buffer);
  const writeTag = (offset: number, tag: string) => {
    for (let i = 0; i < tag.length; i++) {
      view.setUint8(offset + i, tag.charCodeAt(i));
    }
  };
  writeTag(0, 'RIFF');
  view.setUint32(4, 36 + samples.length * 2, true);
  writeTag(8, 'WAVE');
  writeTag(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeTag(36, 'data');
  view.setUint32(40, samples.length * 2, true);
  samples.forEach((sample, index) => {
    const clipped = Math.max(-1, Math.min(1, sample));
    view.setInt16(header + index * 2, clipped * 0x7fff, true);
  });
  return new Blob([buffer], { type: 'audio/wav' });
}

/** Decides a hands-free utterance is over: speech was heard, then a run of quiet. */
export class EndOfSpeechDetector {
  private _speechMs = 0;
  private _quietMs = 0;
  private _lastChunkLoud = false;
  private _noiseFloor = 0;

  constructor(
    private readonly _threshold = 0.012,
    private readonly _minSpeechMs = 400,
    private readonly _endSilenceMs = 1100
  ) {}

  /** True when someone is talking or has talked; a lone click does not count. */
  get heardSpeech(): boolean {
    return this._lastChunkLoud || this._speechMs >= this._minSpeechMs;
  }

  /** Returns true once the utterance has ended. */
  push(samples: Float32Array, sampleRate: number): boolean {
    const durationMs = (samples.length / sampleRate) * 1000;
    const energy = samples.reduce((sum, sample) => sum + sample * sample, 0);
    const rms = Math.sqrt(energy / Math.max(samples.length, 1));
    // Speech has to stand out from the room. The floor drops at once and climbs
    // over seconds, so a fan raises it and a sentence barely does.
    this._lastChunkLoud =
      rms >= Math.max(this._threshold, this._noiseFloor * 2.5);
    this._noiseFloor =
      rms < this._noiseFloor
        ? rms
        : this._noiseFloor +
          (rms - this._noiseFloor) * Math.min(1, durationMs / 5000);
    if (this._lastChunkLoud) {
      this._speechMs += durationMs;
      this._quietMs = 0;
    } else if (this._speechMs >= this._minSpeechMs) {
      this._quietMs += durationMs;
    }
    return this._quietMs >= this._endSilenceMs;
  }
}

const CAPTURE_SAMPLE_RATE = 16000;
const MAX_RECORDING_SECONDS = 300;
const CAPTURE_PROCESSOR = 'nbi-voice-capture';
const CAPTURE_WORKLET = `
class Capture extends AudioWorkletProcessor {
  process(inputs) {
    const channel = inputs[0][0];
    if (channel) {
      this.port.postMessage(channel.slice(0));
    }
    return true;
  }
}
registerProcessor('${CAPTURE_PROCESSOR}', Capture);
`;

/** Captures the microphone as 16 kHz samples until stop() returns them as a WAV. */
export class MicRecorder {
  private _context: AudioContext | null = null;
  private _stream: MediaStream | null = null;
  private _chunks: Float32Array[] = [];
  private _length = 0;

  /** onLimit fires when the recording reaches its maximum length. */
  async start(
    onLimit: () => void,
    onSamples?: (samples: Float32Array, sampleRate: number) => void
  ): Promise<void> {
    if (!navigator.mediaDevices) {
      const trans = getTrans();
      throw new Error(
        trans.__(
          'The browser only allows the microphone on localhost or HTTPS, and this page is at %1',
          window.location.origin
        )
      );
    }
    this._stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true }
    });
    this._context = new AudioContext({ sampleRate: CAPTURE_SAMPLE_RATE });
    const moduleUrl = URL.createObjectURL(
      new Blob([CAPTURE_WORKLET], { type: 'application/javascript' })
    );
    await this._context.audioWorklet.addModule(moduleUrl);
    URL.revokeObjectURL(moduleUrl);

    const source = this._context.createMediaStreamSource(this._stream);
    const capture = new AudioWorkletNode(this._context, CAPTURE_PROCESSOR);
    // The graph only runs when it reaches the destination; zero gain keeps the
    // microphone out of the speakers.
    const mute = this._context.createGain();
    mute.gain.value = 0;
    source.connect(capture).connect(mute).connect(this._context.destination);

    capture.port.onmessage = (event: MessageEvent<Float32Array>) => {
      this._chunks.push(event.data);
      this._length += event.data.length;
      onSamples?.(event.data, CAPTURE_SAMPLE_RATE);
      if (this._length >= MAX_RECORDING_SECONDS * CAPTURE_SAMPLE_RATE) {
        onLimit();
      }
    };
  }

  async stop(): Promise<Blob> {
    this._stream?.getTracks().forEach(track => track.stop());
    await this._context?.close();
    const samples = new Float32Array(this._length);
    let offset = 0;
    for (const chunk of this._chunks) {
      samples.set(chunk, offset);
      offset += chunk.length;
    }
    return encodeWav(samples, CAPTURE_SAMPLE_RATE);
  }
}
