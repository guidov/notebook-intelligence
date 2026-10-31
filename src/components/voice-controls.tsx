// Copyright (c) Mehmet Bektas <mbektasgh@outlook.com>

import { Notification } from '@jupyterlab/apputils';
import { ServerConnection } from '@jupyterlab/services';
import React, { useCallback, useEffect, useRef, useState } from 'react';

import { useTrans } from '../i18n';
import {
  MdMic,
  MdRecordVoiceOver,
  MdStop,
  MdVolumeOff,
  MdVolumeUp
} from '../icons';
import {
  EndOfSpeechDetector,
  fetchVoiceStatus,
  ISpeakableContent,
  IVoiceStatus,
  MicRecorder,
  speakableSegments,
  speakText,
  SpeechQueue,
  stopSpeaking,
  transcribeRecording
} from '../voice';

const READ_ALOUD_KEY = 'notebook-intelligence:voice-read-aloud';

type Phase = 'idle' | 'dictating' | 'listening' | 'transcribing' | 'speaking';

function loadReadAloud(): boolean {
  try {
    return localStorage.getItem(READ_ALOUD_KEY) === 'true';
  } catch {
    return false;
  }
}

function saveReadAloud(value: boolean): void {
  try {
    localStorage.setItem(READ_ALOUD_KEY, String(value));
  } catch {
    // Blocked site data only costs remembering the toggle across reloads.
  }
}

export interface IVoiceControlsProps {
  /** True while a chat turn is streaming. */
  requestInProgress: boolean;
  /** The turn's reply as it streams; null until the agent has started one. */
  lastReply: {
    id: string;
    contents: ReadonlyArray<ISpeakableContent>;
    stopped?: boolean;
  } | null;
  /** Places dictated text in the prompt for the user to edit and send. */
  onDictated: (text: string) => void;
  /** Sends a hands-free utterance as a chat turn. */
  onUtterance: (text: string) => void;
}

/**
 * Microphone, read-aloud and hands-free talk controls for the chat footer.
 * The agent's narration is spoken as it works and tool calls stay silent.
 * Hands-free runs listen, send, speak the reply, listen again.
 */
export function VoiceControls(props: IVoiceControlsProps) {
  const trans = useTrans();
  const [status, setStatus] = useState<IVoiceStatus | null>(null);
  const [phase, setPhaseState] = useState<Phase>('idle');
  const [readAloud, setReadAloud] = useState(loadReadAloud);
  const [talking, setTalking] = useState(false);

  const phaseRef = useRef<Phase>('idle');
  const talkingRef = useRef(false);
  const recorderRef = useRef<MicRecorder | null>(null);
  const wasInProgressRef = useRef(props.requestInProgress);
  const spokenReplyRef = useRef({ id: '', count: 0 });
  const propsRef = useRef(props);
  propsRef.current = props;

  const setPhase = useCallback((next: Phase) => {
    phaseRef.current = next;
    setPhaseState(next);
  }, []);

  const refreshStatus = useCallback(async () => {
    try {
      setStatus(await fetchVoiceStatus());
    } catch (error) {
      const notFound =
        (error as ServerConnection.ResponseError).response?.status === 404;
      setStatus({
        stt: false,
        tts: false,
        voice: '',
        unavailable: [
          notFound
            ? trans.__('the Jupyter server needs a restart to load voice')
            : (error as Error).message
        ]
      });
    }
  }, [trans]);

  useEffect(() => {
    void refreshStatus();
  }, [refreshStatus]);

  const fail = useCallback(
    (error: Error) => {
      talkingRef.current = false;
      setTalking(false);
      setPhase('idle');
      Notification.warning(trans.__('Voice: %1', error.message));
    },
    [setPhase, trans]
  );

  const finishRecording = useCallback(async () => {
    const recorder = recorderRef.current;
    if (!recorder) {
      return;
    }
    recorderRef.current = null;
    const wasDictating = phaseRef.current === 'dictating';
    setPhase('transcribing');
    try {
      const text = await transcribeRecording(await recorder.stop());
      if (wasDictating) {
        setPhase('idle');
        if (text) {
          propsRef.current.onDictated(text);
        }
      } else if (!talkingRef.current) {
        setPhase('idle');
      } else if (text) {
        setPhase('idle');
        propsRef.current.onUtterance(text);
      } else {
        await startListening();
      }
    } catch (error) {
      fail(error as Error);
    }
  }, [fail, setPhase]);

  const startRecording = useCallback(
    async (nextPhase: 'dictating' | 'listening') => {
      const recorder = new MicRecorder();
      recorderRef.current = recorder;
      setPhase(nextPhase);
      const detector = new EndOfSpeechDetector();
      await recorder.start(
        () => void finishRecording(),
        nextPhase === 'listening'
          ? (samples, sampleRate) => {
              if (
                recorderRef.current === recorder &&
                detector.push(samples, sampleRate)
              ) {
                void finishRecording();
              }
            }
          : undefined
      );
    },
    [finishRecording, setPhase]
  );

  const startListening = useCallback(
    () => startRecording('listening'),
    [startRecording]
  );

  const queueRef = useRef<SpeechQueue | null>(null);
  if (!queueRef.current) {
    queueRef.current = new SpeechQueue(
      speakText,
      speaking => {
        // Never overwrite a recording the user started during the speech.
        if (speaking) {
          setPhase('speaking');
        } else if (phaseRef.current === 'speaking') {
          setPhase('idle');
        }
      },
      error => fail(error)
    );
  }
  const queue = queueRef.current;

  useEffect(() => {
    const reply = props.lastReply;
    const turnEnded = wasInProgressRef.current && !props.requestInProgress;
    wasInProgressRef.current = props.requestInProgress;

    if (reply && reply.id !== spokenReplyRef.current.id) {
      spokenReplyRef.current = { id: reply.id, count: 0 };
      queue.reset();
    }
    if (reply?.stopped) {
      queue.mute();
      if (queue.speaking) {
        void stopSpeaking();
      }
    }
    // Never talk over a recording the user started while the reply streamed.
    const recording =
      phaseRef.current === 'dictating' || phaseRef.current === 'listening';
    if (reply && !recording && (talkingRef.current || readAloud)) {
      const { finished, current } = speakableSegments(reply.contents);
      const said = turnEnded ? [...finished, current] : finished;
      for (const text of said.slice(spokenReplyRef.current.count)) {
        if (text.trim()) {
          queue.enqueue(text);
        }
      }
      spokenReplyRef.current.count = Math.max(
        spokenReplyRef.current.count,
        said.length
      );
    }
    if (turnEnded && talkingRef.current) {
      void queue.drained().then(async () => {
        if (talkingRef.current && phaseRef.current === 'idle') {
          await startListening().catch(fail);
        }
      });
    }
  }, [props.requestInProgress, props.lastReply]);

  // Silence the speakers and release the microphone when the sidebar goes away.
  useEffect(
    () => () => {
      talkingRef.current = false;
      void recorderRef.current?.stop();
      recorderRef.current = null;
      queue.mute();
      if (phaseRef.current === 'speaking') {
        void stopSpeaking();
      }
    },
    []
  );

  const silence = async () => {
    queue.mute();
    if (phaseRef.current === 'speaking') {
      await stopSpeaking();
    }
  };

  const handleMicClick = async () => {
    if (phaseRef.current === 'dictating') {
      await finishRecording();
      return;
    }
    try {
      await silence();
      await startRecording('dictating');
    } catch (error) {
      recorderRef.current = null;
      fail(error as Error);
    }
  };

  const handleReadAloudClick = () => {
    const next = !readAloud;
    setReadAloud(next);
    saveReadAloud(next);
    if (next) {
      queue.reset();
    } else {
      void silence();
    }
  };

  const handleTalkClick = async () => {
    if (talkingRef.current) {
      talkingRef.current = false;
      setTalking(false);
      await silence();
      const recorder = recorderRef.current;
      recorderRef.current = null;
      await recorder?.stop();
      setPhase('idle');
      return;
    }
    talkingRef.current = true;
    setTalking(true);
    try {
      await silence();
      queue.reset();
      // A reply still streaming starts the listening loop when it has been spoken.
      if (!props.requestInProgress) {
        await startListening();
      }
    } catch (error) {
      recorderRef.current = null;
      fail(error as Error);
    }
  };

  if (status === null) {
    return null;
  }

  if (!status.stt && !status.tts) {
    const unavailable = trans.__(
      'Voice is unavailable (%1). Click to check again.',
      status.unavailable.join(', ')
    );
    return (
      <button
        type="button"
        className="user-input-footer-button nbi-voice-unavailable"
        aria-label={unavailable}
        title={unavailable}
        onClick={() => void refreshStatus()}
      >
        <MdMic aria-hidden="true" />
      </button>
    );
  }

  const dictating = phase === 'dictating';
  const micLabel = dictating
    ? trans.__('Stop dictating')
    : trans.__('Dictate into the prompt');
  const readAloudLabel = readAloud
    ? trans.__('Stop reading replies aloud')
    : trans.__('Read replies aloud');
  const talkLabel = talking
    ? trans.__('End hands-free conversation')
    : trans.__('Start hands-free conversation');
  const phaseText: Record<Phase, string> = {
    idle: '',
    dictating: trans.__('Listening…'),
    listening: trans.__('Listening…'),
    transcribing: trans.__('Transcribing…'),
    speaking: trans.__('Speaking…')
  };

  return (
    <div className="nbi-voice-controls">
      <span className="nbi-voice-status" role="status">
        {phaseText[phase]}
      </span>
      {phase === 'speaking' && (
        <button
          type="button"
          className="user-input-footer-button"
          aria-label={trans.__('Stop speaking')}
          title={trans.__('Stop speaking')}
          onClick={() => void silence().catch(fail)}
        >
          <MdStop aria-hidden="true" />
        </button>
      )}
      {status.stt && (
        <button
          type="button"
          className={`user-input-footer-button${dictating ? ' nbi-voice-active' : ''}`}
          aria-label={micLabel}
          aria-pressed={dictating}
          title={micLabel}
          disabled={talking || phase === 'transcribing'}
          onClick={() => void handleMicClick()}
        >
          <MdMic aria-hidden="true" />
        </button>
      )}
      {status.tts && (
        <button
          type="button"
          className={`user-input-footer-button${readAloud ? ' nbi-voice-active' : ''}`}
          aria-label={readAloudLabel}
          aria-pressed={readAloud}
          title={readAloudLabel}
          onClick={handleReadAloudClick}
        >
          {readAloud ? (
            <MdVolumeUp aria-hidden="true" />
          ) : (
            <MdVolumeOff aria-hidden="true" />
          )}
        </button>
      )}
      {status.stt && status.tts && (
        <button
          type="button"
          className={`user-input-footer-button${talking ? ' nbi-voice-active' : ''}`}
          aria-label={talkLabel}
          aria-pressed={talking}
          title={talkLabel}
          onClick={() => void handleTalkClick()}
        >
          <MdRecordVoiceOver aria-hidden="true" />
        </button>
      )}
    </div>
  );
}
