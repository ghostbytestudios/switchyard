import json
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from switchyard_client import Switchyard, SwitchyardError, SwitchyardTimeoutError

KEY = "sy_test_key"


def run(status, **extra):
    record = {
        "id": "run-1",
        "workflowId": "wf-1",
        "status": status,
        "input": {"text": ""},
        "output": {"text": "Done"} if status == "succeeded" else None,
        "error": None,
        "tokens": 0,
        "costUsd": 0,
        "createdAt": "2026-01-01T00:00:00.000Z",
        "startedAt": None,
        "finishedAt": None,
        "approvals": [],
    }
    record.update(extra)
    return record


def event(event_id, kind, **extra):
    record = {"id": event_id, "seq": event_id - 1, "type": kind}
    record.update(extra)
    return record


def sse(events):
    return "retry: 500\n\n" + "".join(f"id: {e['id']}\ndata: {json.dumps(e)}\n\n" for e in events)


class Stub:
    def __init__(self):
        self.seen = []
        self.handler = lambda request: (500, {"error": {"code": "error", "message": "No handler."}})
        stub = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args):
                return

            def answer(self):
                length = int(self.headers.get("Content-Length") or 0)
                text = self.rfile.read(length).decode("utf-8") if length else ""
                request = {
                    "method": self.command,
                    "url": self.path,
                    "auth": self.headers.get("Authorization", ""),
                    "accept": self.headers.get("Accept", ""),
                    "body": json.loads(text) if text else None,
                }
                stub.seen.append(request)
                status, body = stub.handler(request)
                if isinstance(body, str):
                    payload = body.encode("utf-8")
                    kind = "text/event-stream" if status == 200 else "text/plain"
                else:
                    payload = json.dumps(body).encode("utf-8")
                    kind = "application/json"
                self.send_response(status)
                self.send_header("Content-Type", kind)
                self.send_header("Content-Length", str(len(payload)))
                self.end_headers()
                self.wfile.write(payload)

            do_GET = answer
            do_POST = answer

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.url = f"http://127.0.0.1:{self.server.server_address[1]}/"

    def close(self):
        self.server.shutdown()
        self.server.server_close()


class ClientTest(unittest.TestCase):
    def setUp(self):
        self.stub = Stub()
        self.client = Switchyard(self.stub.url, KEY, poll_seconds=1)

    def tearDown(self):
        self.stub.close()

    def test_needs_a_base_url_and_an_api_key(self):
        with self.assertRaisesRegex(ValueError, "base_url"):
            Switchyard("", KEY)
        with self.assertRaisesRegex(ValueError, "api_key"):
            Switchyard("http://localhost", "")

    def test_sends_the_key_and_reads_the_list_of_workflows(self):
        self.stub.handler = lambda request: (200, {"workflows": [{"id": "wf-1", "name": "Triage"}]})
        self.assertEqual(self.client.list_workflows(), [{"id": "wf-1", "name": "Triage"}])
        self.assertEqual(self.stub.seen[0]["method"], "GET")
        self.assertEqual(self.stub.seen[0]["url"], "/api/v1/workflows")
        self.assertEqual(self.stub.seen[0]["auth"], f"Bearer {KEY}")
        self.assertEqual(self.stub.seen[0]["accept"], "application/json")

    def test_starts_a_run_with_text_or_an_object_as_the_input(self):
        self.stub.handler = lambda request: (202, run("queued"))
        self.client.start_run("wf-1", "Login is broken")
        self.client.start_run("wf-1", {"ticket": 42}, wait=5, seed=7)
        self.client.start_run("wf-1")
        self.assertEqual(
            [item["body"] for item in self.stub.seen],
            [{"input": "Login is broken"}, {"input": {"ticket": 42}, "wait": 5, "seed": 7}, {"input": {}}],
        )
        self.assertEqual(self.stub.seen[0]["url"], "/api/v1/workflows/wf-1/runs")

    def test_gives_the_error_of_the_api_as_a_switchyard_error(self):
        self.stub.handler = lambda request: (404, {"error": {"code": "not_found", "message": "Run not found."}})
        with self.assertRaises(SwitchyardError) as caught:
            self.client.get_run("nope")
        self.assertEqual((caught.exception.status, caught.exception.code, str(caught.exception)), (404, "not_found", "Run not found."))

        self.stub.handler = lambda request: (502, "Bad gateway")
        with self.assertRaises(SwitchyardError) as caught:
            self.client.get_run("nope")
        self.assertEqual((caught.exception.status, caught.exception.code, caught.exception.message), (502, "error", "Bad gateway"))

    def test_run_starts_a_run_and_waits_until_the_run_ends(self):
        answers = [run("queued"), run("running"), run("succeeded")]

        def handler(request):
            answer = answers.pop(0)
            return (200 if answer["status"] == "succeeded" else 202, answer)

        self.stub.handler = handler
        done = self.client.run("wf-1", {"text": "hello"})
        self.assertEqual(done["status"], "succeeded")
        self.assertEqual(done["output"], {"text": "Done"})
        self.assertEqual(self.stub.seen[0]["body"], {"input": {"text": "hello"}, "wait": 1})
        self.assertEqual([item["method"] for item in self.stub.seen], ["POST", "GET", "GET"])
        self.assertTrue(self.stub.seen[1]["url"].startswith("/api/v1/runs/run-1?wait="))

    def test_run_returns_a_run_that_waits_for_an_approval(self):
        waiting = run("waiting", approvals=[{"nodeId": "check", "name": "Check", "message": "OK?"}])
        self.stub.handler = lambda request: (200, waiting)
        self.assertEqual(self.client.run("wf-1"), waiting)
        self.assertEqual(len(self.stub.seen), 1)

    def test_run_stops_with_a_timeout_error_that_has_the_last_state_of_the_run(self):
        self.stub.handler = lambda request: (202, run("running"))
        with self.assertRaises(SwitchyardTimeoutError) as caught:
            self.client.run("wf-1", timeout=0.7)
        self.assertEqual(caught.exception.run["status"], "running")
        self.assertIn("0.7 seconds", str(caught.exception))

    def test_sends_a_decision_and_a_cancel_request(self):
        self.stub.handler = lambda request: (200, run("queued"))
        self.client.approve("run-1", "check", "Good")
        self.client.reject("run-1", "check")
        self.client.cancel_run("run-1")
        self.assertEqual(
            [(item["url"], item["body"]) for item in self.stub.seen],
            [
                ("/api/v1/runs/run-1/approvals", {"nodeId": "check", "decision": "approved", "comment": "Good"}),
                ("/api/v1/runs/run-1/approvals", {"nodeId": "check", "decision": "rejected"}),
                ("/api/v1/runs/run-1/cancel", None),
            ],
        )

    def test_reads_the_events_in_pages(self):
        page = {"events": [event(4, "node.started")], "next": 4, "done": False}
        self.stub.handler = lambda request: (200, page)
        self.assertEqual(self.client.list_events("run-1", after=3, limit=1), page)
        self.assertEqual(self.stub.seen[0]["url"], "/api/v1/runs/run-1/events?after=3&limit=1")

    def test_streams_the_events_and_connects_again_until_the_run_ends(self):
        parts = [
            [event(1, "run.started"), event(2, "node.started", nodeId="a")],
            [event(3, "run.completed", status="waiting")],
            [event(4, "node.completed", nodeId="b"), event(5, "run.completed", status="succeeded"), event(6, "never")],
        ]
        self.stub.handler = lambda request: (200, sse(parts.pop(0) if parts else []))
        got = [item["id"] for item in self.client.stream_events("run-1")]
        self.assertEqual(got, [1, 2, 3, 4, 5])
        self.assertEqual(
            [item["url"] for item in self.stub.seen],
            [
                "/api/v1/runs/run-1/events?stream=1&after=0",
                "/api/v1/runs/run-1/events?stream=1&after=2",
                "/api/v1/runs/run-1/events?stream=1&after=3",
            ],
        )
        self.assertEqual(self.stub.seen[0]["accept"], "text/event-stream")

    def test_stops_a_stream_when_the_run_was_cancelled_and_no_more_events_come(self):
        def handler(request):
            if "stream=1" in request["url"]:
                return (200, sse([event(1, "run.started")]) if request["url"].endswith("after=0") else ": keep-alive\n\n")
            if "/events" in request["url"]:
                return (200, {"events": [], "next": 1, "done": True})
            return (200, run("cancelled"))

        self.stub.handler = handler
        self.assertEqual([item["id"] for item in self.client.stream_events("run-1")], [1])


if __name__ == "__main__":
    unittest.main()
