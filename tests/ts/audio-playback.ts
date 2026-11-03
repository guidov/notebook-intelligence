// Copyright (c) Mehmet Bektas <mbektasgh@outlook.com>

/**
 * jsdom cannot play audio. This makes an Audio element play instantly and report
 * how many it started and how many were paused mid-play.
 */
export function stubAudioPlayback(): { played: number; paused: number } {
  const counts = { played: 0, paused: 0 };
  Object.defineProperty(URL, 'createObjectURL', {
    value: jest.fn(() => 'blob:speech'),
    configurable: true
  });
  Object.defineProperty(URL, 'revokeObjectURL', {
    value: jest.fn(),
    configurable: true
  });
  jest.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(function (
    this: HTMLMediaElement
  ) {
    counts.played += 1;
    setTimeout(() => this.dispatchEvent(new Event('ended')), 0);
    return Promise.resolve();
  });
  jest.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {
    counts.paused += 1;
  });
  return counts;
}

/** The server's answers for the speech endpoints, one chunk per reply. */
export function speechResponse(
  path: string,
  text: string
): {
  ok: boolean;
  status: number;
  text: () => Promise<string>;
  blob: () => Promise<Blob>;
} | null {
  if (path.includes('voice/speech')) {
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ chunks: [text] }),
      blob: async () => new Blob()
    };
  }
  if (path.includes('voice/synthesize')) {
    return {
      ok: true,
      status: 200,
      text: async () => '',
      blob: async () => new Blob(['RIFF'], { type: 'audio/wav' })
    };
  }
  return null;
}
