// Copyright (c) Mehmet Bektas <mbektasgh@outlook.com>

import { render, screen } from '@testing-library/react';
import { ServerConnection } from '@jupyterlab/services';
import React from 'react';

import { VoiceControls } from '../../src/components/voice-controls';
import { requestAPI } from '../../src/handler';
import { MicRecorder } from '../../src/voice';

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
      getLastReply={() => ''}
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
