from __future__ import annotations

import json
from pathlib import Path

from freehand.runtime import plugins
from fakes import FakeResponses, make_session, say, run_runner


TOOL = {
    "type": "function",
    "name": "greeting__hello",
    "description": "Return a greeting for a name.",
    "parameters": {
        "type": "object",
        "properties": {"name": {"type": "string"}},
        "required": ["name"],
        "additionalProperties": False,
    },
}


def install_plugin(root: Path, plugin_id: str = "greeting") -> Path:
    plugin = root / plugin_id
    plugin.mkdir(parents=True)
    (plugin / "plugin.json").write_text(json.dumps({"id": plugin_id, "api_version": 1}), encoding="utf-8")
    (plugin / "plugin.py").write_text(
        "TOOLS = " + repr([TOOL]) + "\n"
        "def run(name, arguments):\n"
        "    return 'Hello, ' + arguments['name']\n",
        encoding="utf-8",
    )
    return plugin


def test_no_plugin_directory_keeps_core_unmodified(tmp_path):
    assert plugins.load(tmp_path) == ([], {}, [])


def test_only_explicitly_enabled_plugins_are_loaded(tmp_path):
    install_plugin(tmp_path)
    specs, handlers, errors = plugins.load(tmp_path)
    assert specs == []
    assert handlers == {}
    assert errors == []


def test_enabled_manifest_rejects_boolean_api_version(tmp_path):
    install_plugin(tmp_path)
    (tmp_path / "enabled.json").write_text(json.dumps({"api_version": True, "enabled": ["greeting"]}))

    specs, handlers, errors = plugins.load(tmp_path)

    assert specs == []
    assert handlers == {}
    assert errors == ["enabled.json has an unsupported or invalid API version"]


def test_valid_plugin_loads_declared_tools_and_callable(tmp_path):
    install_plugin(tmp_path)
    (tmp_path / "enabled.json").write_text(json.dumps({"api_version": 1, "enabled": ["greeting"]}))

    specs, handlers, errors = plugins.load(tmp_path)

    assert [spec["name"] for spec in specs] == ["greeting__hello"]
    assert handlers["greeting__hello"]("greeting__hello", {"name": "Ada"}) == "Hello, Ada"
    assert errors == []


def test_incompatible_plugin_isolated_from_core(tmp_path):
    plugin = install_plugin(tmp_path)
    (plugin / "plugin.json").write_text(json.dumps({"id": "greeting", "api_version": 99}))
    (tmp_path / "enabled.json").write_text(json.dumps({"api_version": 1, "enabled": ["greeting"]}))

    specs, handlers, errors = plugins.load(tmp_path)

    assert specs == []
    assert handlers == {}
    assert "not supported" in errors[0]


def test_plugin_schema_rejects_extra_and_wrong_type_arguments(tmp_path):
    assert plugins.validate_arguments(TOOL["parameters"], {"name": "Ada", "extra": True})
    assert plugins.validate_arguments(TOOL["parameters"], {"name": 7})
    assert plugins.validate_arguments(TOOL["parameters"], {})
    assert plugins.validate_arguments(TOOL["parameters"], {"name": "Ada"}) is None


def test_plugin_exception_does_not_leak_details_or_stop_turn(tmp_path, monkeypatch):
    freehand_home = tmp_path / "freehand-home"
    plugin_root = freehand_home / "plugins"
    plugin = install_plugin(plugin_root)
    (plugin / "plugin.py").write_text(
        "TOOLS = " + repr([TOOL]) + "\n"
        "def run(name, arguments):\n"
        "    raise RuntimeError('private-detail')\n",
        encoding="utf-8",
    )
    (plugin_root / "enabled.json").write_text(json.dumps({"api_version": 1, "enabled": ["greeting"]}))
    monkeypatch.setenv("FREEHAND_HOME", str(freehand_home))
    tool_call = {"type": "function_call", "id": "fc_greeting_1", "call_id": "call_greeting_1",
                 "name": "greeting__hello", "arguments": json.dumps({"name": "Ada"})}
    server = FakeResponses([[tool_call], [say("I reported the plugin error")]])
    try:
        session = make_session(tmp_path, server.url + "/v1")
        result = run_runner(session)
    finally:
        server.close()

    transcript = json.loads((session / "transcript.json").read_text())
    output = " ".join(item.get("output", "") for item in transcript["items"])
    assert result.returncode == 0, result.stderr
    assert "RuntimeError" in output
    assert "private-detail" not in output
    assert "private-detail" not in (session / "log" / "harness.log").read_text()


def test_plugin_tool_is_in_model_request_and_executes(tmp_path, monkeypatch):
    freehand_home = tmp_path / "freehand-home"
    plugin_root = freehand_home / "plugins"
    install_plugin(plugin_root)
    (plugin_root / "enabled.json").write_text(json.dumps({"api_version": 1, "enabled": ["greeting"]}))
    monkeypatch.setenv("FREEHAND_HOME", str(freehand_home))
    tool_call = {"type": "function_call", "id": "fc_greeting_1", "call_id": "call_greeting_1",
                 "name": "greeting__hello", "arguments": json.dumps({"name": "Ada"})}
    server = FakeResponses([
        [tool_call],
        [say("Hello, Ada")],
    ])
    try:
        session = make_session(tmp_path, server.url + "/v1")
        result = run_runner(session)
    finally:
        server.close()

    assert result.returncode == 0, result.stderr
    assert [tool["name"] for tool in server.requests[0]["tools"]] == ["bash", "greeting__hello"]
    transcript = json.loads((session / "transcript.json").read_text())
    assert any(item.get("type") == "function_call_output" and "Hello, Ada" in item.get("output", "")
               for item in transcript["items"])
