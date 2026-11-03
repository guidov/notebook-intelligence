# Copyright (c) Mehmet Bektas <mbektasgh@outlook.com>

import asyncio
import json
import re
from unittest.mock import AsyncMock, patch

import pytest
import tornado.web
from tornado.testing import AsyncHTTPTestCase

from notebook_intelligence import voice


DICTATE_TOML = '''
[server]
url = "http://127.0.0.1:8910/inference"
timeout = 30.0

[transcribe]
language = "en"
beam_size = 0
prompt = """
Run git commit
then push.
"""
'''

VOICEMODE_ENV = '''
# comment
VOICEMODE_TTS_BASE_URLS=http://127.0.0.1:8880/v1
VOICEMODE_VOICES=af_sky,af_bella
VOICEMODE_TTS_SPEED=1.2
VOICEMODE_PRONOUNCE="
TTS \\bJSON\\b jason # JSON as jason
TTS \\bAPI\\b A P I # letters
STT \\bjason\\b JSON
"
'''


@pytest.fixture
def config_files(tmp_path, monkeypatch):
    dictate = tmp_path / "dictate.toml"
    env = tmp_path / "voicemode.env"
    dictate.write_text(DICTATE_TOML)
    env.write_text(VOICEMODE_ENV)
    monkeypatch.setenv(voice.DICTATE_CONFIG_ENV, str(dictate))
    monkeypatch.setenv(voice.VOICEMODE_ENV_ENV, str(env))
    return dictate, env


class TestLoadSettings:
    def test_reads_the_dictate_and_voicemode_configuration(self, config_files):
        settings = voice.load_settings()
        assert settings.whisper_url == "http://127.0.0.1:8910/inference"
        assert settings.whisper_timeout == 30.0
        assert settings.tts_base_url == "http://127.0.0.1:8880/v1"
        assert settings.voice == "af_sky"
        assert settings.speed == 1.2

    def test_sends_whisper_the_fields_dictate_sends(self, config_files):
        fields = voice.load_settings().whisper_fields
        assert fields == {
            "response_format": "json",
            "temperature": "0.0",
            "no_timestamps": "true",
            "language": "en",
            "prompt": "Run git commit then push.",
        }

    def test_keeps_only_tts_pronunciation_rules(self, config_files):
        rules = voice.load_settings().pronunciations
        assert [rule.replacement for rule in rules] == ["jason", "A P I"]

    def test_missing_file_is_named_in_the_error(self, config_files):
        config_files[0].unlink()
        with pytest.raises(voice.VoiceError, match="dictate.toml"):
            voice.load_settings()

    def test_missing_tts_url_is_an_error(self, config_files):
        config_files[1].write_text("VOICEMODE_VOICES=af_sky\n")
        with pytest.raises(voice.VoiceError, match="VOICEMODE_TTS_BASE_URLS"):
            voice.load_settings()


class TestCleanForSpeech:
    @pytest.mark.parametrize(
        "markdown,spoken",
        [
            ("Before\n```python\nprint(1)\n```\nafter", "Before\nafter"),
            ("Use `git push` now", "Use git push now"),
            ("See [the docs](https://x.dev/a) here", "See the docs here"),
            ("![plot](/tmp/a.png)Done", "Done"),
            ("# Title\n- one\n1. two", "Title\none\ntwo"),
            ("**bold** and *italic* and __under__", "bold and italic and under"),
            ("Form:\n$$x = \\frac{a}{b}$$\nend", "Form:\nx equals ay over b\nend"),
            ("Form: \\[x\\] end", "Form:\nx\nend"),
            ("Solve $ax^2 + b$ first", "Solve ax squared plus b first"),
            ("Solve \\(x_1\\) first", "Solve x sub 1 first"),
            ("It costs $5 and $6 today", "It costs $5 and $6 today"),
            ("Set `$HOME` then $n$", "Set $HOME then n"),
            ("**Bound** $a_i < b_i$ and *so* $c > d$", "Bound ay sub i < b sub i and so c > d"),
            ("| a | b |\n|---|---|\n| 1 | 2 |\nAfter", "After"),
            ("> quoted", "quoted"),
            ("One\n---\nTwo", "One\nTwo"),
            ("Open https://x.dev now", "Open now"),
        ],
    )
    def test_keeps_only_what_is_worth_saying(self, markdown, spoken):
        assert voice.clean_for_speech(markdown) == spoken

    def test_applies_pronunciations(self):
        rule = voice.PronunciationRule(re.compile(r"\bJSON\b"), "jason")
        assert voice.clean_for_speech("Parse the JSON", (rule,)) == "Parse the jason"


class TestSplitSpeechChunks:
    def test_short_text_is_one_chunk(self):
        assert voice.split_speech_chunks("One. Two.") == ["One. Two."]

    def test_splits_between_sentences_at_the_limit(self):
        chunks = voice.split_speech_chunks("Aaaa aaaa. Bbbb bbbb. Cccc cccc.", max_chars=12)
        assert chunks == ["Aaaa aaaa.", "Bbbb bbbb.", "Cccc cccc."]

    def test_empty_text_has_no_chunks(self):
        assert voice.split_speech_chunks("  \n ") == []


class TestCleanTranscript:
    @pytest.mark.parametrize("described", ["[BLANK_AUDIO]", "(wind blowing)", " [Music] (silence) ", ""])
    def test_descriptions_of_audio_are_not_speech(self, described):
        assert voice.clean_transcript(described) == ""

    @pytest.mark.parametrize("stock", ["you", "Thank you.", "Thanks for watching!", ".", " ... "])
    def test_what_whisper_says_for_noise_is_not_speech(self, stock):
        assert voice.clean_transcript(stock) == ""

    def test_a_short_real_answer_is_kept(self):
        assert voice.clean_transcript("Why?") == "Why?"

    def test_speech_is_kept(self):
        assert voice.clean_transcript(" Run the [first] test. ") == "Run the [first] test."


def _settings():
    return voice.VoiceSettings(
        whisper_url="http://w/inference", tts_base_url="http://t/v1", voice="af_sky"
    )


class TestVoiceHandlers(AsyncHTTPTestCase):
    WAV = b"RIFF\x00\x00\x00\x00WAVEfmt "

    def setUp(self):
        async def no_prepare(_handler):
            return None

        self._patches = [
            patch.object(voice.APIHandler, "prepare", no_prepare),
            patch.object(voice.APIHandler, "get_current_user", lambda _handler: {"name": "test"}),
            patch.object(voice, "load_settings", _settings),
        ]
        for active in self._patches:
            active.start()
        super().setUp()

    def tearDown(self):
        super().tearDown()
        for active in self._patches:
            active.stop()

    def get_app(self):
        return tornado.web.Application(voice.voice_handlers("/"), base_url="/")

    def _post(self, name, body):
        return self.fetch(f"/notebook-intelligence/voice/{name}", method="POST", body=body)

    def test_transcribe_rejects_what_is_not_a_wav(self):
        response = self._post("transcribe", b"not audio at all")
        assert response.code == 400
        assert "Expected a WAV" in json.loads(response.body)["message"]

    def test_transcribe_rejects_an_oversized_recording(self):
        with patch.object(voice, "MAX_AUDIO_BYTES", 4):
            assert self._post("transcribe", self.WAV).code == 413

    def test_transcribe_returns_the_text(self):
        with patch.object(voice, "transcribe", AsyncMock(return_value="hello")) as mock:
            response = self._post("transcribe", self.WAV)
        assert json.loads(response.body) == {"text": "hello"}
        assert mock.await_args.args[1] == self.WAV

    def test_whisper_failure_is_a_bad_gateway_with_the_reason(self):
        failure = AsyncMock(side_effect=voice.VoiceError("Whisper answered 500"))
        with patch.object(voice, "transcribe", failure):
            response = self._post("transcribe", self.WAV)
        assert response.code == 502
        assert json.loads(response.body)["message"] == "Whisper answered 500"

    def test_missing_configuration_is_unavailable_with_the_reason(self):
        missing = patch.object(voice, "load_settings", side_effect=voice.VoiceError("no config"))
        with missing:
            response = self._post("transcribe", self.WAV)
        assert response.code == 503
        assert json.loads(response.body)["message"] == "no config"

    def test_status_reports_missing_configuration_as_data(self):
        with patch.object(voice, "load_settings", side_effect=voice.VoiceError("no config")):
            response = self.fetch("/notebook-intelligence/voice/status")
        assert response.code == 200
        assert json.loads(response.body)["unavailable"] == ["no config"]

    def test_speech_is_cleaned_into_what_is_said(self):
        text = "First sentence here. Second one follows.\n```\ncode\n```"
        response = self._post("speech", json.dumps({"text": text}))
        assert json.loads(response.body) == {"chunks": ["First sentence here. Second one follows."]}

    def test_a_long_reply_is_split_between_sentences(self):
        sentence = "This sentence is long enough to fill a chunk on its own terms."
        response = self._post("speech", json.dumps({"text": " ".join([sentence] * 12)}))
        chunks = json.loads(response.body)["chunks"]
        assert len(chunks) > 1
        assert all(chunk.endswith(".") for chunk in chunks)

    def test_speech_rejects_oversized_text(self):
        with patch.object(voice, "MAX_SPEECH_CHARS", 3):
            assert self._post("speech", json.dumps({"text": "Hello."})).code == 400

    def test_synthesize_answers_with_the_audio(self):
        with patch.object(voice, "synthesize", AsyncMock(return_value=self.WAV)) as mock:
            response = self._post("synthesize", json.dumps({"text": "Hello."}))
        assert response.code == 200
        assert response.headers["Content-Type"] == "audio/wav"
        assert response.body == self.WAV
        assert mock.await_args.args[1] == "Hello."

    def test_synthesize_failure_is_a_bad_gateway_with_the_reason(self):
        failure = AsyncMock(side_effect=voice.VoiceError("Kokoro answered 500"))
        with patch.object(voice, "synthesize", failure):
            response = self._post("synthesize", json.dumps({"text": "Hello."}))
        assert response.code == 502
        assert json.loads(response.body)["message"] == "Kokoro answered 500"

    def test_synthesize_rejects_oversized_text(self):
        with patch.object(voice, "MAX_SPEECH_CHARS", 3):
            assert self._post("synthesize", json.dumps({"text": "Hello."})).code == 400


def test_multipart_carries_the_fields_and_the_audio():
    boundary, body = voice._multipart({"language": "en"}, b"RIFFdata")
    assert f"--{boundary}".encode() in body
    assert b'name="language"\r\n\r\nen\r\n' in body
    assert b'filename="audio.wav"' in body
    assert b"RIFFdata" in body
    assert body.endswith(f"--{boundary}--\r\n".encode())


def test_transcribe_reads_whisper_json_and_drops_descriptions():
    response = type("R", (), {"code": 200, "body": json.dumps({"text": " [BLANK_AUDIO] "})})
    client = type("C", (), {"fetch": AsyncMock(return_value=response)})
    with patch.object(voice, "AsyncHTTPClient", return_value=client):
        assert asyncio.run(voice.transcribe(_settings(), b"RIFF")) == ""


def _whisper_replies(*texts):
    replies = [type("R", (), {"code": 200, "body": json.dumps({"text": t})}) for t in texts]
    fetch = AsyncMock(side_effect=replies)
    return patch.object(voice, "AsyncHTTPClient", return_value=type("C", (), {"fetch": fetch})), fetch


def _prompted_settings():
    return voice.VoiceSettings(
        whisper_url="http://w/inference",
        whisper_fields={"language": "en", "prompt": "The CI test fails."},
    )


def test_noise_that_only_the_prompted_pass_would_fill_in_is_silence():
    client, fetch = _whisper_replies(".")
    with client:
        assert asyncio.run(voice.transcribe(_prompted_settings(), b"RIFF")) == ""
    assert fetch.await_count == 1
    assert b"The CI test" not in fetch.await_args.args[0].body


def test_a_phantom_that_quotes_the_prompt_is_silence():
    client, _ = _whisper_replies("Oh, oh, oh.", "The CI test fails on the screen.")
    with client:
        assert asyncio.run(voice.transcribe(_prompted_settings(), b"RIFF")) == ""


def test_real_speech_gets_the_accurate_prompted_text():
    client, fetch = _whisper_replies("the C I test", "the CI test")
    with client:
        assert asyncio.run(voice.transcribe(_prompted_settings(), b"RIFF")) == "the CI test"
    assert b"The CI test fails." in fetch.await_args_list[1].args[0].body


def test_whisper_failure_names_the_service():
    response = type("R", (), {"code": 500, "body": b""})
    client = type("C", (), {"fetch": AsyncMock(return_value=response)})
    with patch.object(voice, "AsyncHTTPClient", return_value=client):
        with pytest.raises(voice.VoiceError, match="http://w/inference answered 500"):
            asyncio.run(voice.transcribe(_settings(), b"RIFF"))


def test_status_reports_each_service_that_is_down():
    async def responds(url):
        return "8910" not in url

    settings = voice.VoiceSettings(
        whisper_url="http://127.0.0.1:8910/inference",
        tts_base_url="http://127.0.0.1:8880/v1",
        voice="af_sky",
    )
    with patch.object(voice, "_responds", responds):
        status = asyncio.run(voice.voice_status(settings))
    assert status["stt"] is False
    assert status["tts"] is True
    assert status["unavailable"] == ["whisper-server at http://127.0.0.1:8910/inference"]
