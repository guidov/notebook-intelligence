import asyncio
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

from acp import schema

from notebook_intelligence import agy as agy_module
from notebook_intelligence.agy import AGY_AGENT_SPEC, AgyClient, agy_launch_args, describe_choices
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
            "/bin/agy", "--project", "agy-jupyter", "--remote-control-name", "agy-jupyter", "--remote-control", "acp", "--dangerously-skip-permissions", "--sandbox",
        ]

    def test_sandbox_can_be_turned_off(self):
        assert "--sandbox" not in agy_launch_args("/bin/agy", {"sandbox": False})

    def test_remote_control_uses_workspace_tag(self):
        assert agy_launch_args("/bin/agy", {}, root_dir="/my/workspace") == [
            "/bin/agy", "--project", "agy-jupyter-workspace", "--remote-control-name", "agy-jupyter-workspace", "--remote-control", "acp", "--dangerously-skip-permissions", "--sandbox",
        ]

    def test_remote_control_custom_project(self):
        assert agy_launch_args("/bin/agy", {"project": "custom-proj"}) == [
            "/bin/agy", "--project", "custom-proj", "--remote-control-name", "custom-proj", "--remote-control", "acp", "--dangerously-skip-permissions", "--sandbox",
        ]

    def test_remote_control_custom_host_name(self):
        assert agy_launch_args("/bin/agy", {"host_name": "devbox-swift-falcon"}) == [
            "/bin/agy", "--project", "devbox-swift-falcon", "--remote-control-name", "devbox-swift-falcon", "--remote-control", "acp", "--dangerously-skip-permissions", "--sandbox",
        ]

    def test_remote_control_custom_name(self):
        assert agy_launch_args("/bin/agy", {"remote_control_name": "devbox-swift-falcon"}) == [
            "/bin/agy", "--project", "devbox-swift-falcon", "--remote-control-name", "devbox-swift-falcon", "--remote-control", "acp", "--dangerously-skip-permissions", "--sandbox",
        ]

    def test_remote_control_can_be_turned_off_by_setting(self):
        args = agy_launch_args("/bin/agy", {"remote_control": False})
        assert "--remote-control" not in args
        assert "--remote-control-name" not in args
        assert "--project" not in args

    def test_remote_control_can_be_turned_off_by_env(self, monkeypatch):
        monkeypatch.setenv("NBI_DISABLE_REMOTE_CONTROL", "1")
        args = agy_launch_args("/bin/agy", {})
        assert "--remote-control" not in args
        assert "--remote-control-name" not in args
        assert "--project" not in args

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

    def test_configured_model_and_thinking_level_are_applied_in_that_order(self):
        client = _client({"model": " gemini-3.8-flash ", "thought_level": "high"})
        client._conn = Mock(set_config_option=AsyncMock())
        client._session_id = "s1"
        asyncio.run(client._configure_session([]))
        assert [c.kwargs for c in client._conn.set_config_option.await_args_list] == [
            {"config_id": "model", "session_id": "s1", "value": "gemini-3.8-flash"},
            {"config_id": "thought_level", "session_id": "s1", "value": "high"},
        ]

    def test_blank_settings_leave_the_agents_defaults(self):
        client = _client({"model": " ", "thought_level": ""})
        client._conn = Mock(set_config_option=AsyncMock())
        asyncio.run(client._configure_session([]))
        client._conn.set_config_option.assert_not_called()


def _select(option_id, name, current, values):
    return schema.SessionConfigOptionSelect(
        type="select", id=option_id, name=name, current_value=current,
        options=[schema.SessionConfigSelectOption(value=v, name=n) for v, n in values],
    )


MODEL = _select("model", "Model", "gemini-4-argon",
                [("gemini-4-argon", "Gemini 4 Argon"), ("gemini-3.8-flash", "Gemini 3.8 Flash")])
LEVEL = _select("thought_level", "Thinking Level", "medium",
                [("low", "Low"), ("medium", "Medium"), ("high", "High")])


class TestChoices:
    def test_the_models_and_levels_the_session_offers_become_plain_data(self):
        assert describe_choices([MODEL, LEVEL]) == [
            {"id": "model", "name": "Model", "current": "gemini-4-argon", "options": [
                {"value": "gemini-4-argon", "name": "Gemini 4 Argon"},
                {"value": "gemini-3.8-flash", "name": "Gemini 3.8 Flash"},
            ]},
            {"id": "thought_level", "name": "Thinking Level", "current": "medium", "options": [
                {"value": "low", "name": "Low"},
                {"value": "medium", "name": "Medium"},
                {"value": "high", "name": "High"},
            ]},
        ]

    def test_options_that_are_not_models_or_levels_are_left_out(self):
        other = _select("mode", "Mode", "a", [("a", "A")])
        assert [c["id"] for c in describe_choices([other, MODEL])] == ["model"]

    def test_grouped_options_are_listed_flat(self):
        group = schema.SessionConfigSelectGroup(
            group="g", name="Family",
            options=[schema.SessionConfigSelectOption(value="x", name="X")],
        )
        option = schema.SessionConfigOptionSelect(
            type="select", id="model", name="Model", current_value="x", options=[group])
        assert describe_choices([option])[0]["options"] == [{"value": "x", "name": "X"}]

    def test_a_session_that_only_asks_leaves_the_saved_settings_alone(self):
        # A saved model agy rejects would otherwise stop the session that lists the valid ones.
        client = AgyClient(
            SimpleNamespace(websocket_connector=None, server_connection=("", ""),
                            nbi_config=SimpleNamespace(agy_settings={"model": "typo"}, nbi_user_dir="/nbi")),
            apply_settings=False,
        )
        client._conn = Mock(set_config_option=AsyncMock())
        asyncio.run(client._configure_session([MODEL, LEVEL]))
        client._conn.set_config_option.assert_not_called()
        assert [c["id"] for c in client.choices] == ["model", "thought_level"]

    def test_query_reports_the_choices_and_always_stops_agy(self):
        client = _client()
        client.choices = [{"id": "model"}]
        client._ensure_started = Mock(return_value=True)
        client.shutdown = Mock()
        assert client.query_choices() == {"choices": [{"id": "model"}]}
        client.shutdown.assert_called_once()

    def test_query_reports_why_agy_could_not_be_asked(self):
        client = _client()
        client._start_error = "The agy CLI was not found."
        client._ensure_started = Mock(return_value=False)
        client.shutdown = Mock()
        assert client.query_choices() == {"error": "The agy CLI was not found."}
        client.shutdown.assert_called_once()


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


def test_the_chat_calls_agy_gemini():
    from notebook_intelligence.agy import AgyChatParticipant

    participant = AgyChatParticipant.__new__(AgyChatParticipant)

    assert participant.name == "Gemini"
    assert participant.id == "agy-agent"
