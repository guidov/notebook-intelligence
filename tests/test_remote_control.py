# Copyright (c) Mehmet Bektas <mbektasgh@outlook.com>

"""Tests for remote control session tag resolution."""

import pytest
from notebook_intelligence import util
from notebook_intelligence.util import resolve_remote_control_tag


class TestResolveRemoteControlTag:
    def test_uses_workspace_basename(self, monkeypatch):
        monkeypatch.delenv("NBI_REMOTE_CONTROL_TAG", raising=False)
        monkeypatch.setattr(util, "get_jupyter_root_dir", lambda: "/home/user/my-notebook-project")
        assert resolve_remote_control_tag("claude-jupyter") == "claude-jupyter-my-notebook-project"
        assert resolve_remote_control_tag("agy-jupyter") == "agy-jupyter-my-notebook-project"

    def test_normalizes_trailing_slash(self, monkeypatch):
        monkeypatch.delenv("NBI_REMOTE_CONTROL_TAG", raising=False)
        monkeypatch.setattr(util, "get_jupyter_root_dir", lambda: "/home/user/project/")
        assert resolve_remote_control_tag("claude-jupyter") == "claude-jupyter-project"

    def test_root_dir_parameter_overrides_jupyter_root_dir(self, monkeypatch):
        monkeypatch.delenv("NBI_REMOTE_CONTROL_TAG", raising=False)
        monkeypatch.setattr(util, "get_jupyter_root_dir", lambda: "/default/dir")
        assert resolve_remote_control_tag("agy-jupyter", root_dir="/custom/workspace") == "agy-jupyter-workspace"

    def test_falls_back_to_prefix_when_no_dir(self, monkeypatch):
        monkeypatch.delenv("NBI_REMOTE_CONTROL_TAG", raising=False)
        monkeypatch.setattr(util, "get_jupyter_root_dir", lambda: None)
        assert resolve_remote_control_tag("claude-jupyter") == "claude-jupyter"

    def test_env_var_overrides_workspace(self, monkeypatch):
        monkeypatch.setenv("NBI_REMOTE_CONTROL_TAG", "special-tag")
        monkeypatch.setattr(util, "get_jupyter_root_dir", lambda: "/home/user/project")
        assert resolve_remote_control_tag("claude-jupyter") == "claude-jupyter-special-tag"
        assert resolve_remote_control_tag("agy-jupyter") == "agy-jupyter-special-tag"

    def test_disabled_by_env_var(self, monkeypatch):
        from notebook_intelligence.agy import agy_launch_args
        monkeypatch.setenv("NBI_DISABLE_REMOTE_CONTROL", "1")
        args = agy_launch_args("/fake/path/to/agy", {"remote_control": True})
        assert "--remote-control" not in args
