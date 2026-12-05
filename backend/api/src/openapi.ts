import { WAIT_HARD_MAX_SECONDS } from './public';
import { WEBHOOK_DEFAULT_HEADER, WEBHOOK_TOLERANCE_SECONDS } from './webhooks';

type Json = Record<string, unknown>;

const RUN_ID = '0b7e3d0a-5f0c-4d0e-9a53-6a3f0f6f2c11';
const WORKFLOW_ID = '7c1f9f1e-2a55-4f0b-8f0a-1d2c3b4a5e6f';
const WEBHOOK_ID = '3f2b8c1d-9e4a-4b6f-a1c2-5d7e9f0a1b2c';

const runExample = {
  id: RUN_ID,
  workflowId: WORKFLOW_ID,
  status: 'succeeded',
  input: { text: 'Login is broken' },
  output: { text: 'We reset your password. Sign in again.' },
  error: null,
  tokens: 412,
  costUsd: 0.0031,
  createdAt: '2026-12-05T10:00:00.000Z',
  startedAt: '2026-12-05T10:00:00.400Z',
  finishedAt: '2026-12-05T10:00:04.900Z',
  approvals: [],
};

const waitingExample = {
  ...runExample,
  status: 'waiting',
  output: null,
  finishedAt: null,
  approvals: [{ nodeId: 'approve_reply', name: 'Lead approves reply', message: 'Review before continuing' }],
};

const queuedExample = { ...runExample, status: 'queued', output: null, tokens: 0, costUsd: 0, startedAt: null, finishedAt: null };

const errorExample = (code: string, message: string) => ({ error: { code, message } });

const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });

const jsonBody = (schema: Json, example: unknown) => ({ content: { 'application/json': { schema, example } } });

const errorResponse = (description: string, code: string, message: string) => ({
  description,
  ...jsonBody(ref('Error'), errorExample(code, message)),
});

const unauthorized = errorResponse('The key is missing, incorrect or revoked.', 'unauthorized', 'Invalid or revoked API key.');

const workflowId = {
  name: 'workflowId',
  in: 'path',
  required: true,
  description: 'The id of the workflow.',
  schema: { type: 'string', format: 'uuid' },
  example: WORKFLOW_ID,
};

const runId = {
  name: 'runId',
  in: 'path',
  required: true,
  description: 'The id of the run.',
  schema: { type: 'string', format: 'uuid' },
  example: RUN_ID,
};

export function openApiDocument(serverUrl: string): Json {
  return {
    openapi: '3.1.0',
    info: {
      title: 'Switchyard API',
      version: '1.0.0',
      summary: 'Start workflow runs and read their results.',
      description: [
        'Send a workspace API key with each request, as `Authorization: Bearer <key>`. An owner makes the key on the **API keys** page. A key can do the work of an editor in its workspace: it can read, start and cancel runs, and answer approvals.',
        'Each request and each response is JSON. An error response has the shape `{ "error": { "code", "message" } }`.',
        'A run has one of these statuses: `queued`, `running`, `waiting`, `succeeded`, `failed`, `cancelled`. A run with the status `waiting` needs an answer to an approval.',
      ].join('\n\n'),
    },
    servers: [{ url: `${serverUrl.replace(/\/+$/, '')}/api/v1` }],
    security: [{ apiKey: [] }],
    tags: [
      { name: 'Workflows', description: 'Find the workflows that the key can run.' },
      { name: 'Runs', description: 'Start a run, wait for the result, read the events and cancel.' },
      { name: 'Approvals', description: 'Answer the approval that a run waits for.' },
      { name: 'Webhooks', description: 'Start a run from a service that signs its requests, for example GitHub or Stripe.' },
    ],
    paths: {
      '/workflows': {
        get: {
          operationId: 'listWorkflows',
          tags: ['Workflows'],
          summary: 'List the workflows',
          description: 'Gives the workflows of the workspace of the key. The latest change is first.',
          responses: {
            200: {
              description: 'The workflows.',
              ...jsonBody(
                { type: 'object', required: ['workflows'], properties: { workflows: { type: 'array', items: ref('Workflow') } } },
                { workflows: [{ id: WORKFLOW_ID, name: 'Support ticket triage', description: 'Sorts a ticket and writes a reply.', version: 3, updatedAt: '2026-12-01T09:30:00.000Z' }] },
              ),
            },
            401: unauthorized,
          },
        },
      },
      '/workflows/{workflowId}/runs': {
        get: {
          operationId: 'listRuns',
          tags: ['Runs'],
          summary: 'List the runs of a workflow',
          description: 'Gives the latest runs of one workflow. The latest run is first.',
          parameters: [
            workflowId,
            { name: 'limit', in: 'query', required: false, description: 'The number of runs, from 1 to 100. The default is 20.', schema: { type: 'integer', minimum: 1, maximum: 100, default: 20 } },
          ],
          responses: {
            200: {
              description: 'The runs.',
              ...jsonBody(
                { type: 'object', required: ['runs'], properties: { runs: { type: 'array', items: ref('RunSummary') } } },
                { runs: [{ id: RUN_ID, status: 'succeeded', tokens: 412, costUsd: 0.0031, createdAt: runExample.createdAt, finishedAt: runExample.finishedAt }] },
              ),
            },
            401: unauthorized,
            404: errorResponse('The workflow is not in this workspace.', 'not_found', 'Workflow not found.'),
          },
        },
        post: {
          operationId: 'startRun',
          tags: ['Runs'],
          summary: 'Start a run',
          description: [
            'Starts a run of the current version of the workflow.',
            'With `wait`, the server keeps the request open until the run stops or the time ends. A run stops when it succeeds, fails, is cancelled or waits for an approval. The server then answers 200 with the run. If the time ends first, the server answers 202 with the run in its current status. Read the run again with `GET /runs/{runId}?wait=...` until it stops.',
            `Each installation has a maximum wait time. The default is 20 seconds, and \`wait\` cannot be more than ${WAIT_HARD_MAX_SECONDS}. A longer value in that range is not an error. The server uses its maximum.`,
          ].join('\n\n'),
          parameters: [workflowId],
          requestBody: {
            required: false,
            ...jsonBody(ref('StartRun'), { input: { text: 'Login is broken' }, wait: 20 }),
          },
          responses: {
            200: { description: 'The run stopped in the wait time.', ...jsonBody(ref('Run'), runExample) },
            202: { description: 'The run started and has not stopped.', ...jsonBody(ref('Run'), queuedExample) },
            400: errorResponse('The body is not correct.', 'invalid_request', 'Invalid run request: wait cannot be more than 300.'),
            401: unauthorized,
            404: errorResponse('The workflow is not in this workspace.', 'not_found', 'Workflow not found.'),
            413: errorResponse('The body is larger than 256 KB.', 'too_large', 'The request body is larger than 256 KB.'),
          },
        },
      },
      '/runs/{runId}': {
        get: {
          operationId: 'getRun',
          tags: ['Runs'],
          summary: 'Read a run',
          description: 'Gives one run with its status, its output and the approvals that it waits for. With `wait`, the server keeps the request open until the run stops or the time ends.',
          parameters: [
            runId,
            { name: 'wait', in: 'query', required: false, description: 'The number of seconds to wait for the run to stop.', schema: { type: 'number', minimum: 0, maximum: WAIT_HARD_MAX_SECONDS } },
          ],
          responses: {
            200: { description: 'The run.', ...jsonBody(ref('Run'), waitingExample) },
            400: errorResponse('A parameter is not correct.', 'invalid_request', 'wait must be a number.'),
            401: unauthorized,
            404: errorResponse('The run is not in this workspace.', 'not_found', 'Run not found.'),
          },
        },
      },
      '/runs/{runId}/events': {
        get: {
          operationId: 'listRunEvents',
          tags: ['Runs'],
          summary: 'Read or stream the events of a run',
          description: [
            'Gives the events of a run in sequence: node starts, model text, tool calls, logs and the end of the run.',
            'By default the answer is one JSON page. Send the `next` value as `after` to get the next page. `done` is true when the run ended and there are no more events.',
            'With `stream=1` or the header `Accept: text/event-stream`, the answer is a server-sent event stream. Each message has the event id and the event as JSON. The stream closes after approximately 20 seconds or when the run ends. Connect again with the header `Last-Event-ID` or with `after`.',
          ].join('\n\n'),
          parameters: [
            runId,
            { name: 'after', in: 'query', required: false, description: 'Gives only the events after this event id.', schema: { type: 'integer', minimum: 0, default: 0 } },
            { name: 'limit', in: 'query', required: false, description: 'The number of events in a JSON page, from 1 to 500.', schema: { type: 'integer', minimum: 1, maximum: 500, default: 500 } },
            { name: 'stream', in: 'query', required: false, description: 'Set `1` for a server-sent event stream.', schema: { type: 'string', enum: ['1', '0'] } },
          ],
          responses: {
            200: {
              description: 'A page of events, or an event stream.',
              content: {
                'application/json': {
                  schema: ref('EventPage'),
                  example: {
                    events: [
                      { id: 9001, seq: 0, t: 0, type: 'run.started', resumed: false },
                      { id: 9002, seq: 1, t: 3, type: 'node.started', nodeId: 'classify', attempt: 1 },
                    ],
                    next: 9002,
                    done: false,
                  },
                },
                'text/event-stream': {
                  schema: { type: 'string' },
                  example: 'id: 9001\ndata: {"id":9001,"seq":0,"t":0,"type":"run.started","resumed":false}\n\n',
                },
              },
            },
            401: unauthorized,
            404: errorResponse('The run is not in this workspace.', 'not_found', 'Run not found.'),
          },
        },
      },
      '/runs/{runId}/cancel': {
        post: {
          operationId: 'cancelRun',
          tags: ['Runs'],
          summary: 'Cancel a run',
          description: 'Stops a run that has the status `queued`, `running` or `waiting`.',
          parameters: [runId],
          responses: {
            200: { description: 'The cancelled run.', ...jsonBody(ref('Run'), { ...queuedExample, status: 'cancelled', finishedAt: '2026-12-05T10:00:02.000Z' }) },
            401: unauthorized,
            404: errorResponse('The run is not in this workspace.', 'not_found', 'Run not found.'),
            409: errorResponse('The run already ended.', 'conflict', 'The run already succeeded.'),
          },
        },
      },
      '/runs/{runId}/approvals': {
        post: {
          operationId: 'decideApproval',
          tags: ['Approvals'],
          summary: 'Answer an approval',
          description: 'Approves or rejects the approval step that a run waits for. The `approvals` list of the run gives the `nodeId`. After the answer, the run continues.',
          parameters: [runId],
          requestBody: {
            required: true,
            ...jsonBody(ref('Decision'), { nodeId: 'approve_reply', decision: 'approved', comment: 'Checked by the billing service' }),
          },
          responses: {
            200: { description: 'The run after the decision.', ...jsonBody(ref('Run'), queuedExample) },
            400: errorResponse('The body is not correct.', 'invalid_request', 'decision must be "approved" or "rejected".'),
            401: unauthorized,
            404: errorResponse('The run is not in this workspace.', 'not_found', 'Run not found.'),
            409: errorResponse('The run or the step does not wait for an approval.', 'conflict', 'This run is not waiting for approval.'),
          },
        },
      },
      '/hooks/{webhookId}': {
        post: {
          operationId: 'receiveWebhook',
          tags: ['Webhooks'],
          summary: 'Start a run from a signed request',
          security: [],
          description: [
            'This address needs no API key. The sender signs the body with the signing secret of the webhook, and Switchyard checks the signature before it starts the run. An owner makes the webhook on the **API keys** page and gets the address there.',
            `A webhook uses one of three signature types. \`hmac-sha256\`: one header has the HMAC SHA-256 of the body, as hex or base64, with or without the prefix \`sha256=\`. The default header is \`${WEBHOOK_DEFAULT_HEADER}\`, which GitHub uses. \`stripe\`: the \`Stripe-Signature\` header has a timestamp and a signature. \`standard\`: the \`webhook-id\`, \`webhook-timestamp\` and \`webhook-signature\` headers of Standard Webhooks. The two types with a timestamp refuse a request that is older than ${WEBHOOK_TOLERANCE_SECONDS} seconds.`,
            'The run input has four fields. `body` is the JSON of the request, or null if the body is not JSON. `text` is the body as text, if it has 20,000 characters or less. `headers` has the content type, the user agent and the `x-` headers of the request, without the signature. `webhook` is the name of the webhook.',
            'The answer does not wait for the run. An incorrect address and an incorrect signature give the same 401 answer.',
          ].join('\n\n'),
          parameters: [
            { name: 'webhookId', in: 'path', required: true, description: 'The id of the webhook.', schema: { type: 'string', format: 'uuid' }, example: WEBHOOK_ID },
            {
              name: WEBHOOK_DEFAULT_HEADER,
              in: 'header',
              required: false,
              description: 'The signature, for a webhook of the type `hmac-sha256` with the default header.',
              schema: { type: 'string' },
              example: 'sha256=5d5c1f7e0f1c6a3b0d8e2f4a6c8e0b2d4f6a8c0e2b4d6f8a0c2e4b6d8f0a2c4e',
            },
          ],
          requestBody: {
            required: true,
            ...jsonBody({ description: 'The body that the sender signed. A maximum of 256 KB.' }, { action: 'opened', issue: { number: 42, title: 'Login is broken' } }),
          },
          responses: {
            202: {
              description: 'The signature is correct and the run started.',
              ...jsonBody({ type: 'object', required: ['id'], properties: { id: { type: 'string', format: 'uuid', description: 'The id of the run.' } } }, { id: RUN_ID }),
            },
            401: errorResponse('The address or the signature is not correct.', 'unauthorized', 'The webhook address or the signature is not correct.'),
            413: errorResponse('The body is larger than 256 KB.', 'too_large', 'The request body is larger than 256 KB.'),
          },
        },
      },
    },
    components: {
      securitySchemes: {
        apiKey: { type: 'http', scheme: 'bearer', description: 'A workspace API key from the API keys page.' },
      },
      schemas: {
        RunStatus: { type: 'string', enum: ['queued', 'running', 'waiting', 'succeeded', 'failed', 'cancelled'] },
        Workflow: {
          type: 'object',
          required: ['id', 'name', 'description', 'version', 'updatedAt'],
          properties: {
            id: { type: 'string', format: 'uuid' },
            name: { type: 'string' },
            description: { type: 'string' },
            version: { type: 'integer', description: 'The number of the current version. A new run uses this version.' },
            updatedAt: { type: 'string', format: 'date-time' },
          },
        },
        Approval: {
          type: 'object',
          required: ['nodeId', 'name', 'message'],
          properties: {
            nodeId: { type: 'string', description: 'The id of the approval node.' },
            name: { type: 'string', description: 'The name of the approval node.' },
            message: { type: 'string', description: 'The message for the person who decides.' },
          },
        },
        Run: {
          type: 'object',
          required: ['id', 'workflowId', 'status', 'input', 'output', 'error', 'tokens', 'costUsd', 'createdAt', 'startedAt', 'finishedAt', 'approvals'],
          properties: {
            id: { type: 'string', format: 'uuid' },
            workflowId: { type: 'string', format: 'uuid' },
            status: ref('RunStatus'),
            input: { type: 'object', additionalProperties: true },
            output: { description: 'The output of the run. It is null until the run succeeds.' },
            error: { type: ['string', 'null'], description: 'The cause, if the run failed.' },
            tokens: { type: 'integer', description: 'The model tokens that the run used.' },
            costUsd: { type: 'number', description: 'The estimated cost of the model calls, in US dollars.' },
            createdAt: { type: 'string', format: 'date-time' },
            startedAt: { type: ['string', 'null'], format: 'date-time' },
            finishedAt: { type: ['string', 'null'], format: 'date-time' },
            approvals: { type: 'array', items: ref('Approval'), description: 'The approvals that the run waits for. The list is empty unless the status is `waiting`.' },
          },
        },
        RunSummary: {
          type: 'object',
          required: ['id', 'status', 'tokens', 'costUsd', 'createdAt', 'finishedAt'],
          properties: {
            id: { type: 'string', format: 'uuid' },
            status: ref('RunStatus'),
            tokens: { type: 'integer' },
            costUsd: { type: 'number' },
            createdAt: { type: 'string', format: 'date-time' },
            finishedAt: { type: ['string', 'null'], format: 'date-time' },
          },
        },
        StartRun: {
          type: 'object',
          properties: {
            input: {
              description: 'The input of the run. Text becomes `{ "text": "..." }`. A workflow reads the input with `{{ $input.text }}` and `{{ $input.<field> }}`. The `text` field has a maximum of 20,000 characters.',
              oneOf: [{ type: 'string' }, { type: 'object', additionalProperties: true }],
              default: {},
            },
            wait: { type: 'number', minimum: 0, maximum: WAIT_HARD_MAX_SECONDS, description: 'The number of seconds to wait for the run to stop.' },
            seed: { type: 'integer', description: 'The seed of the simulated model. The same seed gives the same simulated run. Only the demo workspace has the simulated model.' },
          },
        },
        Decision: {
          type: 'object',
          required: ['nodeId', 'decision'],
          properties: {
            nodeId: { type: 'string' },
            decision: { type: 'string', enum: ['approved', 'rejected'] },
            comment: { type: 'string', maxLength: 2000 },
          },
        },
        RunEvent: {
          type: 'object',
          required: ['id', 'seq', 't', 'type'],
          additionalProperties: true,
          properties: {
            id: { type: 'integer', description: 'The event id. Use it as `after`.' },
            seq: { type: 'integer', description: 'The position of the event in the run.' },
            t: { type: 'integer', description: 'The time from the start of the run, in milliseconds.' },
            type: {
              type: 'string',
              description: 'The event type. The other fields depend on the type.',
              enum: [
                'run.started',
                'node.started',
                'node.token',
                'node.tool_call',
                'node.tool_result',
                'node.retrying',
                'node.fallback',
                'node.completed',
                'node.failed',
                'node.skipped',
                'node.waiting',
                'node.log',
                'loop.revise',
                'loop.iteration',
                'subworkflow.node',
                'state.updated',
                'run.completed',
              ],
            },
            nodeId: { type: 'string' },
          },
        },
        EventPage: {
          type: 'object',
          required: ['events', 'next', 'done'],
          properties: {
            events: { type: 'array', items: ref('RunEvent') },
            next: { type: 'integer', description: 'The id of the last event of the page. Send it as `after`.' },
            done: { type: 'boolean', description: 'True when the run ended and there are no more events.' },
          },
        },
        Error: {
          type: 'object',
          required: ['error'],
          properties: {
            error: {
              type: 'object',
              required: ['code', 'message'],
              properties: {
                code: { type: 'string', enum: ['invalid_request', 'unauthorized', 'forbidden', 'not_found', 'conflict', 'too_large', 'error'] },
                message: { type: 'string' },
              },
            },
          },
        },
      },
    },
  };
}
