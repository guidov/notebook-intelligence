"""Agy agent mode: the Antigravity CLI (``agy``) driving the chat panel.

``agy acp`` is an Agent Client Protocol server, so this reuses NBI's ACP client
and overrides only what differs from a Codex-style adapter:

- ``agy`` holds its own Google sign-in, so NBI never authenticates it.
- Its tools run in the process's working directory, ignoring the session's
  ``cwd``, so it is launched in the Jupyter root rather than outside it.
- It runs every tool without asking (``--dangerously-skip-permissions``). ACP
  exposes no plan or accept-edits modes; ``--sandbox`` is the only restraint.
- The Jupyter UI tools reach it per session through ``mcp_ui_proxy``, so the
  user's global ``agy`` config is left alone.

Unlike ACP mode, this is not behind the ``acp_mode`` admin policy.
"""

import base64
import logging
import os
import sys
from typing import Optional

from acp import schema

from notebook_intelligence import mcp_ui_proxy
from notebook_intelligence.acp_agent import AcpAgentChatParticipant, AcpAgentClient
from notebook_intelligence.acp_registry import AcpAgentSpec
from notebook_intelligence.api import ChatRequest, ChatResponse
from notebook_intelligence.claude import (
    build_claude_system_prompt,
    get_ui_tools_secret,
    set_current_request,
    set_current_response,
)
from notebook_intelligence.util import get_jupyter_root_dir, resolve_agy_cli_path, resolve_remote_control_tag

log = logging.getLogger(__name__)

AGY_CHAT_PARTICIPANT_ID = "agy-agent"

# Gemini's four-point star in its blue-to-pink gradient, drawn as an <img> in the
# chat, so the colours are fixed rather than inherited.
_AGY_ICON_SVG = (
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="24" height="24">'
    '<defs><linearGradient id="g" x1="0" y1="24" x2="24" y2="0" gradientUnits="userSpaceOnUse">'
    '<stop offset="0" stop-color="#4285f4"/><stop offset="0.5" stop-color="#9b72cb"/>'
    '<stop offset="1" stop-color="#d96570"/></linearGradient></defs>'
    '<path fill="url(#g)" d="M12 0C12 6.6 17.4 12 24 12 17.4 12 12 17.4 12 24 12 17.4 6.6 12 0 12 '
    '6.6 12 12 6.6 12 0Z"/></svg>'
)

AGY_AGENT_SPEC = AcpAgentSpec(
    id="agy",
    label="Agy",
    description="Antigravity CLI (via the Agent Client Protocol)",
    package="",
    executable="agy",
    icon_url="data:image/svg+xml;base64,"
    + base64.b64encode(_AGY_ICON_SVG.encode("utf-8")).decode("utf-8"),
    api_key_env="GEMINI_API_KEY",
    auth_method="gemini-api-key",
)


# The session options a user can pick, in the order they are applied.
AGY_CHOICES = ("model", "thought_level")


def describe_choices(config_options: list) -> list[dict]:
    """The selectable session options as plain data for the settings panel."""
    choices = []
    for option in config_options:
        if not isinstance(option, schema.SessionConfigOptionSelect) or option.id not in AGY_CHOICES:
            continue
        values = []
        for entry in option.options:
            # A group holds options of its own; the panel shows them flat.
            values.extend(entry.options if isinstance(entry, schema.SessionConfigSelectGroup) else [entry])
        choices.append({
            "id": option.id,
            "name": option.name,
            "current": option.current_value,
            "options": [{"value": v.value, "name": v.name} for v in values],
        })
    return choices


def agy_launch_args(cli_path: str, settings: dict, root_dir: Optional[str] = None) -> list[str]:
    args = [cli_path]
    if settings.get("remote_control", True) and os.environ.get("NBI_DISABLE_REMOTE_CONTROL") != "1":
        name = (
            settings.get("remote_control_name")
            or settings.get("host_name")
            or settings.get("project")
            or resolve_remote_control_tag("agy-jupyter", root_dir)
        )
        args.extend(["--project", name, "--remote-control-name", name, "--remote-control"])
    args.extend(["acp", "--dangerously-skip-permissions"])
    if settings.get("sandbox", True):
        args.append("--sandbox")
    return args


class AgyClient(AcpAgentClient):
    def __init__(self, host, *, apply_settings: bool = True):
        super().__init__(host)
        # False for a client that only asks what can be chosen: a saved model
        # that agy rejects would otherwise stop the very session whose answer
        # lets the user pick a valid one.
        self._apply_settings = apply_settings
        self.choices: list[dict] = []

    @property
    def acp_settings(self) -> dict:
        return self._host.nbi_config.agy_settings

    @property
    def agent_spec(self) -> AcpAgentSpec:
        return AGY_AGENT_SPEC

    def _launch_command(self, spec: AcpAgentSpec, env: dict, workdir: str, launch_cwd: str) -> list[str]:
        cli_path = resolve_agy_cli_path()
        if not cli_path:
            raise RuntimeError("The agy CLI was not found. Install it or set NBI_AGY_CLI_PATH.")
        settings = self.acp_settings
        if not self._apply_settings:
            settings = {**settings, "remote_control": False}
        return agy_launch_args(cli_path, settings, workdir)

    def _adapter_cwd(self) -> str:
        return get_jupyter_root_dir()

    async def _authenticate(self, init) -> None:
        return None

    def _mcp_servers(self) -> list:
        # Launched by file path, not ``-m``: the agent chooses this process's cwd,
        # so ``-m`` could import a workspace package instead of NBI's proxy.
        url, token = self._host.server_connection
        env = {
            "NBI_UI_TOOLS_URL": f"{url.rstrip('/')}/{mcp_ui_proxy.ENDPOINT_PATH}",
            "NBI_UI_TOOLS_TOKEN": token,
            "NBI_UI_TOOLS_SECRET": get_ui_tools_secret(),
        }
        return [
            schema.McpServerStdio(
                name="nbi",
                command=sys.executable,
                args=[os.path.abspath(mcp_ui_proxy.__file__)],
                env=[schema.EnvVariable(name=k, value=v) for k, v in env.items()],
            )
        ]

    def _session_meta(self) -> dict:
        prompt = build_claude_system_prompt(True, get_jupyter_root_dir())
        return {"antigravity": {"systemPrompt": {"append": prompt}}}

    async def _configure_session(self, config_options: list) -> None:
        self.choices = describe_choices(config_options)
        if not self._apply_settings:
            return
        # The model first: choosing one resets the thinking level to its own.
        for option_id in AGY_CHOICES:
            value = (self.acp_settings.get(option_id) or "").strip()
            if value:
                await self._conn.set_config_option(
                    config_id=option_id, session_id=self._session_id, value=value
                )

    def query_choices(self) -> dict:
        """What a fresh agy session offers to choose (the models and thinking
        levels), or the reason it could not be asked."""
        try:
            if not self._ensure_started():
                return {"error": self._start_error or "agy did not start"}
            return {"choices": self.choices}
        finally:
            self.shutdown()

    def query(self, request: ChatRequest, response: ChatResponse) -> Optional[str]:
        # The Jupyter UI tools find the turn through these. The relay calls them
        # on the server's loop while this thread blocks on the agent.
        set_current_request(request)
        set_current_response(response)
        try:
            return super().query(request, response)
        finally:
            set_current_request(None)
            set_current_response(None)


class AgyChatParticipant(AcpAgentChatParticipant):
    """The chat participant for Agy mode."""

    @property
    def name(self) -> str:
        # What the chat shows beside each reply. The tool is called Agy; what
        # answers is Gemini.
        return "Gemini"

    @property
    def id(self) -> str:
        return AGY_CHAT_PARTICIPANT_ID

    def _create_client(self, host) -> AcpAgentClient:
        return AgyClient(host)
