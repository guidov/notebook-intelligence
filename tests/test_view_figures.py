"""The tool that lets an agent look at a notebook's plotted figures, and the user's say over it."""

import asyncio
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock

import pytest

import notebook_intelligence.claude as claude
from notebook_intelligence.config import NBIConfig

FIGURE = {"index": 0, "mimeType": "image/png", "data": "iVBORw0KGgo="}


def found(figures=(FIGURE,), total=None, skipped=0, execution_count=5):
    return {
        "executionCount": execution_count,
        "figures": list(figures),
        "total": len(figures) if total is None else total,
        "skipped": skipped,
    }


@pytest.fixture
def setup(monkeypatch):
    """A turn whose cell returns `ui_result`, with the user's answer and setting chosen per test."""

    def build(ui_result, access="ask", approves=True):
        response = MagicMock(message_id="m1")
        response.run_ui_command = AsyncMock(return_value=ui_result)
        request = SimpleNamespace(host=SimpleNamespace(nbi_config=SimpleNamespace(figure_access=access)))
        monkeypatch.setattr(claude, "get_current_response", lambda: response)
        monkeypatch.setattr(claude, "get_current_request", lambda: request)
        asked = AsyncMock(return_value={"confirmed": approves})
        monkeypatch.setattr(claude.ChatResponse, "wait_for_chat_user_input", asked)
        return response, asked

    return build


def run(args):
    return asyncio.run(claude.view_cell_figures.handler(args))


def kinds(result):
    return [item["type"] for item in result["content"]]


class TestWhatTheModelGets:
    def test_text_then_each_figure_as_an_image(self, setup):
        setup(found([FIGURE, {**FIGURE, "index": 1, "mimeType": "image/jpeg", "data": "/9j/4A=="}]), access="always")

        result = run({"cell_index": 3})

        assert kinds(result) == ["text", "image", "image"]
        assert result["content"][1] == {"type": "image", "data": "iVBORw0KGgo=", "mimeType": "image/png"}
        assert result["content"][2]["mimeType"] == "image/jpeg"
        assert "is_error" not in result

    def test_it_asks_the_notebook_for_that_cell_and_a_bounded_number_of_figures(self, setup):
        response, _ = setup(found(), access="always")

        run({"cell_index": 3})

        response.run_ui_command.assert_awaited_once_with(
            "notebook-intelligence:get-cell-figures",
            {"cellIndex": 3, "limit": claude.MAX_FIGURES_PER_CALL},
        )

    def test_one_figure_can_be_asked_for_by_position(self, setup):
        response, _ = setup(found(total=3), access="always")

        run({"cell_index": 3, "figure_index": 2})

        assert response.run_ui_command.await_args.args[1]["figureIndex"] == 2

    def test_more_figures_than_fit_say_how_to_see_the_rest(self, setup):
        setup(found(total=9), access="always")

        text = run({"cell_index": 3})["content"][0]["text"]

        assert "the cell drew 9" in text and "figure_index" in text


class TestTheUsersSay:
    def test_never_refuses_before_anything_is_read_and_says_how_to_allow_it(self, setup):
        response, asked = setup(found(), access="never")

        result = run({"cell_index": 3})

        assert result["is_error"] is True
        assert "General, Figures" in result["content"][0]["text"]
        assert kinds(result) == ["text"]
        response.run_ui_command.assert_not_awaited()
        asked.assert_not_awaited()

    def test_always_does_not_ask(self, setup):
        _, asked = setup(found(), access="always")

        assert kinds(run({"cell_index": 3})) == ["text", "image"]
        asked.assert_not_awaited()

    def test_ask_shows_a_card_and_sends_only_once_approved(self, setup):
        response, asked = setup(found(), access="ask", approves=True)

        result = run({"cell_index": 3})

        card = response.stream_user_input_request.call_args.args[1]
        assert "cell In [5]" in card.message
        assert "model provider" in card.message
        asked.assert_awaited_once()
        assert kinds(result) == ["text", "image"]

    def test_a_declined_figure_goes_nowhere_and_the_model_is_told_not_to_nag(self, setup):
        setup(found(), access="ask", approves=False)

        result = run({"cell_index": 3})

        assert kinds(result) == ["text"]
        assert result["is_error"] is True
        assert "Do not ask again" in result["content"][0]["text"]

    def test_a_cell_with_nothing_to_show_is_not_worth_asking_about(self, setup):
        _, asked = setup(found([], total=0), access="ask")

        result = run({"cell_index": 3})

        assert "no figure output" in result["content"][0]["text"]
        asked.assert_not_awaited()

    def test_a_cell_that_never_ran_is_still_described_to_the_user(self, setup):
        response, _ = setup(found(execution_count=None), access="ask")

        run({"cell_index": 3})

        assert "a cell" in response.stream_user_input_request.call_args.args[1].message


class TestNothingToLookAt:
    def test_no_notebook_open(self, setup):
        setup("void", access="always")

        result = run({"cell_index": 3})

        assert result["is_error"] is True
        assert "No notebook is open" in result["content"][0]["text"]

    def test_a_failed_command_is_reported_not_hidden(self, setup):
        setup("Error executing command: boom", access="always")

        assert "boom" in run({"cell_index": 3})["content"][0]["text"]

    def test_a_figure_position_past_the_end(self, setup):
        setup(found([], total=2), access="always")

        text = run({"cell_index": 3, "figure_index": 7})["content"][0]["text"]

        assert "out of range" in text and "2 figure" in text

    def test_figures_that_could_not_be_shown_are_counted(self, setup):
        setup(found([], total=0, skipped=2), access="always")

        assert "2 could not be shown" in run({"cell_index": 3})["content"][0]["text"]

    @pytest.mark.parametrize("args", [{}, {"cell_index": -1}, {"cell_index": "3"}, {"cell_index": True},
                                      {"cell_index": 1, "figure_index": -2}, {"cell_index": 1, "figure_index": 1.5}])
    def test_bad_arguments_are_refused_before_anything_is_read(self, setup, args):
        response, _ = setup(found(), access="always")

        assert run(args)["is_error"] is True
        response.run_ui_command.assert_not_awaited()


class TestTheSetting:
    @pytest.mark.parametrize("stored,expected", [
        ("ask", "ask"), ("always", "always"), ("never", "never"),
        ("", "ask"), ("yes", "ask"), (None, "ask"), (True, "ask"),
    ])
    def test_a_missing_or_unknown_value_means_ask(self, stored, expected):
        config = NBIConfig.__new__(NBIConfig)
        config.get = lambda key, default=None: stored if key == "figure_access" else default

        assert config.figure_access == expected


def test_the_tool_is_on_the_manifest_both_agents_are_given():
    assert "view-cell-figures" in {tool["name"] for tool in claude.get_ui_tools_manifest()}
