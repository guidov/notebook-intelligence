// Copyright (c) Mehmet Bektas <mbektasgh@outlook.com>

import { act, render, screen } from '@testing-library/react';
import { ServerConnection } from '@jupyterlab/services';
import React from 'react';

import { VoiceControls } from '../../src/components/voice-controls';
import { requestAPI } from '../../src/handler';
import { ResponseStreamDataType } from '../../src/tokens';
import { ISpeakableContent, MicRecorder } from '../../src/voice';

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
  let outcome: string;

  beforeEach(() => {
    spoken = [];
    outcome = 'finished';
    localStorage.setItem('notebook-intelligence:voice-read-aloud', 'true');
    jest
      .spyOn(ServerConnection, 'makeSettings')
      .mockReturnValue({ baseUrl: 'http://h/' } as ServerConnection.ISettings);
    jest
      .spyOn(ServerConnection, 'makeRequest')
      .mockImplementation(async (url, init) => {
        const speak = String(url).includes('voice/speak');
        if (speak) {
          spoken.push(JSON.parse(String(init.body)).text);
        }
        const body = speak
          ? { outcome }
          : { stt: true, tts: true, voice: 'af_sky', unavailable: [] };
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify(body)
        } as Response;
      });
  });

  afterEach(() => localStorage.clear());

  const controls = (
    contents: ReadonlyArray<ISpeakableContent>,
    requestInProgress: boolean,
    stopped = false
  ) => (
    <VoiceControls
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

  it('stays quiet for the rest of the turn after an interruption', async () => {
    outcome = 'interrupted';
    const first = [text('Step one.'), notice];
    const view = await start(first);
    await settle();
    const second = [...first, text('Step two.'), notice];
    view.rerender(controls(second, true));
    await settle();
    expect(spoken).toEqual(['Step one.']);
  });

  it('does not speak the rest of a turn the user stopped', async () => {
    const view = await start([text('Partial thou')]);
    view.rerender(controls([text('Partial thou')], false, true));
    await settle();
    expect(spoken).toEqual([]);
  });
});
