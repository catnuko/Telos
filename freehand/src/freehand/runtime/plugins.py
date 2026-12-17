"""Opt-in tool plugins for the Freehand runtime. Python 3.9+, standard library only."""
from __future__ import annotations

import importlib.util
import json
import re
import sys
from pathlib import Path
from typing import Any, Callable

API_VERSION = 1
PLUGIN_ID = re.compile(r"^[a-z][a-z0-9_-]{0,47}$")
TOOL_NAME = re.compile(r"^[a-zA-Z0-9_-]{1,64}$")


def _read_json(path: Path) -> Any:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None


def _tool_error(plugin_id: str, tool: Any) -> str | None:
    if not isinstance(tool, dict) or tool.get("type") != "function":
        return f"{plugin_id}: each tool must be a function schema"
    name = tool.get("name")
    if not isinstance(name, str) or not TOOL_NAME.fullmatch(name) or not name.startswith(plugin_id + "__"):
        return f"{plugin_id}: tool names must be valid and start with {plugin_id}__"
    if not isinstance(tool.get("description"), str) or not tool["description"].strip():
        return f"{plugin_id}: {name} needs a description"
    schema = tool.get("parameters")
    if not isinstance(schema, dict) or schema.get("type") != "object":
        return f"{plugin_id}: {name} parameters must be an object schema"
    properties = schema.get("properties", {})
    required = schema.get("required", [])
    if not isinstance(properties, dict) or not isinstance(required, list) or not all(
            isinstance(k, str) and k in properties for k in required):
        return f"{plugin_id}: {name} has an invalid properties or required list"
    if schema.get("additionalProperties") is not False:
        return f"{plugin_id}: {name} must set additionalProperties to false"
    try:
        json.dumps(tool, allow_nan=False)
    except (TypeError, ValueError):
        return f"{plugin_id}: {name} schema must contain only JSON values"
    return None


def _load_one(root: Path, plugin_id: str) -> tuple[list[dict[str, Any]], dict[str, Callable[..., Any]]]:
    if not PLUGIN_ID.fullmatch(plugin_id) or "__" in plugin_id:
        raise ValueError("invalid plugin id")
    plugin_dir = (root / plugin_id).resolve()
    if plugin_dir.parent != root.resolve() or not plugin_dir.is_dir():
        raise ValueError("plugin directory must be a direct child of the plugins directory")
    manifest = _read_json(plugin_dir / "plugin.json")
    if not isinstance(manifest, dict) or manifest.get("id") != plugin_id:
        raise ValueError("plugin.json is missing or its id does not match the directory")
    version = manifest.get("api_version")
    if isinstance(version, bool) or version != API_VERSION:
        raise ValueError(f"plugin API version {version!r} is not supported (expected {API_VERSION})")
    entry = (plugin_dir / "plugin.py").resolve()
    if entry.parent != plugin_dir or not entry.is_file():
        raise ValueError("plugin.py must be a regular file in the plugin directory")
    module_name = "freehand_plugin_" + plugin_id.replace("-", "_")
    spec = importlib.util.spec_from_file_location(module_name, str(entry))
    if spec is None or spec.loader is None:
        raise ValueError("plugin.py could not be loaded")
    module = importlib.util.module_from_spec(spec)
    sys.modules[module_name] = module
    try:
        spec.loader.exec_module(module)
    except Exception:
        sys.modules.pop(module_name, None)
        raise
    tools = getattr(module, "TOOLS", None)
    run = getattr(module, "run", None)
    if not isinstance(tools, list) or not tools or not callable(run):
        raise ValueError("plugin.py must define a non-empty TOOLS list and run(name, arguments)")
    handlers: dict[str, Callable[..., Any]] = {}
    for tool in tools:
        error = _tool_error(plugin_id, tool)
        if error:
            raise ValueError(error)
        name = tool["name"]
        if name in handlers:
            raise ValueError(f"duplicate tool name {name!r}")
        handlers[name] = run
    return tools, handlers


def load(root: Path) -> tuple[list[dict[str, Any]], dict[str, Callable[..., Any]], list[str]]:
    """Load only explicitly enabled plugins. Errors disable that plugin without stopping Freehand."""
    config = _read_json(root / "enabled.json")
    if config is None:
        return [], {}, []
    version = config.get("api_version") if isinstance(config, dict) else None
    if isinstance(version, bool) or version != API_VERSION:
        return [], {}, ["enabled.json has an unsupported or invalid API version"]
    enabled = config.get("enabled")
    if not isinstance(enabled, list) or any(not isinstance(item, str) for item in enabled):
        return [], {}, ["enabled.json must contain an enabled list of plugin ids"]
    if len(set(enabled)) != len(enabled):
        return [], {}, ["enabled.json contains duplicate plugin ids"]
    specs: list[dict[str, Any]] = []
    handlers: dict[str, Callable[..., Any]] = {}
    errors: list[str] = []
    for plugin_id in enabled:
        try:
            plugin_specs, plugin_handlers = _load_one(root, plugin_id)
            collisions = set(handlers).intersection(plugin_handlers)
            if collisions:
                raise ValueError("tool name collision: " + ", ".join(sorted(collisions)))
            specs.extend(plugin_specs)
            handlers.update(plugin_handlers)
        except Exception as exc:  # a broken optional plugin must not prevent the core from starting
            errors.append(f"{plugin_id}: {exc.__class__.__name__}: {exc}")
    return specs, handlers, errors


def validate_arguments(schema: dict[str, Any], args: Any) -> str | None:
    """Validate the object-schema subset plugins are allowed to declare before executing their code."""
    if not isinstance(args, dict):
        return "arguments must be a JSON object; nothing was run"
    properties = schema.get("properties", {})
    for key in schema.get("required", []):
        if key not in args:
            return f"missing required argument {key!r}; nothing was run"
    if schema.get("additionalProperties") is False:
        extra = set(args).difference(properties)
        if extra:
            return f"unknown argument(s): {', '.join(sorted(extra))}; nothing was run"
    types = {"string": str, "integer": int, "number": (int, float), "boolean": bool, "object": dict, "array": list}
    for key, value in args.items():
        prop = properties.get(key)
        if not isinstance(prop, dict):
            continue
        expected = types.get(prop.get("type"))
        if expected and (not isinstance(value, expected) or (prop.get("type") in ("integer", "number") and
                                                              isinstance(value, bool))):
            return f"argument {key!r} must be {prop['type']}; nothing was run"
        if "enum" in prop and value not in prop["enum"]:
            return f"argument {key!r} is not an allowed value; nothing was run"
    return None
