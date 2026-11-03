// Copyright (c) Mehmet Bektas <mbektasgh@outlook.com>

import { act, fireEvent, render, screen } from '@testing-library/react';
import { ServerConnection } from '@jupyterlab/services';
import React from 'react';

import { VoiceControls } from '../../src/components/voice-controls';
import { requestAPI } from '../../src/handler';
import { ResponseStreamDataType } from '../../src/tokens';
import {
  ISpeakableContent,
  MicRecorder,
  noteWalkthroughStep
} from '../../src/voice';
import { speechResponse, stubAudioPlayback } from './audio-playback';

const HTML_404 = '<!DOCTYPE HTML><html><body><h1>404 : Not Found</h1></body>';

function respondWith(status: number, body: string): void {
  jest
    .spyOn(ServerConnection, 'makeSettings')
    .mockReturnValue({ baseUrl: 'http://h/' } as ServerConnection.ISettings);
  jest.spyOn(ServerConnection, 'makeRequest').mockResolvedValue({
    ok: status < 400,
    status,
    text: async () => body
  } as Response);
}

const renderControls = () =>
  render(
    <VoiceControls
      forgetCount={0}
      walkthroughsApply
      requestInProgress={false}
      lastReply={null}
      onDictated={jest.fn()}
      onUtterance={jest.fn()}
    />
  );

afterEach(() => jest.restoreAllMocks());

describe('requestAPI errors', () => {
  it('never uses an HTML error page as the message', async () => {
    respondWith(404, HTML_404);
    await expect(requestAPI('voice/status')).rejects.toThrow(
      'The server answered 404'
    );
  });

  it("keeps the server's own JSON message", async () => {
    respondWith(502, JSON.stringify({ message: 'Whisper answered 500' }));
    await expect(requestAPI('voice/transcribe')).rejects.toThrow(
      'Whisper answered 500'
    );
  });
});

describe('VoiceControls when voice is unavailable', () => {
  it('asks for a restart when the server has no voice routes', async () => {
    respondWith(404, HTML_404);
    renderControls();
    const button = await screen.findByRole('button', { name: /restart/ });
    expect(button.getAttribute('title')).not.toContain('<');
  });

  it('names the service that is down', async () => {
    respondWith(
      200,
      JSON.stringify({
        stt: false,
        tts: false,
        voice: '',
        unavailable: ['Kokoro at http://127.0.0.1:8880/v1']
      })
    );
    renderControls();
    expect(
      await screen.findByRole('button', { name: /Kokoro at/ })
    ).toBeTruthy();
  });

  it('offers only the controls whose service is up', async () => {
    respondWith(
      200,
      JSON.stringify({ stt: true, tts: false, voice: '', unavailable: ['x'] })
    );
    renderControls();
    await screen.findByRole('button', { name: 'Dictate into the prompt' });
    expect(screen.queryByRole('button', { name: 'Read replies aloud' })).toBe(
      null
    );
  });
});

describe('MicRecorder', () => {
  it('explains an insecure page instead of failing on undefined', async () => {
    const original = navigator.mediaDevices;
    Object.defineProperty(navigator, 'mediaDevices', {
      value: undefined,
      configurable: true
    });
    await expect(new MicRecorder().start(jest.fn())).rejects.toThrow(
      'localhost or HTTPS'
    );
    Object.defineProperty(navigator, 'mediaDevices', {
      value: original,
      configurable: true
    });
  });
});

describe('VoiceControls speech during a turn', () => {
  const text = (content: string) => ({
    type: ResponseStreamDataType.MarkdownPart,
    content
  });
  const notice = {
    type: ResponseStreamDataType.Markdown,
    content: "&#x2713; Calling tool 'run_cell'...",
    contentDetail: { title: 'Parameters', content: '{"cell_index": 3}' }
  };

  let spoken: string[];
  let audio: ReturnType<typeof stubAudioPlayback>;

  beforeEach(() => {
    spoken = [];
    audio = stubAudioPlayback();
    localStorage.setItem('notebook-intelligence:voice-read-aloud', 'true');
    jest
      .spyOn(ServerConnection, 'makeSettings')
      .mockReturnValue({ baseUrl: 'http://h/' } as ServerConnection.ISettings);
    jest
      .spyOn(ServerConnection, 'makeRequest')
      .mockImplementation(async (url, init) => {
        const path = String(url);
        if (path.includes('voice/speech')) {
          spoken.push(JSON.parse(String(init.body)).text);
        }
        const speech = speechResponse(path, spoken[spoken.length - 1]);
        return (speech ?? {
          ok: true,
          status: 200,
          text: async () =>
            JSON.stringify({
              stt: true,
              tts: true,
              voice: 'af_sky',
              unavailable: []
            })
        }) as Response;
      });
  });

  afterEach(() => localStorage.clear());

  const controls = (
    contents: ReadonlyArray<ISpeakableContent>,
    requestInProgress: boolean,
    stopped = false
  ) => (
    <VoiceControls
      forgetCount={0}
      walkthroughsApply
      requestInProgress={requestInProgress}
      lastReply={{ id: 'turn', contents, stopped }}
      onDictated={jest.fn()}
      onUtterance={jest.fn()}
    />
  );

  const settle = () => act(() => new Promise(r => setTimeout(r, 10)));

  async function start(contents: ReadonlyArray<ISpeakableContent>) {
    const view = render(controls(contents, true));
    await screen.findByRole('button', { name: 'Dictate into the prompt' });
    return view;
  }

  it('speaks narration while the agent works, not after', async () => {
    const view = await start([text('Running step one.')]);
    expect(spoken).toEqual([]);

    view.rerender(controls([text('Running step one.'), notice], true));
    await settle();
    expect(spoken).toEqual(['Running step one.']);
  });

  it('speaks each thing once and the final reply when the turn ends', async () => {
    const first = [text('Step one.'), notice];
    const view = await start(first);
    await settle();
    const second = [...first, text('Step two.'), notice];
    view.rerender(controls(second, true));
    await settle();
    view.rerender(controls(second, true));
    await settle();
    const final = [...second, text('All done.')];
    view.rerender(controls(final, false));
    await settle();
    expect(spoken).toEqual(['Step one.', 'Step two.', 'All done.']);
  });

  it('says nothing for tool calls with no narration between them', async () => {
    const view = await start([notice]);
    view.rerender(controls([notice, notice], true));
    await settle();
    view.rerender(controls([notice, notice], false));
    await settle();
    expect(spoken).toEqual([]);
  });

  it('plays what the server synthesized in the browser', async () => {
    const view = await start([text('Step one.'), notice]);
    view.rerender(controls([text('Step one.'), notice], true));
    await settle();
    expect(audio.played).toBe(1);
  });

  it('stops reading out when memory is cleared', async () => {
    const signals: AbortSignal[] = [];
    const replies: Array<() => void> = [];
    jest
      .spyOn(ServerConnection, 'makeRequest')
      .mockImplementation(async (url, init) => {
        const path = String(url);
        if (path.includes('voice/synthesize')) {
          signals.push(init.signal as AbortSignal);
          await new Promise<void>(resolve => replies.push(resolve));
        }
        return (speechResponse(path, 'Reading this.') ?? {
          ok: true,
          status: 200,
          text: async () =>
            JSON.stringify({
              stt: true,
              tts: true,
              voice: 'af_sky',
              unavailable: []
            })
        }) as Response;
      });
    const first = [text('Reading this.'), notice, text('And this.'), notice];
    const view = await start(first);
    await settle();
    expect(signals).toHaveLength(1);
    view.rerender(
      <VoiceControls
        forgetCount={1}
        walkthroughsApply
        requestInProgress={false}
        lastReply={null}
        onDictated={jest.fn()}
        onUtterance={jest.fn()}
      />
    );
    await settle();
    expect(signals[0].aborted).toBe(true);
    replies.forEach(reply => reply());
    await settle();
    expect(audio.played).toBe(0);
    expect(signals).toHaveLength(1);
  });

  it('does not speak the rest of a turn the user stopped', async () => {
    const view = await start([text('Partial thou')]);
    view.rerender(controls([text('Partial thou')], false, true));
    await settle();
    expect(spoken).toEqual([]);
  });
});

describe('VoiceControls hands-free walkthrough', () => {
  let feed: ((samples: Float32Array, sampleRate: number) => void) | undefined;
  let onUtterance: jest.Mock;
  let transcript: string;

  const silence = (ms: number) => new Float32Array((16000 * ms) / 1000);
  const voice = (ms: number) => new Float32Array((16000 * ms) / 1000).fill(0.1);

  beforeEach(() => {
    stubAudioPlayback();
    feed = undefined;
    transcript = '';
    onUtterance = jest.fn();
    jest
      .spyOn(MicRecorder.prototype, 'start')
      .mockImplementation(async (_onLimit, onSamples) => {
        feed = onSamples;
      });
    jest
      .spyOn(MicRecorder.prototype, 'stop')
      .mockResolvedValue(new Blob(['RIFF']));
    jest
      .spyOn(ServerConnection, 'makeSettings')
      .mockReturnValue({ baseUrl: 'http://h/' } as ServerConnection.ISettings);
    jest
      .spyOn(ServerConnection, 'makeRequest')
      .mockImplementation(async url => {
        const path = String(url);
        const speech = speechResponse(path, 'Spoken.');
        if (speech) {
          return speech as Response;
        }
        const body = path.includes('voice/transcribe')
          ? { text: transcript }
          : { stt: true, tts: true, voice: 'af_sky', unavailable: [] };
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify(body)
        } as Response;
      });
  });

  afterEach(() => localStorage.clear());

  const settle = () => act(() => new Promise(r => setTimeout(r, 10)));

  const controls = (requestInProgress: boolean) => (
    <VoiceControls
      forgetCount={0}
      walkthroughsApply
      requestInProgress={requestInProgress}
      lastReply={{ id: 'turn', contents: [] }}
      onDictated={jest.fn()}
      onUtterance={onUtterance}
    />
  );

  /** Talk mode on, a turn runs and ends having reported its steps. */
  async function finishStep(stepsRemaining: number | null) {
    // Started mid-turn, so it waits for the reply rather than listening first.
    const view = render(controls(true));
    fireEvent.click(
      await screen.findByRole('button', {
        name: 'Start hands-free conversation'
      })
    );
    await settle();
    if (stepsRemaining !== null) {
      noteWalkthroughStep(stepsRemaining);
    }
    view.rerender(controls(false));
    await settle();
    return view;
  }

  const status = () => document.querySelector('.nbi-voice-status')?.textContent;

  it('moves on by itself after three quiet seconds', async () => {
    await finishStep(2);
    expect(status()).toBe('Continuing unless you speak…');
    act(() => feed?.(silence(2900), 16000));
    expect(onUtterance).not.toHaveBeenCalled();
    act(() => feed?.(silence(200), 16000));
    expect(onUtterance).toHaveBeenCalledWith('Continue with the next step.');
  });

  it('answers instead of moving on when the user speaks', async () => {
    transcript = 'why that colormap';
    await finishStep(2);
    act(() => feed?.(silence(1000), 16000));
    act(() => feed?.(voice(600), 16000));
    act(() => feed?.(silence(1200), 16000));
    await settle();
    expect(onUtterance).toHaveBeenCalledWith('why that colormap');
    expect(onUtterance).not.toHaveBeenCalledWith(
      'Continue with the next step.'
    );
  });

  it('does not cut off someone who starts talking at the last moment', async () => {
    await finishStep(2);
    act(() => feed?.(silence(2950), 16000));
    act(() => feed?.(voice(100), 16000));
    expect(onUtterance).not.toHaveBeenCalled();
  });

  it('continues when what it heard was only noise', async () => {
    transcript = '';
    await finishStep(2);
    act(() => feed?.(voice(600), 16000));
    act(() => feed?.(silence(1200), 16000));
    await settle();
    expect(onUtterance).toHaveBeenCalledWith('Continue with the next step.');
  });

  it('waits for the user when auto-advance is off', async () => {
    localStorage.setItem('notebook-intelligence:voice-auto-advance', 'false');
    await finishStep(2);
    expect(status()).toBe('Listening…');
    act(() => feed?.(silence(10000), 16000));
    expect(onUtterance).not.toHaveBeenCalled();
  });

  it('turning it off during a pause cancels that pause', async () => {
    await finishStep(2);
    expect(status()).toBe('Continuing unless you speak…');
    fireEvent.click(screen.getByRole('button', { name: /Auto-advance is on/ }));
    expect(status()).toBe('Listening…');
    expect(
      localStorage.getItem('notebook-intelligence:voice-auto-advance')
    ).toBe('false');
    act(() => feed?.(silence(10000), 16000));
    expect(onUtterance).not.toHaveBeenCalled();
  });

  it('is not offered in Discuss, which has no steps', async () => {
    render(
      <VoiceControls
        forgetCount={0}
        walkthroughsApply={false}
        requestInProgress={true}
        lastReply={null}
        onDictated={jest.fn()}
        onUtterance={jest.fn()}
      />
    );
    fireEvent.click(
      await screen.findByRole('button', {
        name: 'Start hands-free conversation'
      })
    );
    await settle();
    expect(screen.queryByRole('button', { name: /Auto-advance/ })).toBe(null);
  });

  it('is only offered while talking', async () => {
    render(controls(true));
    await screen.findByRole('button', {
      name: 'Start hands-free conversation'
    });
    expect(screen.queryByRole('button', { name: /Auto-advance/ })).toBe(null);
  });

  it('clearing memory during a pause cancels moving on', async () => {
    const view = await finishStep(2);
    expect(status()).toBe('Continuing unless you speak…');
    view.rerender(
      <VoiceControls
        forgetCount={1}
        walkthroughsApply
        requestInProgress={false}
        lastReply={null}
        onDictated={jest.fn()}
        onUtterance={onUtterance}
      />
    );
    await settle();
    expect(status()).toBe('Listening…');
    act(() => feed?.(silence(10000), 16000));
    expect(onUtterance).not.toHaveBeenCalled();
  });

  it('clearing only the panel leaves a pause running', async () => {
    const view = await finishStep(2);
    view.rerender(
      <VoiceControls
        forgetCount={0}
        walkthroughsApply
        requestInProgress={false}
        lastReply={null}
        onDictated={jest.fn()}
        onUtterance={onUtterance}
      />
    );
    await settle();
    expect(status()).toBe('Continuing unless you speak…');
    act(() => feed?.(silence(3100), 16000));
    expect(onUtterance).toHaveBeenCalledWith('Continue with the next step.');
  });

  it('waits for the user when no steps remain', async () => {
    await finishStep(0);
    expect(status()).toBe('Listening…');
    act(() => feed?.(silence(10000), 16000));
    expect(onUtterance).not.toHaveBeenCalled();
  });

  it('waits for the user after an ordinary reply', async () => {
    await finishStep(null);
    expect(status()).toBe('Listening…');
    act(() => feed?.(silence(10000), 16000));
    expect(onUtterance).not.toHaveBeenCalled();
  });
});
