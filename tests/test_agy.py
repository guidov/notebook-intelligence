import asyncio
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

from notebook_intelligence import agy as agy_module
from notebook_intelligence.agy import AGY_AGENT_SPEC, AgyClient, agy_launch_args
from notebook_intelligence.claude import get_current_response, get_ui_tools_secret


def _client(settings=None, connection=("http://host:8888/", "tok")):
    host = SimpleNamespace(
        websocket_connector=None,
        nbi_config=SimpleNamespace(agy_settings=settings or {}, nbi_user_dir="/nbi"),
        server_connection=connection,
    )
    return AgyClient(host)


class TestLaunch:
    def test_runs_without_asking_in_a_sandbox_by_default(self):
        assert agy_launch_args("/bin/agy", {}) == [
            "/bin/agy", "acp", "--dangerously-skip-permissions", "--sandbox",
        ]

    def test_sandbox_can_be_turned_off(self):
        assert "--sandbox" not in agy_launch_args("/bin/agy", {"sandbox": False})

    def test_missing_cli_names_the_override(self, monkeypatch):
        monkeypatch.setattr(agy_module, "resolve_agy_cli_path", lambda: None)
        client = _client()
        try:
            client._launch_command(AGY_AGENT_SPEC, {}, "/w", "/w")
        except RuntimeError as e:
            assert "NBI_AGY_CLI_PATH" in str(e)
        else:
            raise AssertionError("expected RuntimeError")

    def test_launches_in_the_jupyter_root_because_tools_ignore_session_cwd(self, monkeypatch):
        monkeypatch.setattr(agy_module, "get_jupyter_root_dir", lambda: "/root/dir")
        assert _client()._adapter_cwd() == "/root/dir"


class TestSession:
    def test_never_authenticates_because_the_cli_holds_the_sign_in(self):
        client = _client()
        client._conn = Mock(authenticate=AsyncMock())
        asyncio.run(client._authenticate(SimpleNamespace(auth_methods=[Mock(id="oauth-personal")])))
        client._conn.authenticate.assert_not_called()

    def test_jupyter_tools_point_at_this_servers_relay(self):
        server = _client()._mcp_servers()[0]
        env = {e.name: e.value for e in server.env}
        assert server.name == "nbi"
        assert env["NBI_UI_TOOLS_URL"] == "http://host:8888/notebook-intelligence/ui-tools"
        assert env["NBI_UI_TOOLS_TOKEN"] == "tok"
        assert env["NBI_UI_TOOLS_SECRET"] == get_ui_tools_secret()

    def test_system_prompt_mentions_the_nbi_tools(self, monkeypatch):
        monkeypatch.setattr(agy_module, "get_jupyter_root_dir", lambda: "/root/dir")
        append = _client()._session_meta()["antigravity"]["systemPrompt"]["append"]
        assert "'nbi' MCP server" in append

    def test_configured_model_is_applied_to_the_session(self):
        client = _client({"model": " gemini-3.8-flash "})
        client._conn = Mock(set_config_option=AsyncMock())
        client._session_id = "s1"
        asyncio.run(client._configure_session())
        client._conn.set_config_option.assert_awaited_once_with(
            config_id="model", session_id="s1", value="gemini-3.8-flash"
        )

    def test_blank_model_leaves_the_agents_default(self):
        client = _client({"model": " "})
        client._conn = Mock(set_config_option=AsyncMock())
        asyncio.run(client._configure_session())
        client._conn.set_config_option.assert_not_called()


def test_query_exposes_the_turn_to_the_jupyter_tools_only_while_it_runs(monkeypatch):
    seen = []
    monkeypatch.setattr(
        agy_module.AcpAgentClient,
        "query",
        lambda self, request, response: seen.append(get_current_response()) or "err",
    )
    response = Mock()
    assert _client().query(Mock(), response) == "err"
    assert seen == [response]
    assert get_current_response() is None
