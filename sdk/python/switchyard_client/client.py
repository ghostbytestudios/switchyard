from __future__ import annotations

import json
import time
import urllib.error
import urllib.parse
import urllib.request
from typing import Any, Dict, Iterator, List, Mapping, Optional, Union

Run = Dict[str, Any]
RunEvent = Dict[str, Any]
RunInput = Union[str, Mapping[str, Any]]

DEFAULT_POLL_SECONDS = 20.0
DEFAULT_TIMEOUT_SECONDS = 300.0
DEFAULT_REQUEST_SECONDS = 30.0
RETRY_SECONDS = 0.5


def is_active(status: str) -> bool:
    return status in ("queued", "running")


class SwitchyardError(Exception):
    def __init__(self, status: int, code: str, message: str) -> None:
        super().__init__(message)
        self.status = status
        self.code = code
        self.message = message


class SwitchyardTimeoutError(Exception):
    def __init__(self, run: Run, timeout: float) -> None:
        super().__init__(f"The run {run.get('id')} did not end in {timeout:g} seconds. Its status is {run.get('status')}.")
        self.run = run
        self.timeout = timeout


class Switchyard:
    def __init__(
        self,
        base_url: str,
        api_key: str,
        *,
        poll_seconds: float = DEFAULT_POLL_SECONDS,
        request_seconds: float = DEFAULT_REQUEST_SECONDS,
    ) -> None:
        if not base_url:
            raise ValueError("base_url is necessary, for example https://switchyard.example.com.")
        if not api_key:
            raise ValueError("api_key is necessary. Make a key on the API keys page.")
        self._base_url = base_url.rstrip("/")
        self._api_key = api_key
        self._poll_seconds = poll_seconds
        self._request_seconds = request_seconds

    def list_workflows(self) -> List[Dict[str, Any]]:
        return self._json("GET", "/workflows")["workflows"]

    def list_runs(self, workflow_id: str, *, limit: Optional[int] = None) -> List[Dict[str, Any]]:
        query = {} if limit is None else {"limit": limit}
        return self._json("GET", f"/workflows/{_quote(workflow_id)}/runs", query=query)["runs"]

    def start_run(
        self,
        workflow_id: str,
        input: Optional[RunInput] = None,
        *,
        wait: Optional[float] = None,
        seed: Optional[int] = None,
    ) -> Run:
        body: Dict[str, Any] = {"input": {} if input is None else input}
        if wait is not None:
            body["wait"] = wait
        if seed is not None:
            body["seed"] = seed
        return self._json("POST", f"/workflows/{_quote(workflow_id)}/runs", body=body, extra_seconds=wait or 0)

    def get_run(self, run_id: str, *, wait: Optional[float] = None) -> Run:
        query = {} if wait is None else {"wait": f"{wait:g}"}
        return self._json("GET", f"/runs/{_quote(run_id)}", query=query, extra_seconds=wait or 0)

    def wait_for_run(self, run_id: str, *, timeout: float = DEFAULT_TIMEOUT_SECONDS) -> Run:
        deadline = time.monotonic() + timeout
        while True:
            left = max(0.0, deadline - time.monotonic())
            started = time.monotonic()
            run = self.get_run(run_id, wait=min(self._poll_seconds, left))
            if not is_active(run["status"]):
                return run
            if time.monotonic() >= deadline:
                raise SwitchyardTimeoutError(run, timeout)
            if time.monotonic() - started < RETRY_SECONDS:
                time.sleep(RETRY_SECONDS)

    def run(
        self,
        workflow_id: str,
        input: Optional[RunInput] = None,
        *,
        timeout: float = DEFAULT_TIMEOUT_SECONDS,
        seed: Optional[int] = None,
    ) -> Run:
        started = time.monotonic()
        first = self.start_run(workflow_id, input, wait=min(self._poll_seconds, timeout), seed=seed)
        if not is_active(first["status"]):
            return first
        left = timeout - (time.monotonic() - started)
        if left <= 0:
            raise SwitchyardTimeoutError(first, timeout)
        try:
            return self.wait_for_run(first["id"], timeout=left)
        except SwitchyardTimeoutError as error:
            raise SwitchyardTimeoutError(error.run, timeout) from None

    def cancel_run(self, run_id: str) -> Run:
        return self._json("POST", f"/runs/{_quote(run_id)}/cancel")

    def decide_approval(self, run_id: str, node_id: str, decision: str, comment: Optional[str] = None) -> Run:
        body: Dict[str, Any] = {"nodeId": node_id, "decision": decision}
        if comment is not None:
            body["comment"] = comment
        return self._json("POST", f"/runs/{_quote(run_id)}/approvals", body=body)

    def approve(self, run_id: str, node_id: str, comment: Optional[str] = None) -> Run:
        return self.decide_approval(run_id, node_id, "approved", comment)

    def reject(self, run_id: str, node_id: str, comment: Optional[str] = None) -> Run:
        return self.decide_approval(run_id, node_id, "rejected", comment)

    def list_events(self, run_id: str, *, after: Optional[int] = None, limit: Optional[int] = None) -> Dict[str, Any]:
        query: Dict[str, Any] = {}
        if after is not None:
            query["after"] = after
        if limit is not None:
            query["limit"] = limit
        return self._json("GET", f"/runs/{_quote(run_id)}/events", query=query)

    def stream_events(self, run_id: str, *, after: int = 0) -> Iterator[RunEvent]:
        cursor = after
        while True:
            seen = 0
            for event in self._read_stream(run_id, cursor):
                cursor = event["id"]
                seen += 1
                yield event
                if event.get("type") == "run.completed" and event.get("status") != "waiting":
                    return
            if seen > 0:
                continue
            run = self.get_run(run_id)
            if is_active(run["status"]) or run["status"] == "waiting":
                time.sleep(RETRY_SECONDS)
                continue
            while True:
                page = self.list_events(run_id, after=cursor)
                for event in page["events"]:
                    cursor = event["id"]
                    yield event
                if page["done"] or not page["events"]:
                    return

    def _read_stream(self, run_id: str, after: int) -> Iterator[RunEvent]:
        response = self._open(
            "GET",
            f"/runs/{_quote(run_id)}/events",
            query={"stream": 1, "after": after},
            accept="text/event-stream",
            extra_seconds=self._request_seconds,
        )
        with response:
            data: List[str] = []
            for raw in response:
                line = raw.decode("utf-8").rstrip("\r\n")
                if line.startswith("data:"):
                    data.append(line[5:].lstrip())
                elif line == "" and data:
                    yield json.loads("\n".join(data))
                    data = []

    def _json(
        self,
        method: str,
        path: str,
        *,
        query: Optional[Mapping[str, Any]] = None,
        body: Optional[Mapping[str, Any]] = None,
        extra_seconds: float = 0,
    ) -> Any:
        with self._open(method, path, query=query, body=body, extra_seconds=extra_seconds) as response:
            return json.loads(response.read().decode("utf-8"))

    def _open(
        self,
        method: str,
        path: str,
        *,
        query: Optional[Mapping[str, Any]] = None,
        body: Optional[Mapping[str, Any]] = None,
        accept: str = "application/json",
        extra_seconds: float = 0,
    ) -> Any:
        url = f"{self._base_url}/api/v1{path}"
        if query:
            url = f"{url}?{urllib.parse.urlencode(query)}"
        headers = {"Authorization": f"Bearer {self._api_key}", "Accept": accept}
        data = None
        if body is not None:
            data = json.dumps(body).encode("utf-8")
            headers["Content-Type"] = "application/json"
        request = urllib.request.Request(url, data=data, headers=headers, method=method)
        try:
            return urllib.request.urlopen(request, timeout=self._request_seconds + extra_seconds)
        except urllib.error.HTTPError as error:
            text = error.read().decode("utf-8", "replace")
            code = "error"
            message = text or str(error.reason)
            try:
                detail = json.loads(text).get("error")
                if isinstance(detail, str):
                    message = detail
                elif isinstance(detail, dict):
                    code = detail.get("code", code)
                    message = detail.get("message", message)
            except (ValueError, AttributeError):
                pass
            raise SwitchyardError(error.code, code, message) from None


def _quote(value: str) -> str:
    return urllib.parse.quote(str(value), safe="")
