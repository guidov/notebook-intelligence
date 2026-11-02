# Copyright (c) Mehmet Bektas <mbektasgh@outlook.com>

"""Local voice for the chat panel, on the same services as claude-agy-voice-engine.

Speech-to-text posts to the whisper-server named in dictate.toml, with the same
form fields dictate.py sends. It skips the voice bridge on :2022 because the
bridge drops ``prompt``, the vocabulary hint dictation accuracy depends on.

Text-to-speech asks the Kokoro bridge for WAV and plays it on this machine with
pw-play. Each file name contains ``voicemode_summary`` because dictate.py runs
``pkill -f voicemode_summary`` when the push-to-talk key goes down, which is what
makes that key interrupt speech here too.

Never write ~/.voicemode/summary_player.pid: dictate.py sends SIGTERM to whatever
PID it finds there, and here that would be the Jupyter server.
"""

import asyncio
import json
import os
import re
import shutil
import sys
import tempfile
import uuid
from dataclasses import dataclass, field
from difflib import SequenceMatcher
from pathlib import Path
from urllib.parse import urlsplit, urlunsplit

import tornado
from jupyter_server.base.handlers import APIHandler
from jupyter_server.utils import url_path_join
from tornado.httpclient import AsyncHTTPClient, HTTPRequest

from notebook_intelligence.math_speech import mark_spoken_math, restore_spoken_math

if sys.version_info >= (3, 11):
    import tomllib
else:
    import tomli as tomllib

DICTATE_CONFIG_ENV = "NBI_VOICE_DICTATE_CONFIG"
VOICEMODE_ENV_ENV = "NBI_VOICE_VOICEMODE_ENV"
DEFAULT_DICTATE_CONFIG = "~/intel-speech-to-text/dictate.toml"
DEFAULT_VOICEMODE_ENV = "~/.voicemode/voicemode.env"

SPEECH_FILE_MARKER = "voicemode_summary_nbi"
PLAYER = "pw-play"

MAX_AUDIO_BYTES = 32 * 1024 * 1024
MAX_SPEECH_CHARS = 40_000
SPEECH_CHUNK_CHARS = 300
PROBE_TIMEOUT_SECONDS = 2.0
SYNTHESIS_TIMEOUT_SECONDS = 60.0

# What whisper says for noise when no prompt is steering it, lowercased without
# punctuation. Saying exactly one of these in a hands-free turn is taken as silence.
NO_SPEECH_PHRASES = {"you", "thank you", "thanks", "thank you very much", "thanks for watching", "thank you for watching", "bye"}

MIN_PASS_AGREEMENT = 0.6

OUTCOME_FINISHED = "finished"
OUTCOME_INTERRUPTED = "interrupted"


class VoiceError(Exception):
    """A voice service is misconfigured or failed; the message is shown to the user."""


@dataclass(frozen=True)
class PronunciationRule:
    pattern: re.Pattern
    replacement: str


@dataclass(frozen=True)
class VoiceSettings:
    whisper_url: str
    whisper_fields: dict = field(default_factory=dict)
    whisper_timeout: float = 120.0
    tts_base_url: str = ""
    voice: str = ""
    speed: float = 1.0
    pronunciations: tuple = ()


def _read_env_file(path: Path) -> dict:
    """Parse KEY=value and KEY="possibly multi-line value" assignments."""
    assignments = re.finditer(
        r'^([A-Za-z_][A-Za-z0-9_]*)=(?:"([^"]*)"|(.*))$',
        path.read_text(encoding="utf-8"),
        re.MULTILINE,
    )
    return {m.group(1): m.group(2) if m.group(2) is not None else m.group(3).strip() for m in assignments}


def _parse_pronunciations(raw: str) -> tuple:
    """VoiceMode rules read ``TTS <regex> <replacement> # comment``; STT rules are skipped."""
    rules = []
    for line in raw.splitlines():
        match = re.match(r"\s*TTS\s+(\S+)\s+(.+?)(?:\s+#.*)?$", line)
        if match:
            rules.append(PronunciationRule(re.compile(match.group(1)), match.group(2).strip()))
    return tuple(rules)


def load_settings() -> VoiceSettings:
    dictate_path = Path(os.environ.get(DICTATE_CONFIG_ENV, DEFAULT_DICTATE_CONFIG)).expanduser()
    env_path = Path(os.environ.get(VOICEMODE_ENV_ENV, DEFAULT_VOICEMODE_ENV)).expanduser()
    for path in (dictate_path, env_path):
        if not path.is_file():
            raise VoiceError(f"Voice configuration not found: {path}")

    with open(dictate_path, "rb") as handle:
        dictate = tomllib.load(handle)
    env = _read_env_file(env_path)

    server = dictate.get("server", {})
    tts_urls = env.get("VOICEMODE_TTS_BASE_URLS", "")
    voices = env.get("VOICEMODE_VOICES", "")
    if not server.get("url"):
        raise VoiceError(f"{dictate_path} does not set [server] url")
    if not tts_urls or not voices:
        raise VoiceError(f"{env_path} must set VOICEMODE_TTS_BASE_URLS and VOICEMODE_VOICES")

    return VoiceSettings(
        whisper_url=server["url"],
        whisper_fields=_whisper_fields(dictate.get("transcribe", {})),
        whisper_timeout=float(server.get("timeout", 120.0)),
        tts_base_url=tts_urls.split(",")[0].strip().rstrip("/"),
        voice=voices.split(",")[0].strip(),
        speed=float(env.get("VOICEMODE_TTS_SPEED", "1.0")),
        pronunciations=_parse_pronunciations(env.get("VOICEMODE_PRONOUNCE", "")),
    )


def _whisper_fields(transcribe: dict) -> dict:
    """The form fields dictate.py's Transcriber sends, built from the same config."""
    fields = {"response_format": "json", "temperature": "0.0", "no_timestamps": "true"}
    if transcribe.get("language"):
        fields["language"] = transcribe["language"]
    if int(transcribe.get("beam_size", 0)) > 0:
        fields["beam_size"] = str(transcribe["beam_size"])
    prompt = " ".join(transcribe.get("prompt", "").split())
    if prompt:
        fields["prompt"] = prompt
        if transcribe.get("carry_initial_prompt"):
            fields["carry_initial_prompt"] = "true"
    return fields


def clean_for_speech(markdown: str, pronunciations: tuple = ()) -> str:
    """Reduce a chat reply to what is worth saying aloud.

    Code, tables and images are dropped outright: they are on screen, and
    nothing good comes of reading them out symbol by symbol. Maths is spoken.
    """
    text = re.sub(r"```[\s\S]*?```", "", markdown)
    # Set aside before the markdown rules below, which would mangle a formula
    # (its underscores, asterisks and angle brackets read as emphasis and tags).
    text, spoken_math = mark_spoken_math(text)
    text = re.sub(r"!\[[^\]]*\]\([^)]*\)", "", text)
    text = re.sub(r"\[([^\]]*)\]\([^)]*\)", r"\1", text)
    text = re.sub(r"(?:https?|file)://\S+", "", text)
    text = re.sub(r"`([^`]+)`", r"\1", text)
    text = re.sub(r"^\s*\|.*$", "", text, flags=re.MULTILINE)
    text = re.sub(r"^\s*(?:-{3,}|\*{3,}|_{3,})\s*$", "", text, flags=re.MULTILINE)
    text = re.sub(r"^\s*#{1,6}\s+", "", text, flags=re.MULTILINE)
    text = re.sub(r"^\s*>\s?", "", text, flags=re.MULTILINE)
    text = re.sub(r"^\s*(?:[-*+]|\d+\.)\s+", "", text, flags=re.MULTILINE)
    text = re.sub(r"\*\*([^*]+)\*\*|__([^_]+)__", lambda m: m.group(1) or m.group(2), text)
    text = re.sub(r"\*([^*\n]+)\*", r"\1", text)
    text = re.sub(r"<[^>]+>", "", text)
    text = restore_spoken_math(text, spoken_math)
    for rule in pronunciations:
        text = rule.pattern.sub(rule.replacement, text)
    text = re.sub(r"[ \t]*\n[ \t]*", "\n", text)
    text = re.sub(r"\n{2,}", "\n", text)
    text = re.sub(r"[ \t]+", " ", text)
    return text.strip()


def split_speech_chunks(text: str, max_chars: int = SPEECH_CHUNK_CHARS) -> list:
    """Split on sentence ends so the first audio arrives after one sentence, not the whole reply."""
    chunks = []
    current = ""
    for sentence in re.split(r"(?<=[.!?:;])\s+|\n+", text):
        sentence = sentence.strip()
        if not sentence:
            continue
        if current and len(current) + len(sentence) + 1 > max_chars:
            chunks.append(current)
            current = sentence
        else:
            current = f"{current} {sentence}".strip()
    if current:
        chunks.append(current)
    return chunks


def clean_transcript(text: str) -> str:
    """Empty when whisper heard no speech: it describes the audio, as in [BLANK_AUDIO]
    or (wind blowing), or falls back on stock phrases and bare punctuation."""
    text = text.strip()
    if re.fullmatch(r"(?:\[[^\]]*\]|\([^)]*\)|\s)*", text):
        return ""
    words = re.sub(r"[^a-z ]", "", text.lower()).strip()
    return "" if not words or words in NO_SPEECH_PHRASES else text


def _multipart(fields: dict, audio: bytes) -> tuple:
    boundary = uuid.uuid4().hex
    parts = [
        f'--{boundary}\r\nContent-Disposition: form-data; name="{name}"\r\n\r\n{value}\r\n'.encode()
        for name, value in fields.items()
    ]
    parts.append(
        f'--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="audio.wav"\r\n'
        "Content-Type: audio/wav\r\n\r\n".encode()
    )
    parts.extend((audio, f"\r\n--{boundary}--\r\n".encode()))
    return boundary, b"".join(parts)


async def transcribe(settings: VoiceSettings, audio: bytes) -> str:
    """Whisper's vocabulary prompt makes it quote the prompt back when given only
    noise, and no_speech_prob stays near zero when it does. So the prompted text,
    the accurate one, counts only if a pass without the prompt heard much the same.
    The prompt corrects spelling and terms; it does not change what was said."""
    fields = settings.whisper_fields
    unprompted = {k: v for k, v in fields.items() if k not in ("prompt", "carry_initial_prompt")}
    heard = clean_transcript(await _whisper(settings, unprompted, audio))
    if not heard:
        return ""
    if unprompted == fields:
        return heard
    text = clean_transcript(await _whisper(settings, fields, audio))
    return text if _same_speech(heard, text) else ""


def _same_speech(first: str, second: str) -> bool:
    letters = lambda text: re.sub(r"[^a-z0-9]", "", text.lower())
    return SequenceMatcher(None, letters(first), letters(second)).ratio() >= MIN_PASS_AGREEMENT


async def _whisper(settings: VoiceSettings, fields: dict, audio: bytes) -> str:
    boundary, body = _multipart(fields, audio)
    response = await AsyncHTTPClient().fetch(
        HTTPRequest(
            settings.whisper_url,
            method="POST",
            headers={"Content-Type": f"multipart/form-data; boundary={boundary}"},
            body=body,
            request_timeout=settings.whisper_timeout,
        ),
        raise_error=False,
    )
    if response.code != 200:
        raise VoiceError(f"Whisper at {settings.whisper_url} answered {response.code}")
    return json.loads(response.body).get("text", "")


async def synthesize(settings: VoiceSettings, text: str) -> bytes:
    url = f"{settings.tts_base_url}/audio/speech"
    response = await AsyncHTTPClient().fetch(
        HTTPRequest(
            url,
            method="POST",
            headers={"Content-Type": "application/json"},
            body=json.dumps(
                {
                    "input": text,
                    "voice": settings.voice,
                    "speed": settings.speed,
                    "response_format": "wav",
                }
            ),
            request_timeout=SYNTHESIS_TIMEOUT_SECONDS,
        ),
        raise_error=False,
    )
    if response.code != 200:
        raise VoiceError(f"Kokoro at {url} answered {response.code}")
    return response.body


async def _responds(url: str) -> bool:
    response = await AsyncHTTPClient().fetch(url, request_timeout=PROBE_TIMEOUT_SECONDS, raise_error=False)
    return response.code == 200


def _service_root(url: str) -> str:
    parts = urlsplit(url)
    return urlunsplit((parts.scheme, parts.netloc, "/", "", ""))


async def voice_status(settings: VoiceSettings) -> dict:
    stt, tts = await asyncio.gather(
        _responds(_service_root(settings.whisper_url)),
        _responds(f"{_service_root(settings.tts_base_url)}health"),
    )
    playback = shutil.which(PLAYER) is not None
    unavailable = [
        name
        for name, ok in (
            (f"whisper-server at {settings.whisper_url}", stt),
            (f"Kokoro at {settings.tts_base_url}", tts),
            (PLAYER, playback),
        )
        if not ok
    ]
    return {"stt": stt, "tts": tts and playback, "voice": settings.voice, "unavailable": unavailable}


def _player_env() -> dict:
    """pw-play finds PipeWire through XDG_RUNTIME_DIR, which a Jupyter server run
    as a system service does not have; without it pw-play fails with "Host is down"."""
    return {**os.environ, "XDG_RUNTIME_DIR": os.environ.get("XDG_RUNTIME_DIR") or f"/run/user/{os.getuid()}"}


class SpeechPlayer:
    """Plays one reply at a time; a new reply or stop() ends the one in progress."""

    def __init__(self):
        self._generation = 0
        self._process = None

    def stop(self) -> None:
        self._generation += 1
        if self._process is not None and self._process.returncode is None:
            self._process.terminate()

    async def speak(self, settings: VoiceSettings, text: str) -> str:
        self.stop()
        generation = self._generation
        chunks = split_speech_chunks(clean_for_speech(text, settings.pronunciations))
        pending = None
        try:
            with tempfile.TemporaryDirectory(prefix="nbi-voice-") as directory:
                for index, chunk in enumerate(chunks):
                    audio = await (pending or asyncio.ensure_future(synthesize(settings, chunk)))
                    if generation != self._generation:
                        return OUTCOME_INTERRUPTED
                    path = os.path.join(directory, f"{SPEECH_FILE_MARKER}_{index}.wav")
                    Path(path).write_bytes(audio)
                    # Synthesize the next chunk during this one's playback so there
                    # is no audible gap between them.
                    pending = (
                        asyncio.ensure_future(synthesize(settings, chunks[index + 1]))
                        if index + 1 < len(chunks)
                        else None
                    )
                    if not await self._play(path, generation):
                        return OUTCOME_INTERRUPTED
        finally:
            if pending is not None:
                pending.cancel()
        return OUTCOME_FINISHED

    async def _play(self, path: str, generation: int) -> bool:
        """True when the file played to the end, False when something interrupted it."""
        self._process = await asyncio.create_subprocess_exec(
            PLAYER,
            path,
            stdout=asyncio.subprocess.DEVNULL,
            stderr=asyncio.subprocess.PIPE,
            env=_player_env(),
        )
        if generation != self._generation:
            self._process.terminate()
        _, stderr = await self._process.communicate()
        # pw-play exits 1 and says nothing when terminated, which is how the
        # push-to-talk key's pkill looks from here. Anything on stderr is a real failure.
        if self._process.returncode != 0 and stderr.strip():
            raise VoiceError(f"{PLAYER} failed: {stderr.decode(errors='replace').strip()}")
        return self._process.returncode == 0 and generation == self._generation


_player = SpeechPlayer()


def _settings_or_error() -> VoiceSettings:
    try:
        return load_settings()
    except VoiceError as error:
        raise tornado.web.HTTPError(503, str(error)) from error


class VoiceStatusHandler(APIHandler):
    @tornado.web.authenticated
    async def get(self):
        try:
            settings = load_settings()
        except VoiceError as error:
            self.finish({"stt": False, "tts": False, "voice": "", "unavailable": [str(error)]})
            return
        self.finish(await voice_status(settings))


class VoiceTranscribeHandler(APIHandler):
    @tornado.web.authenticated
    async def post(self):
        audio = self.request.body
        if len(audio) > MAX_AUDIO_BYTES:
            raise tornado.web.HTTPError(413, "Recording is too long to transcribe")
        if audio[:4] != b"RIFF" or audio[8:12] != b"WAVE":
            raise tornado.web.HTTPError(400, "Expected a WAV recording")
        try:
            text = await transcribe(_settings_or_error(), audio)
        except VoiceError as error:
            raise tornado.web.HTTPError(502, str(error)) from error
        self.finish({"text": text})


class VoiceSpeakHandler(APIHandler):
    """Answers when speech has ended, so a hands-free client knows when to listen again."""

    @tornado.web.authenticated
    async def post(self):
        text = self.get_json_body().get("text", "")
        if not isinstance(text, str) or len(text) > MAX_SPEECH_CHARS:
            raise tornado.web.HTTPError(400, f"text must be a string of at most {MAX_SPEECH_CHARS} characters")
        self._speaking = True
        try:
            outcome = await _player.speak(_settings_or_error(), text)
        except VoiceError as error:
            raise tornado.web.HTTPError(502, str(error)) from error
        finally:
            self._speaking = False
        self.finish({"outcome": outcome})

    def on_connection_close(self):
        # A closed or reloaded tab has no Stop button left to press.
        if getattr(self, "_speaking", False):
            _player.stop()
        super().on_connection_close()


class VoiceStopHandler(APIHandler):
    @tornado.web.authenticated
    async def post(self):
        _player.stop()
        self.finish({})


def voice_handlers(base_url: str) -> list:
    def route(name: str) -> str:
        return url_path_join(base_url, "notebook-intelligence", "voice", name)

    return [
        (route("status"), VoiceStatusHandler),
        (route("transcribe"), VoiceTranscribeHandler),
        (route("speak"), VoiceSpeakHandler),
        (route("stop"), VoiceStopHandler),
    ]
