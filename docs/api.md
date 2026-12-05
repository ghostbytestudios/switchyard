# API

Other software can start a workflow run, wait for the result, read the events and answer an approval. The API is under `/api/v1`. The web app shows the full reference at `/docs/api`, and the OpenAPI document is at `/api/v1/openapi.json`.

## Contents

- [API keys](#api-keys)
- [Start a run and get the result](#start-a-run-and-get-the-result)
- [Approvals](#approvals)
- [Events](#events)
- [Errors](#errors)
- [Clients](#clients)
- [Limits](#limits)
- [The first webhook address](#the-first-webhook-address)

## API keys

An owner makes a key on the **API keys** page. Switchyard shows the key one time and stores only its SHA-256 hash. Send the key with each request:

```
Authorization: Bearer sy_...
```

A key belongs to one workspace. It can do the work of the editor role: read workflows and runs, start and cancel runs, and answer approvals. It cannot change a workflow, a member, a model key or a connection, because the API has no address for those functions.

To stop a key, select **Revoke**. A workspace can have 20 keys. The demo workspace cannot have API keys.

## Start a run and get the result

Find the id of the workflow:

```bash
curl "$SWITCHYARD_URL/api/v1/workflows" -H "Authorization: Bearer $SWITCHYARD_API_KEY"
```

Start a run and wait for the result in one request:

```bash
curl -X POST "$SWITCHYARD_URL/api/v1/workflows/$WORKFLOW_ID/runs" \
  -H "Authorization: Bearer $SWITCHYARD_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"input":{"text":"Login is broken"},"wait":20}'
```

`input` is an object or text. Text becomes `{ "text": "..." }`. A workflow reads the input with `{{ $input.text }}` and `{{ $input.<field> }}`.

`wait` is the number of seconds that the server keeps the request open.

| Answer | Meaning |
| --- | --- |
| `200` | The run stopped. The status is `succeeded`, `failed`, `cancelled` or `waiting`. For `succeeded`, `output` has the result. |
| `202` | The wait time ended, or you did not send `wait`. The run continues. |

After a `202`, read the run until it stops. This request also accepts a wait time:

```bash
curl "$SWITCHYARD_URL/api/v1/runs/$RUN_ID?wait=20" -H "Authorization: Bearer $SWITCHYARD_API_KEY"
```

The `run` function of each client does these steps for you.

## Approvals

A run with the status `waiting` stopped at an approval node. Its `approvals` list gives the node id, the node name and the message. Send the decision:

```bash
curl -X POST "$SWITCHYARD_URL/api/v1/runs/$RUN_ID/approvals" \
  -H "Authorization: Bearer $SWITCHYARD_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"nodeId":"approve_reply","decision":"approved","comment":"Checked by the billing service"}'
```

The run then continues. The audit log records the decision with `via: api`. An API key can approve a step for each approver role, so give a key only to software that you trust to make that decision.

## Events

`GET /api/v1/runs/{runId}/events` gives the events of a run as JSON pages. Send the `next` value of a page as `after` to get the next page.

With `?stream=1`, the answer is a server-sent event stream. The stream closes after approximately 20 seconds or when the run ends. Connect again with the `Last-Event-ID` header or with `after`. The `streamEvents` and `stream_events` functions of the clients connect again automatically.

## Errors

An error has an HTTP status and this body:

```json
{ "error": { "code": "not_found", "message": "Run not found." } }
```

| Status | Code | Cause |
| --- | --- | --- |
| 400 | `invalid_request` | The body or a parameter is not correct |
| 401 | `unauthorized` | The key is missing, incorrect or revoked |
| 403 | `forbidden` | The key cannot do this action |
| 404 | `not_found` | The workflow or the run is not in the workspace of the key |
| 409 | `conflict` | The run is not in a status that permits the action |
| 413 | `too_large` | The body is larger than 256 KB |

## Clients

| Language | Folder | Notes |
| --- | --- | --- |
| TypeScript and JavaScript | [`sdk/typescript`](../sdk/typescript/README.md) | No dependencies. Needs `fetch`. |
| Python | [`sdk/python`](../sdk/python/README.md) | Standard library only. Python 3.9 or later. |

The packages are not on npm or PyPI. Each README tells you how to install the package from the repository.

## Limits

- **Wait time.** The hosted web app runs as a function with a time limit, so the maximum wait time is 20 seconds by default. `API_WAIT_MAX_SECONDS` on the web app changes the maximum, up to 300. The self-host package sets 120. A longer `wait` is not an error. The server uses its maximum.
- **No rate limit.** The API does not limit the number of requests. A reverse proxy can add a limit. A key that leaks can start runs until you revoke it.
- **One role.** Each key has the editor role. A key has no narrower scope.
- **Input size.** The request body has a maximum of 256 KB. The `text` field of the input has a maximum of 20,000 characters.
- **The key in a browser.** The API sends no CORS headers. Call it from a server, not from a web page, because a web page shows the key to each visitor.
- **A free worker.** On the hosted setup, a free Render worker stops when it gets no requests. A run that starts from the API stays `queued` until the worker starts again.

## The first webhook address

`POST /api/hooks/{workflowId}` with an API key continues to start a run. It gives only the run id and the seed. Use `/api/v1` for new work.
