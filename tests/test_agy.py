import json
from unittest.mock import Mock

from notebook_intelligence.agy import (
    TurnTranslator,
    agy_launch_args,
    agy_mode,
    tool_title,
    user_turn_line,
)
from notebook_intelligence.api import MarkdownPartData, ToolCallData



def _step(**fields):
    return {"event": "step_update", "step_update": {"conversation_id": "c1", **fields}}


class TestLaunchArgs:
    def test_defaults_to_plan_mode_in_a_sandbox(self):
        args = agy_launch_args("/bin/agy", {}, None)
        assert args[args.index("--mode") + 1] == "plan"
        assert "--sandbox" in args
        assert "--continue" not in args

    def test_unknown_mode_falls_back_to_plan(self):
        assert agy_mode({"mode": "yolo"}) == "plan"

    def test_model_and_mode_are_passed_through(self):
        args = agy_launch_args("/bin/agy", {"model": " gemini-x ", "mode": "auto", "sandbox": False}, None)
        assert args[args.index("--model") + 1] == "gemini-x"
        assert args[args.index("--mode") + 1] == "auto"
        assert "--sandbox" not in args

    def test_known_conversation_wins_over_continue(self):
        args = agy_launch_args("/bin/agy", {"continue_conversation": True}, "abc")
        assert args[args.index("--conversation") + 1] == "abc"
        assert "--continue" not in args

    def test_continue_without_a_known_conversation(self):
        assert "--continue" in agy_launch_args("/bin/agy", {"continue_conversation": True}, None)


def test_user_turn_line_is_one_json_line():
    line = user_turn_line("hi\nthere")
    assert line.endswith("\n") and line.count("\n") == 1
    assert json.loads(line) == {"event": "user", "message": {"content": "hi\nthere"}}


def test_tool_title_prefers_the_command():
    assert tool_title("run_command", {"CommandLine": "echo test"}) == "run_command: echo test"
    assert tool_title("finish", {}) == "finish"


class TestTurnTranslator:
    def _translator(self):
        response = Mock()
        response.message_id = "m1"
        return TurnTranslator(response), response

    def test_text_deltas_stream_as_markdown_parts(self):
        translator, response = self._translator()
        translator.handle(_step(step_index=1, state="ACTIVE", step_type="agent_response", text_delta="ok"))
        part = response.stream.call_args.args[0]
        assert isinstance(part, MarkdownPartData) and part.content == "ok"

    def test_tool_step_becomes_a_card_that_completes(self):
        translator, response = self._translator()
        info = {"name": "run_command", "parameters": {"CommandLine": "ls"}}
        translator.handle(_step(step_index=2, state="ACTIVE", step_type="tool", tool_name="run_command", tool_info=info))
        translator.handle(_step(step_index=2, state="DONE", step_type="tool", tool_name="run_command", tool_info=info))
        first, second = (c.args[0] for c in response.stream.call_args_list)
        assert isinstance(first, ToolCallData) and first.status == "in_progress"
        assert second.id == first.id and second.status == "completed"
        assert second.kind == "execute" and second.title == "run_command: ls"

    def test_result_ends_the_turn_and_records_the_conversation(self):
        translator, _ = self._translator()
        done = translator.handle({"event": "result", "result": {"conversation_id": "c9", "status": "SUCCESS"}})
        assert done and translator.error is None and translator.conversation_id == "c9"

    def test_failed_result_reports_the_error(self):
        translator, _ = self._translator()
        translator.handle({"event": "result", "result": {"status": "ERROR", "error": "boom"}})
        assert translator.error == "boom"
