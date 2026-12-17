# Tool plugins

Freehand stays small by default: the model receives only the built-in `bash` tool. Plugins are local, opt-in Python code;
there is no marketplace, automatic download, or plugin discovery outside the configured Freehand home directory.

## Enable a plugin

Copy a plugin directory such as `examples/plugins/greeting` into `~/.freehand/plugins/greeting`, then create
`~/.freehand/plugins/enabled.json`:

```json
{
  "api_version": 1,
  "enabled": ["greeting"]
}
```

Restart the session. To disable it, remove its id from `enabled` and start a new session. The default when that file is
missing is no plugins, so the model tool list remains exactly `bash`.

Each plugin directory contains `plugin.json` with a matching `id` and `api_version: 1`, and a `plugin.py` module that
exports a non-empty `TOOLS` list plus `run(name, arguments)`. Tool names must be prefixed with `<plugin-id>__`, and
schemas must be object schemas with `additionalProperties: false`. See `examples/plugins/greeting` for a complete
minimal plugin.

## Trust boundary

A Python plugin runs in the Freehand process with the same operating-system permissions as Freehand. It is not sandboxed:
it can read files, start processes, and use the network. Only enable code you trust. A broken or incompatible plugin is
reported in the local session log and skipped; the core bash tool remains available. Plugin API version 1 is intentionally
small and changes only with an explicit compatibility decision.
