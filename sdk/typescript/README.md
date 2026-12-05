# Switchyard client for TypeScript

This package calls the Switchyard REST API from TypeScript or JavaScript. It has no dependencies. It needs Node.js 18 or later, or a different runtime that has `fetch`.

The package is not on npm. To use it in a different project, build it and make an archive:

```bash
npm run build --workspace @switchyard/client && npm pack --workspace @switchyard/client
```

Then install the archive in your project:

```bash
npm install /path/to/switchyard-client-0.1.0.tgz
```

## Use

Make an API key on the **API keys** page of your workspace. Keep the key on a server. Do not put it in a web page.

```ts
import { Switchyard } from '@switchyard/client';

const switchyard = new Switchyard({
  baseUrl: 'https://switchyard.example.com',
  apiKey: process.env.SWITCHYARD_API_KEY!,
});

const [workflow] = await switchyard.listWorkflows();
const run = await switchyard.run(workflow.id, { text: 'Login is broken' });

if (run.status === 'succeeded') console.log(run.output);
if (run.status === 'failed') console.error(run.error);
```

`run` starts a run and waits until the run stops. A run stops when it succeeds, fails, is cancelled or waits for an approval. The default time limit is 5 minutes. After that time, `run` throws a `SwitchyardTimeoutError`, and the run continues on the server.

## Approvals

```ts
const run = await switchyard.run(workflowId, 'Refund order 1042');

if (run.status === 'waiting') {
  const [approval] = run.approvals;
  await switchyard.approve(run.id, approval.nodeId, 'Checked by the billing service');
  const done = await switchyard.waitForRun(run.id);
  console.log(done.output);
}
```

## Events

```ts
const run = await switchyard.startRun(workflowId, 'Summarize the incident');

for await (const event of switchyard.streamEvents(run.id)) {
  if (event.type === 'node.token') process.stdout.write(String(event.text));
}
```

The stream ends when the run ends. It does not end when the run waits for an approval.

## Methods

| Method | Result |
| --- | --- |
| `listWorkflows()` | The workflows of the workspace |
| `listRuns(workflowId, { limit })` | The latest runs of a workflow |
| `startRun(workflowId, input, { wait, seed })` | Starts a run. `wait` is the number of seconds that the server waits for the result. |
| `run(workflowId, input, { timeoutMs })` | Starts a run and waits until it stops |
| `getRun(runId, { wait })` | One run |
| `waitForRun(runId, { timeoutMs })` | Waits until a run stops |
| `cancelRun(runId)` | Cancels a run |
| `approve(runId, nodeId, comment)`, `reject(runId, nodeId, comment)` | Answers an approval |
| `listEvents(runId, { after, limit })` | One page of events |
| `streamEvents(runId, { after })` | The events as they occur |

Each method that sends a request also accepts `signal`, which is an `AbortSignal`.

## Errors

A response that is not successful becomes a `SwitchyardError` with `status`, `code` and `message`. For example, an incorrect key gives status 401 and the code `unauthorized`.

## Tests

```bash
npm test --workspace @switchyard/client
```
