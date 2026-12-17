TOOLS = [
    {
        "type": "function",
        "name": "greeting__hello",
        "description": "Return a greeting for a name.",
        "parameters": {
            "type": "object",
            "properties": {"name": {"type": "string"}},
            "required": ["name"],
            "additionalProperties": False,
        },
    },
]


def run(name, arguments):
    if name == "greeting__hello":
        return "Hello, " + arguments["name"]
    raise ValueError("unknown greeting tool")
