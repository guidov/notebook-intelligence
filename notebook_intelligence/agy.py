"""Agy agent mode: the Antigravity CLI (``agy``) driving the chat panel.

Like Claude mode, the agent loop lives in a CLI subprocess and NBI renders its
events. ``agy`` runs here in print mode with ``--input-format stream-json`` and
``--output-format stream-json``: one JSON line in per user turn, a stream of
``step_update`` events out, and one ``result`` event that ends the turn. The
process stays alive between turns, so it keeps the conversation.

Print mode has no permission channel back to the host: tools run without
per-call approval. Safety comes from ``--mode`` (``plan`` is read-only,
``accept-edits`` and ``auto`` are not) and ``--sandbox``, both set from
``agy_settings``.
"""

import json
import logging
import queue
import subprocess
import threading
import time
from collections import deque
from typing import Optional

from notebook_intelligence import i18n
from notebook_intelligence.api import (
    ChatCommand,
    ChatRequest,
    ChatResponse,
    Host,
    MarkdownData,
    MarkdownPartData,
    ProgressData,
    ToolCallData,
)
from notebook_intelligence.base_chat_participant import BaseChatParticipant
from notebook_intelligence.claude_sessions import assemble_agent_query
from notebook_intelligence.util import (
    ThreadSafeWebSocketConnector,
    get_jupyter_root_dir,
    resolve_agy_cli_path,
    terminate_process_tree,
)

log = logging.getLogger(__name__)

AGY_CHAT_PARTICIPANT_ID = "agy-agent"
AGY_MODES = ("plan", "accept-edits", "auto")
DEFAULT_AGY_MODE = "plan"

_RESPONSE_TIMEOUT = 30 * 60
_POLL = 0.2
_STDERR_TAIL_LINES = 20
_TITLE_MAX_CHARS = 120

_TOOL_KINDS = {
    "view_file": "read",
    "list_dir": "read",
    "grep_search": "read",
    "find_by_name": "read",
    "read_file": "read",
    "read_url_content": "read",
    "search_web": "read",
    "write_to_file": "edit",
    "write_file": "edit",
    "replace_file_content": "edit",
    "multi_replace_file_content": "edit",
    "sed_file": "edit",
    "notebook_edit": "edit",
    "run_command": "execute",
    "send_command_input": "execute",
}

# The tool parameter that best says what a call is doing, in preference order.
_TITLE_PARAMETERS = (
    "CommandLine",
    "AbsolutePath",
    "TargetFile",
    "FilePath",
    "SearchPath",
    "DirectoryPath",
    "Query",
    "Pattern",
    "Url",
)


def agy_mode(settings: dict) -> str:
    mode = settings.get("mode", DEFAULT_AGY_MODE)
    return mode if mode in AGY_MODES else DEFAULT_AGY_MODE


def agy_launch_args(cli_path: str, settings: dict, conversation_id: Optional[str]) -> list[str]:
    """The ``agy`` command line for one long-lived stream-json session."""
    args = [
        cli_path,
        "--print=",
        "--input-format", "stream-json",
        "--output-format", "stream-json",
        "--mode", agy_mode(settings),
    ]
    model = (settings.get("model") or "").strip()
    if model:
        args += ["--model", model]
    if settings.get("sandbox", True):
        args.append("--sandbox")
    if conversation_id:
        args += ["--conversation", conversation_id]
    elif settings.get("continue_conversation", False):
        args.append("--continue")
    return args


def user_turn_line(text: str) -> str:
    return json.dumps({"event": "user", "message": {"content": text}}) + "\n"


def tool_title(tool_name: str, parameters: dict) -> str:
    for key in _TITLE_PARAMETERS:
        value = parameters.get(key)
        if isinstance(value, str) and value:
            detail = value.replace("\n", " ")[:_TITLE_MAX_CHARS]
            return f"{tool_name}: {detail}"
    return tool_name


class TurnTranslator:
    """Maps one turn's agy events onto chat response parts.

    ``handle`` returns True once the turn's ``result`` event has arrived;
    ``error`` is then set if the turn did not succeed.
    """

    def __init__(self, response: ChatResponse):
        self._response = response
        self.conversation_id: Optional[str] = None
        self.error: Optional[str] = None

    def handle(self, event: dict) -> bool:
        kind = event.get("event")
        if kind == "init":
            self.conversation_id = event["init"].get("conversation_id") or self.conversation_id
        elif kind == "step_update":
            self._step(event["step_update"])
        elif kind == "result":
            result = event["result"]
            self.conversation_id = result.get("conversation_id") or self.conversation_id
            if result.get("status") != "SUCCESS":
                self.error = result.get("error") or result.get("status") or "unknown error"
            return True
        return False

    def _step(self, step: dict) -> None:
        step_type = step.get("step_type")
        if step_type == "agent_response":
            text = step.get("text_delta")
            if text:
                # Part data, not MarkdownData: the frontend joins consecutive
                # parts into one block, while MarkdownData starts a paragraph.
                self._response.stream(MarkdownPartData(content=text))
        elif step_type == "tool":
            self._tool(step)

    def _tool(self, step: dict) -> None:
        name = step.get("tool_name", "")
        info = step.get("tool_info") or {}
        trans = i18n.response_bundle(self._response)
        self._response.stream(ToolCallData(
            id=f"{step.get('conversation_id', '')}:{step['step_index']}",
            title=tool_title(name, info.get("parameters") or {}) or trans.__("Tool call"),
            kind=_TOOL_KINDS.get(name, "other"),
            status="completed" if step.get("state") == "DONE" else "in_progress",
        ))


class AgyClient:
    """Owns the ``agy`` subprocess and runs one turn at a time against it."""

    def __init__(self, host: Host):
        self._host = host
        self.websocket_connector: Optional[ThreadSafeWebSocketConnector] = None
        self._proc: Optional[subprocess.Popen] = None
        self._lines: "queue.Queue[Optional[str]]" = queue.Queue()
        self._stderr_tail: deque[str] = deque(maxlen=_STDERR_TAIL_LINES)
        self._conversation_id: Optional[str] = None
        self._turn_lock = threading.Lock()

    @property
    def settings(self) -> dict:
        return self._host.nbi_config.agy_settings

    def _ensure_started(self) -> Optional[str]:
        """Start ``agy`` if it is not running. Returns an error string on failure."""
        if self._proc is not None and self._proc.poll() is None:
            return None
        cli_path = resolve_agy_cli_path()
        if not cli_path:
            return "The agy CLI was not found. Install it or set NBI_AGY_CLI_PATH."
        self._lines = queue.Queue()
        self._stderr_tail.clear()
        self._proc = subprocess.Popen(
            agy_launch_args(cli_path, self.settings, self._conversation_id),
            cwd=get_jupyter_root_dir(),
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            bufsize=1,
        )
        threading.Thread(target=self._pump_stdout, args=(self._proc, self._lines), daemon=True).start()
        threading.Thread(target=self._pump_stderr, args=(self._proc,), daemon=True).start()
        return None

    @staticmethod
    def _pump_stdout(proc: subprocess.Popen, lines: "queue.Queue[Optional[str]]") -> None:
        for line in proc.stdout:
            lines.put(line)
        lines.put(None)

    def _pump_stderr(self, proc: subprocess.Popen) -> None:
        for line in proc.stderr:
            self._stderr_tail.append(line.rstrip())

    def _next_event(self, request: ChatRequest, deadline: float) -> Optional[dict]:
        """The next JSON event, or None on EOF, cancellation or timeout."""
        while time.monotonic() < deadline:
            if request.cancel_token is not None and request.cancel_token.is_cancel_requested:
                return None
            try:
                line = self._lines.get(timeout=_POLL)
            except queue.Empty:
                continue
            if line is None:
                return None
            # agy prints warnings on stdout too; only JSON objects are events.
            if line.lstrip().startswith("{"):
                return json.loads(line)
        return None

    def query(self, request: ChatRequest, response: ChatResponse) -> Optional[str]:
        """Run one turn, streaming into ``response``. Returns an error string or None."""
        if not self._turn_lock.acquire(blocking=False):
            return "Agy is busy with another request"
        try:
            error = self._ensure_started()
            if error:
                return error
            translator = TurnTranslator(response)
            translator.conversation_id = self._conversation_id
            self._proc.stdin.write(user_turn_line(assemble_agent_query(request)))
            self._proc.stdin.flush()
            deadline = time.monotonic() + _RESPONSE_TIMEOUT
            while True:
                event = self._next_event(request, deadline)
                if event is None:
                    return self._stop_unfinished_turn(request)
                finished = translator.handle(event)
                self._conversation_id = translator.conversation_id
                if finished:
                    return translator.error
        finally:
            self._turn_lock.release()

    def _stop_unfinished_turn(self, request: ChatRequest) -> Optional[str]:
        """agy has no interrupt message, so a cancelled or dead turn ends the process.

        The next turn relaunches with ``--conversation`` to keep the history.
        """
        cancelled = request.cancel_token is not None and request.cancel_token.is_cancel_requested
        stderr = "\n".join(self._stderr_tail)
        self.shutdown()
        if cancelled:
            return None
        return stderr or "agy exited before finishing the turn"

    def new_conversation(self) -> None:
        self._conversation_id = None
        self.shutdown()

    def shutdown(self) -> None:
        proc, self._proc = self._proc, None
        if proc is not None:
            terminate_process_tree(proc.pid)


class AgyChatParticipant(BaseChatParticipant):
    """The chat participant for Agy mode."""

    def __init__(self, host: Host):
        super().__init__()
        self._host = host
        self._client = AgyClient(host)

    @property
    def id(self) -> str:
        return AGY_CHAT_PARTICIPANT_ID

    @property
    def name(self) -> str:
        return "Agy"

    @property
    def description(self) -> str:
        return "Antigravity CLI agent"

    @property
    def icon_path(self) -> str:
        return ""

    @property
    def commands(self) -> list[ChatCommand]:
        return []

    @property
    def websocket_connector(self) -> Optional[ThreadSafeWebSocketConnector]:
        return self._client.websocket_connector

    @websocket_connector.setter
    def websocket_connector(self, connector: ThreadSafeWebSocketConnector):
        self._client.websocket_connector = connector

    def restart_client(self) -> None:
        """Drop the subprocess so the next turn relaunches it with current settings."""
        self._client.shutdown()

    def clear_chat_history(self) -> None:
        self._client.new_conversation()

    def chat_prompt(self, model_provider: str, model_name: str) -> str:
        return ""

    async def handle_chat_request(
        self, request: ChatRequest, response: ChatResponse, options: dict = {}
    ) -> None:
        self._current_chat_request = request
        trans = i18n.response_bundle(response)
        try:
            response.stream(ProgressData(trans.__("Thinking…")))
            error = self._client.query(request, response)
            if error:
                response.stream(MarkdownData(content=trans.__("**Agy error:** %1", error)))
        finally:
            response.finish()
