import asyncio
import importlib.util
import inspect
import json
import sys
import traceback


def finish(payload):
    with open("result.json", "w", encoding="utf-8") as handle:
        handle.write(payload)


def fail(message):
    finish(json.dumps({"ok": False, "error": message}))


FEED = open("events.jsonl", "a", encoding="utf-8")


def emit(event):
    FEED.write(json.dumps(event) + "\n")
    FEED.flush()


class Context(dict):
    def stream(self, text):
        emit({"type": "text", "text": str(text)})

    def usage(self, input_tokens=0, output_tokens=0):
        emit(
            {
                "type": "usage",
                "inputTokens": max(0, int(input_tokens or 0)),
                "outputTokens": max(0, int(output_tokens or 0)),
            }
        )


def run():
    for path in reversed(sys.argv[1:]):
        sys.path.insert(0, path)
    with open("ctx.json", encoding="utf-8") as handle:
        data = json.load(handle)
    ctx = Context(data if isinstance(data, dict) else {})
    spec = importlib.util.spec_from_file_location("user_code", "main.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    main = getattr(module, "main", None)
    if not callable(main):
        fail("The code has no function with the name main.")
        return
    value = main(ctx)
    if inspect.iscoroutine(value):
        value = asyncio.run(value)
    try:
        payload = json.dumps({"ok": True, "output": value})
    except (TypeError, ValueError) as error:
        fail(f"The value that main returned cannot be JSON. {error}")
        return
    finish(payload)


try:
    run()
except BaseException as error:
    traceback.print_exc()
    fail(f"{type(error).__name__}: {error}")
