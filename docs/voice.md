# Local voice

The chat footer can dictate into the prompt, read replies aloud, and hold a hands-free conversation. It runs on the services of [claude-agy-voice-engine](https://github.com/guidov/claude-agy-voice-engine) and works with any chat model, because audio is handled before the prompt is sent and after the reply arrives. Speech never goes to the model provider.

## Controls

| Button     | What it does                                                                                                                     |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------- |
| Microphone | Click to start dictating, click again to stop. The text lands at the cursor for you to edit and send.                            |
| Speaker    | Reads what the agent says aloud. Remembered per browser.                                                                         |
| Talk       | Hands-free: it listens until you stop speaking, sends what you said, speaks the reply, and listens again. Click again to end it. |
| Stop       | Appears while speech is playing, and stops it.                                                                                   |

Only what the agent says to you is read, as it says it: each sentence of narration between tool calls, then its final reply. Tool calls, their parameters and reasoning stay silent. Code blocks, tables, images, links' URLs and display math are skipped, since they are on screen; inline math is read as "the expression".

Speech never cuts itself off and never falls behind: a cell does not run until what the agent has said about it has finished playing. Interrupting speech silences the rest of that turn.

## Walkthroughs

Give the agent a problem that takes several steps and it works through them one turn at a time. It adds a Plan cell, then for each step explains it, adds a markdown cell and a code cell, runs the cell, and says what came of it.

Between steps you can ask a question or ask for a change, and it stays on that step until it has dealt with it.

- **In Talk mode it moves on by itself.** After each step it listens for three seconds. If you say nothing it continues, and if you speak it answers you. Interrupting its speech also waits for you rather than moving on. The fast-forward button that appears in Talk mode turns this off, so it waits for you after every step; the choice is remembered per browser.
- **In typed chat it waits.** Ask it to continue when you are ready.

## What it uses

| Path      | Service                                                                                                                          |
| --------- | -------------------------------------------------------------------------------------------------------------------------------- |
| Listening | The browser captures 16 kHz audio and NBI posts it to the `whisper-server` in `dictate.toml`, with the fields `dictate.py` sends |
| Speech    | The TTS bridge in `voicemode.env` (BlueTTS on CPU) synthesizes WAV, and the browser plays it                                     |

NBI goes to `whisper-server` directly rather than through the bridge on `:2022`, because the bridge drops `prompt`, the vocabulary hint in `dictate.toml`.

Speech plays in the browser, so it comes out of the speakers of whichever machine you are using, however far away the Jupyter server is. The server cleans a reply into sentences and synthesizes each one; the browser fetches the next while the current one plays. Whisper and BlueTTS only need to be reachable from the Jupyter server, so they can run in the cloud next to it. The voice, speed and pronunciation rules come from `VOICEMODE_VOICES`, `VOICEMODE_TTS_SPEED` and `VOICEMODE_PRONOUNCE`.

| Setting                    | Default                               |
| -------------------------- | ------------------------------------- |
| `NBI_VOICE_DICTATE_CONFIG` | `~/intel-speech-to-text/dictate.toml` |
| `NBI_VOICE_VOICEMODE_ENV`  | `~/.voicemode/voicemode.env`          |

A dimmed microphone means a service is unreachable. Its tooltip names which one, and clicking it checks again.

Walkthroughs happen in Code mode. In Discuss, Talk is a spoken conversation that can see the notebook and cannot change it.

## Keeping the conversation

Ask the agent to add the conversation to the notebook, or use the notebook button at the top of the chat, and a markdown cell with the transcript goes at the end. It holds what you both said, without tool calls, reasoning or the prompts auto-advance sends. Each use adds a new cell, and it covers the chat as it stands in the panel, which a page reload or new chat clears.

Two buttons at the top of the chat clear different things, and neither can be undone:

- **Clear the chat panel** empties the screen. The assistant still remembers the conversation, and a running turn carries on and stays visible, walkthrough included. A later transcript only covers what is still on screen, so save one first if you want it.
- **Clear the assistant's memory** makes it forget the conversation, and leaves the chat on screen with a line marking the point. It also stops a running turn, speech and any pending auto-advance. It does not touch the notebook, whose cells still reach the model every turn.

Typing `/clear` does both.

## Silence

Whisper does not return nothing for silence. Given the vocabulary prompt it quotes the prompt back ("the CI test fails on the screen"), with `no_speech_prob` near zero. So each recording goes to Whisper twice, first without the prompt and then with it. The prompted text is used only if the first pass heard much the same; otherwise it counts as silence. The first pass also discards stock phrases Whisper produces for noise, so saying only "thank you" counts as silence too. This adds a second Whisper pass to everything you say.

Speech also has to stand out from the room: the detector tracks the background level, so a steady fan does not count as talking.

## With `dictate.py`

The push-to-talk key keeps working as before, since the chat prompt is a text field like any other. It no longer interrupts speech, which plays in the browser; use the Stop button. In a hands-free conversation, if you hold the key to answer, both `dictate.py` and the panel hear you and the text may arrive twice. Use one or the other within a conversation.

## Limits

- **Microphone access needs a secure context.** `localhost` and HTTPS qualify; plain HTTP to another host does not, and the browser offers no microphone.
- **Firefox** refuses to connect a microphone to a 16 kHz audio graph. Use a Chromium browser.
- **Claude mode speaks twice** if your Claude Code `Stop` hook runs `voicemode-speak-summary`, as `claude-agy-voice-engine` installs it. Leave Read aloud off in Claude mode, or turn off the "user" setting source.
- **Interruption by noise.** Hands-free listening ends on about a second of quiet, by level alone. It has no echo handling for speech from other sources, and a noisy room can keep it listening.
