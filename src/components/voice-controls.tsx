// Copyright (c) Mehmet Bektas <mbektasgh@outlook.com>

import { Notification } from '@jupyterlab/apputils';
import { ServerConnection } from '@jupyterlab/services';
import React, { useCallback, useEffect, useRef, useState } from 'react';

import { useTrans } from '../i18n';
import {
  MdFastForward,
  MdMic,
  MdPause,
  MdRecordVoiceOver,
  MdStop,
  MdVolumeOff,
  MdVolumeUp
} from '../icons';
import {
  CONTINUE_PROMPT,
  EndOfSpeechDetector,
  fetchVoiceStatus,
  ISpeakableContent,
  IVoiceStatus,
  MicRecorder,
  speakableSegments,
  speakText,
  SpeechQueue,
  setSpeechGate,
  stopSpeaking,
  takeWalkthroughStep,
  transcribeRecording
} from '../voice';

const READ_ALOUD_KEY = 'notebook-intelligence:voice-read-aloud';
const AUTO_ADVANCE_KEY = 'notebook-intelligence:voice-auto-advance';

type Phase =
  | 'idle'
  | 'dictating'
  | 'listening'
  | 'pausing'
  | 'transcribing'
  | 'speaking';

// How long a hands-free walkthrough waits for the user between steps.
const AUTO_CONTINUE_MS = 3000;

function loadToggle(key: string, fallback: boolean): boolean {
  try {
    const stored = localStorage.getItem(key);
    return stored === null ? fallback : stored === 'true';
  } catch {
    return fallback;
  }
}

function saveToggle(key: string, value: boolean): void {
  try {
    localStorage.setItem(key, String(value));
  } catch {
    // Blocked site data only costs remembering the toggle across reloads.
  }
}

export interface IVoiceControlsProps {
  /** Goes up when the assistant's memory is cleared, by itself or with the chat. */
  forgetCount: number;
  /** False in Discuss, which takes no steps for auto-advance to move through. */
  walkthroughsApply: boolean;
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
  /** Stops the streaming reply so the user can interject by voice. */
  onStopGeneration: () => void;
}

/**
 * Microphone, read-aloud and hands-free talk controls for the chat footer.
 * The agent's narration is spoken as it works and tool calls stay silent.
 * Hands-free runs listen, send, speak the reply, listen again. Between the steps
 * of a walkthrough it moves on by itself unless the user starts talking.
 */
export function VoiceControls(props: IVoiceControlsProps) {
  const trans = useTrans();
  const [status, setStatus] = useState<IVoiceStatus | null>(null);
  const [phase, setPhaseState] = useState<Phase>('idle');
  const [readAloud, setReadAloud] = useState(() =>
    loadToggle(READ_ALOUD_KEY, false)
  );
  const [autoAdvance, setAutoAdvance] = useState(() =>
    loadToggle(AUTO_ADVANCE_KEY, true)
  );
  const [talking, setTalking] = useState(false);

  const phaseRef = useRef<Phase>('idle');
  const talkingRef = useRef(false);
  const autoAdvanceRef = useRef(autoAdvance);
  const recorderRef = useRef<MicRecorder | null>(null);
  const wasInProgressRef = useRef(props.requestInProgress);
  const spokenReplyRef = useRef({ id: '', count: 0 });
  const forgetCountRef = useRef(props.forgetCount);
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
    const wasPausing = phaseRef.current === 'pausing';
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
      } else if (wasPausing) {
        // Only noise, which is not a reason to hold up the walkthrough.
        setPhase('idle');
        propsRef.current.onUtterance(CONTINUE_PROMPT);
      } else {
        await startListening();
      }
    } catch (error) {
      fail(error as Error);
    }
  }, [fail, setPhase]);

  const startRecording = useCallback(
    async (nextPhase: 'dictating' | 'listening' | 'pausing') => {
      const recorder = new MicRecorder();
      recorderRef.current = recorder;
      setPhase(nextPhase);
      const detector = new EndOfSpeechDetector();
      let elapsedMs = 0;
      await recorder.start(
        () => void finishRecording(),
        nextPhase === 'dictating'
          ? undefined
          : (samples, sampleRate) => {
              if (recorderRef.current !== recorder) {
                return;
              }
              elapsedMs += (samples.length / sampleRate) * 1000;
              if (detector.push(samples, sampleRate)) {
                void finishRecording();
              } else if (
                phaseRef.current === 'pausing' &&
                elapsedMs >= AUTO_CONTINUE_MS &&
                !detector.heardSpeech
              ) {
                recorderRef.current = null;
                void recorder.stop();
                setPhase('idle');
                propsRef.current.onUtterance(CONTINUE_PROMPT);
              }
            }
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
    setSpeechGate(() => queue.drained());
    return () => setSpeechGate(null);
  }, [queue]);

  useEffect(() => {
    const reply = props.lastReply;
    const turnEnded = wasInProgressRef.current && !props.requestInProgress;
    wasInProgressRef.current = props.requestInProgress;
    const forgot = props.forgetCount !== forgetCountRef.current;
    forgetCountRef.current = props.forgetCount;

    // A forgotten conversation has nothing left to read out or move on from.
    // Talk mode keeps listening, for what the user wants to start next.
    if (forgot) {
      takeWalkthroughStep();
      queue.mute();
      if (queue.speaking) {
        void stopSpeaking();
      }
      if (phaseRef.current === 'pausing') {
        setPhase('listening');
      }
    }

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
      phaseRef.current === 'dictating' ||
      phaseRef.current === 'listening' ||
      phaseRef.current === 'pausing';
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
    const stepsRemaining = turnEnded && !forgot ? takeWalkthroughStep() : null;
    if (turnEnded && talkingRef.current) {
      void queue.drained().then(async () => {
        if (talkingRef.current && phaseRef.current === 'idle') {
          // Interrupting means the user has something to say, so wait for it.
          const moveOn =
            autoAdvanceRef.current &&
            stepsRemaining !== null &&
            stepsRemaining > 0 &&
            !queue.muted;
          await startRecording(moveOn ? 'pausing' : 'listening').catch(fail);
        }
      });
    }
  }, [props.requestInProgress, props.lastReply, props.forgetCount]);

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
    saveToggle(READ_ALOUD_KEY, next);
    if (next) {
      queue.reset();
    } else {
      void silence();
    }
  };

  const handleAutoAdvanceClick = () => {
    const next = !autoAdvance;
    autoAdvanceRef.current = next;
    setAutoAdvance(next);
    saveToggle(AUTO_ADVANCE_KEY, next);
    // Turning it off mid-pause means wait for me, starting with this pause.
    if (!next && phaseRef.current === 'pausing') {
      setPhase('listening');
    }
  };

  const handleInterjectClick = async () => {
    await silence();
    // Stopping the turn makes the loop above start listening for what the
    // user wants to say, once the already-queued speech has fallen silent.
    propsRef.current.onStopGeneration();
    setPhase('idle');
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
  const autoAdvanceLabel = autoAdvance
    ? trans.__('Auto-advance is on: the next step starts after 3 quiet seconds')
    : trans.__('Auto-advance is off: waiting for you after each step');
  const talkLabel = talking
    ? trans.__('End hands-free conversation')
    : trans.__('Start hands-free conversation');
  const interjectLabel = trans.__(
    'Interrupt and speak: stops the reply and listens for you'
  );
  const phaseText: Record<Phase, string> = {
    idle: '',
    dictating: trans.__('Listening…'),
    listening: trans.__('Listening…'),
    pausing: trans.__('Continuing unless you speak…'),
    transcribing: trans.__('Transcribing…'),
    speaking: trans.__('Speaking…')
  };

  return (
    <div className="nbi-voice-controls">
      <span className="nbi-voice-status" role="status">
        {phaseText[phase]}
      </span>
      {phase === 'speaking' && !talking && (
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
      {talking && props.walkthroughsApply && (
        <button
          type="button"
          className={`user-input-footer-button${autoAdvance ? ' nbi-voice-active' : ''}`}
          aria-label={autoAdvanceLabel}
          aria-pressed={autoAdvance}
          title={autoAdvanceLabel}
          onClick={handleAutoAdvanceClick}
        >
          <MdFastForward aria-hidden="true" />
        </button>
      )}
      {talking && props.requestInProgress && (
        <button
          type="button"
          className="user-input-footer-button nbi-voice-interject"
          aria-label={interjectLabel}
          title={interjectLabel}
          disabled={!status.stt}
          onClick={() => void handleInterjectClick().catch(fail)}
        >
          <MdPause aria-hidden="true" />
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
