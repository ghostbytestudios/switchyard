# Switchyard client for Python

This package calls the Switchyard REST API from Python. It uses only the standard library. It needs Python 3.9 or later.

The package is not on PyPI. Install it from a copy of the repository:

```bash
pip install ./sdk/python
```

## Use

Make an API key on the **API keys** page of your workspace. Keep the key on a server.

```python
import os
from switchyard_client import Switchyard

switchyard = Switchyard("https://switchyard.example.com", os.environ["SWITCHYARD_API_KEY"])

workflow = switchyard.list_workflows()[0]
run = switchyard.run(workflow["id"], {"text": "Login is broken"})

if run["status"] == "succeeded":
    print(run["output"])
if run["status"] == "failed":
    print(run["error"])
```

`run` starts a run and waits until the run stops. A run stops when it succeeds, fails, is cancelled or waits for an approval. The default time limit is 300 seconds. After that time, `run` raises a `SwitchyardTimeoutError`, and the run continues on the server.

Each result is a dictionary with the same fields as the JSON of the API.

## Approvals

```python
run = switchyard.run(workflow_id, "Refund order 1042")

if run["status"] == "waiting":
    approval = run["approvals"][0]
    switchyard.approve(run["id"], approval["nodeId"], "Checked by the billing service")
    done = switchyard.wait_for_run(run["id"])
    print(done["output"])
```

## Events

```python
run = switchyard.start_run(workflow_id, "Summarize the incident")

for event in switchyard.stream_events(run["id"]):
    if event["type"] == "node.token":
        print(event["text"], end="")
```

The stream ends when the run ends. It does not end when the run waits for an approval.

## Methods

| Method | Result |
| --- | --- |
| `list_workflows()` | The workflows of the workspace |
| `list_runs(workflow_id, limit=None)` | The latest runs of a workflow |
| `start_run(workflow_id, input=None, wait=None, seed=None)` | Starts a run. `wait` is the number of seconds that the server waits for the result. |
| `run(workflow_id, input=None, timeout=300)` | Starts a run and waits until it stops |
| `get_run(run_id, wait=None)` | One run |
| `wait_for_run(run_id, timeout=300)` | Waits until a run stops |
| `cancel_run(run_id)` | Cancels a run |
| `approve(run_id, node_id, comment=None)`, `reject(run_id, node_id, comment=None)` | Answers an approval |
| `list_events(run_id, after=None, limit=None)` | One page of events |
| `stream_events(run_id, after=0)` | The events as they occur |

## Errors

A response that is not successful raises a `SwitchyardError` with `status`, `code` and `message`. For example, an incorrect key gives status 401 and the code `unauthorized`.

## Tests

```bash
python3 -m unittest discover -s sdk/python/tests -t sdk/python
```
