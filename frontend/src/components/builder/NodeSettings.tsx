'use client';

import { createContext, useContext, useId, useMemo, useState, type ReactNode } from 'react';
import { codeLanguages, defaultCode, modelProvider, type NodeOf, type WorkflowNode } from '@switchyard/shared';
import { describeCron } from '@/lib/cron';
import { codeLanguageLabel, kindLabel, type ConnectionOption, type ModelOption, type ToolOption, type WorkflowOption } from '@/lib/graph-edit';
import { NodeIcon } from '../icons';
import { ConditionList } from './ConditionFields';

type Props = {
  node: WorkflowNode;
  tools: ToolOption[];
  models: ModelOption[];
  connections: ConnectionOption[];
  workflows: WorkflowOption[];
  canEdit: boolean;
  demo: boolean;
  onChange: (next: WorkflowNode) => void;
  onDelete: () => void;
};

const DemoContext = createContext(false);

const personas = ['generic', 'triage', 'researcher', 'writer', 'reviewer'] as const;
const roles = ['approver', 'editor', 'owner'] as const;

function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: (id: string) => ReactNode }) {
  const id = useId();
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {children(id)}
      {hint && <p className="hint">{hint}</p>}
    </div>
  );
}

function KeyValues({
  label,
  value,
  keyLabel,
  valueLabel,
  onChange,
}: {
  label: string;
  value: Record<string, string>;
  keyLabel: string;
  valueLabel: string;
  onChange: (next: Record<string, string>) => void;
}) {
  const entries = Object.entries(value);
  const set = (i: number, k: string, v: string) => onChange(Object.fromEntries(entries.map((e, j) => (j === i ? [k, v] : e))));
  const add = () => {
    let k = 'key';
    for (let n = 2; k in value; n++) k = `key_${n}`;
    onChange({ ...value, [k]: '' });
  };
  return (
    <fieldset className="kv">
      <legend>{label}</legend>
      {entries.length === 0 && <p className="hint">None.</p>}
      {entries.map(([k, v], i) => (
        <div key={i} className="kv-row">
          <input type="text" aria-label={`${keyLabel} ${i + 1}`} value={k} onChange={(e) => set(i, e.target.value, v)} className="mono-input" />
          <input type="text" aria-label={`${valueLabel} ${i + 1}`} value={v} onChange={(e) => set(i, k, e.target.value)} />
          <button
            type="button"
            className="btn btn-sm icon-btn"
            aria-label={`Remove ${k || keyLabel}`}
            onClick={() => onChange(Object.fromEntries(entries.filter((_, j) => j !== i)))}
          >
            ×
          </button>
        </div>
      ))}
      <button type="button" className="btn btn-sm" onClick={add}>
        Add {keyLabel.toLowerCase()}
      </button>
    </fieldset>
  );
}

function RetryFields({ config, onChange }: { config: { retries: number; timeoutMs: number }; onChange: (c: { retries: number; timeoutMs: number }) => void }) {
  return (
    <div className="field-row">
      <Field label="Retries">
        {(id) => (
          <input id={id} type="number" min={0} max={5} value={config.retries} onChange={(e) => onChange({ ...config, retries: Number(e.target.value) })} />
        )}
      </Field>
      <Field label="Timeout (ms)">
        {(id) => (
          <input
            id={id}
            type="number"
            min={100}
            max={120000}
            step={1000}
            value={config.timeoutMs}
            onChange={(e) => onChange({ ...config, timeoutMs: Number(e.target.value) })}
          />
        )}
      </Field>
    </div>
  );
}

type AgentTuning = { temperature?: number; maxOutputTokens?: number; maxTurns?: number };

function optionalNumber(text: string): number | undefined {
  if (text.trim() === '') return undefined;
  const n = Number(text);
  return Number.isFinite(n) ? n : undefined;
}

function TuningFields({ config, real, onChange }: { config: AgentTuning; real: boolean; onChange: (c: AgentTuning) => void }) {
  return (
    <>
      {real && (
        <div className="field-row">
          <Field label="Temperature" hint="Empty uses the default of the provider.">
            {(id) => (
              <input
                id={id}
                type="number"
                min={0}
                max={2}
                step={0.1}
                value={config.temperature ?? ''}
                onChange={(e) => onChange({ ...config, temperature: optionalNumber(e.target.value) })}
              />
            )}
          </Field>
          <Field label="Output token limit" hint="Empty uses the default.">
            {(id) => (
              <input
                id={id}
                type="number"
                min={1}
                max={64000}
                step={256}
                value={config.maxOutputTokens ?? ''}
                onChange={(e) => onChange({ ...config, maxOutputTokens: optionalNumber(e.target.value) })}
              />
            )}
          </Field>
        </div>
      )}
      <Field label="Tool turns" hint="The maximum number of model calls in one attempt. The default is 4.">
        {(id) => (
          <input
            id={id}
            type="number"
            min={1}
            max={25}
            value={config.maxTurns ?? ''}
            placeholder="4"
            onChange={(e) => onChange({ ...config, maxTurns: optionalNumber(e.target.value) })}
          />
        )}
      </Field>
    </>
  );
}

function SchemaField({ value, onChange }: { value: Record<string, unknown> | undefined; onChange: (next: Record<string, unknown> | undefined) => void }) {
  const [text, setText] = useState(() => (value ? JSON.stringify(value, null, 2) : ''));
  const [problem, setProblem] = useState<string>();

  function update(next: string) {
    setText(next);
    if (next.trim() === '') {
      setProblem(undefined);
      onChange(undefined);
      return;
    }
    try {
      const parsed: unknown = JSON.parse(next);
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
        setProblem('The schema must be a JSON object.');
        return;
      }
      setProblem(undefined);
      onChange(parsed as Record<string, unknown>);
    } catch {
      setProblem('This text is not correct JSON. The last correct schema stays in use.');
    }
  }

  return (
    <Field
      label="Output schema"
      hint={problem ?? 'Optional JSON Schema. The agent must reply with JSON that matches it. An incorrect reply starts a retry.'}
    >
      {(id) => (
        <textarea
          id={id}
          rows={5}
          className="mono-input"
          value={text}
          aria-invalid={problem ? true : undefined}
          placeholder={'{ "type": "object", "required": ["category"], "properties": { "category": { "type": "string" } } }'}
          onChange={(e) => update(e.target.value)}
        />
      )}
    </Field>
  );
}

function timeZones(): string[] {
  try {
    return Intl.supportedValuesOf('timeZone');
  } catch {
    return ['UTC'];
  }
}

function ScheduleFields({ node, set }: { node: NodeOf<'schedule'>; set: (c: NodeOf<'schedule'>['config']) => void }) {
  const zones = useMemo(timeZones, []);
  const listId = useId();
  const c = node.config;
  const summary = describeCron(c.cron);
  return (
    <>
      <Field label="Cron expression" hint={<>Five fields: minute, hour, day of month, month, weekday. {summary !== c.cron && <strong>{summary}.</strong>}</>}>
        {(id) => <input id={id} type="text" className="mono-input" value={c.cron} onChange={(e) => set({ ...c, cron: e.target.value })} />}
      </Field>
      <Field label="Time zone">
        {(id) => (
          <>
            <input id={id} type="text" list={listId} value={c.timezone} onChange={(e) => set({ ...c, timezone: e.target.value })} />
            <datalist id={listId}>
              {zones.map((z) => (
                <option key={z} value={z} />
              ))}
            </datalist>
          </>
        )}
      </Field>
      <Field label="Run input" hint="Each scheduled run starts with this text as $input.text.">
        {(id) => <textarea id={id} rows={3} value={c.input.text} onChange={(e) => set({ ...c, input: { ...c.input, text: e.target.value } })} />}
      </Field>
    </>
  );
}

type Route = NodeOf<'router'>['config']['routes'][number];

function RouterFields({ node, set }: { node: NodeOf<'router'>; set: (c: NodeOf<'router'>['config']) => void }) {
  const c = node.config;
  const replaceRoute = (i: number, next: Route) => set({ ...c, routes: c.routes.map((r, j) => (j === i ? next : r)) });
  return (
    <>
      <Field label="Value to test" hint="A template, for example {{ $state.category }}.">
        {(id) => <input id={id} type="text" className="mono-input" value={c.value} onChange={(e) => set({ ...c, value: e.target.value })} />}
      </Field>
      <fieldset className="kv">
        <legend>Routes</legend>
        {c.routes.map((r, i) => {
          const withConditions = (r.conditions?.length ?? 0) > 0;
          const label = `Route ${i + 1}`;
          return (
            <div key={i} className="route-block">
              <div className="kv-row">
                <input type="text" aria-label={`${label} name`} value={r.route} onChange={(e) => replaceRoute(i, { ...r, route: e.target.value })} />
                <select
                  aria-label={`${label} test`}
                  value={withConditions ? 'conditions' : 'equals'}
                  onChange={(e) =>
                    replaceRoute(
                      i,
                      e.target.value === 'conditions'
                        ? { route: r.route, equals: '', match: 'all', conditions: [{ op: 'contains', compare: r.equals }] }
                        : { route: r.route, equals: r.conditions?.[0]?.compare ?? '' },
                    )
                  }
                >
                  <option value="equals">when the value is equal to</option>
                  <option value="conditions">when conditions are true</option>
                </select>
                <button
                  type="button"
                  className="btn btn-sm icon-btn"
                  aria-label={`Remove route ${r.route}`}
                  disabled={c.routes.length === 1}
                  onClick={() => set({ ...c, routes: c.routes.filter((_, j) => j !== i) })}
                >
                  ×
                </button>
              </div>
              {withConditions ? (
                <ConditionList
                  label={label}
                  match={r.match ?? 'all'}
                  conditions={r.conditions ?? []}
                  valuePlaceholder="Empty uses the value to test"
                  onChange={(next) => replaceRoute(i, { route: r.route, equals: '', match: next.match, conditions: next.conditions })}
                />
              ) : (
                <input type="text" aria-label={`${label} value`} value={r.equals} onChange={(e) => replaceRoute(i, { ...r, equals: e.target.value })} />
              )}
            </div>
          );
        })}
        <button
          type="button"
          className="btn btn-sm"
          onClick={() => {
            const n = c.routes.length + 1;
            set({ ...c, routes: [...c.routes, { route: `route_${n}`, equals: `route_${n}` }] });
          }}
        >
          Add route
        </button>
      </fieldset>
      <Field label="Default route" hint="The run takes this route when no route is true.">
        {(id) => <input id={id} type="text" value={c.defaultRoute} onChange={(e) => set({ ...c, defaultRoute: e.target.value })} />}
      </Field>
      <p className="hint">
        The run takes the first route that is true. A condition can compare text, compare numbers, test a regular expression or test for an empty value. Each route has its own output on the
        node. Drag from an output to connect that route.
      </p>
    </>
  );
}

function ModelRouterFields({ node, models, set }: { node: NodeOf<'model_router'>; models: ModelOption[]; set: (c: NodeOf<'model_router'>['config']) => void }) {
  const c = node.config;
  const demo = useContext(DemoContext);
  const setRoute = (i: number, patch: Partial<{ route: string; description: string }>) =>
    set({ ...c, routes: c.routes.map((r, j) => (j === i ? { ...r, ...patch } : r)) });
  return (
    <>
      <ModelFields model={c.model} modelName={c.modelName ?? ''} models={models} onChange={(next) => set({ ...c, model: next.model, modelName: next.modelName || undefined })} />
      {demo && c.model === 'simulated' && <p className="hint">The simulated model selects the route whose name and description have the most words in common with the input.</p>}
      <Field label="Input" hint="The text that the model reads. A template, for example {{ $input.text }}.">
        {(id) => <textarea id={id} rows={2} className="mono-input" value={c.input} onChange={(e) => set({ ...c, input: e.target.value })} />}
      </Field>
      <Field label="Instructions" hint="Optional. More rules for the selection.">
        {(id) => <textarea id={id} rows={2} value={c.instructions} onChange={(e) => set({ ...c, instructions: e.target.value })} />}
      </Field>
      <fieldset className="kv">
        <legend>Routes</legend>
        <div className="kv-row kv-head" aria-hidden="true">
          <span>Route</span>
          <span>When to use it</span>
          <span />
        </div>
        {c.routes.map((r, i) => (
          <div key={i} className="kv-row">
            <input type="text" aria-label={`Route ${i + 1} name`} value={r.route} maxLength={60} onChange={(e) => setRoute(i, { route: e.target.value })} />
            <input type="text" aria-label={`Route ${i + 1} description`} value={r.description} maxLength={500} onChange={(e) => setRoute(i, { description: e.target.value })} />
            <button
              type="button"
              className="btn btn-sm icon-btn"
              aria-label={`Remove route ${r.route}`}
              disabled={c.routes.length === 1}
              onClick={() => set({ ...c, routes: c.routes.filter((_, j) => j !== i) })}
            >
              ×
            </button>
          </div>
        ))}
        {c.routes.length < 20 && (
          <button type="button" className="btn btn-sm" onClick={() => set({ ...c, routes: [...c.routes, { route: `route_${c.routes.length + 1}`, description: '' }] })}>
            Add route
          </button>
        )}
      </fieldset>
      <Field label="Default route" hint="The run takes this route when the answer of the model is not one of the routes.">
        {(id) => <input id={id} type="text" value={c.defaultRoute} maxLength={60} onChange={(e) => set({ ...c, defaultRoute: e.target.value })} />}
      </Field>
      <RetryFields config={c} onChange={(r) => set({ ...c, ...r })} />
      <KeyValues label="Write to state" keyLabel="State key" valueLabel="Template" value={c.writeState} onChange={(writeState) => set({ ...c, writeState })} />
      <p className="hint">The output has route and reason. Each route has its own output on the node. Drag from an output to connect that route.</p>
    </>
  );
}

function modelLabel(m: ModelOption) {
  return `${m.label} (${modelProvider(m.provider)?.name ?? m.provider})`;
}

function ModelFields({ model, modelName, models, onChange }: { model: string; modelName: string; models: ModelOption[]; onChange: (next: { model: string; modelName: string }) => void }) {
  const demo = useContext(DemoContext);
  const selected = models.find((m) => m.id === model);
  const missing = model !== 'simulated' && !selected;
  const unset = !demo && model === 'simulated';
  const fallbackName = selected?.model ?? modelProvider(selected?.provider ?? '')?.defaultModel ?? '';
  return (
    <>
      <Field
        label="Model"
        hint={
          missing ? (
            'This model key is not in the workspace. Select a different model.'
          ) : models.length === 0 ? (
            <>
              Add a key on the <a href="/keys">Model keys</a> page{demo ? ' to use a real model.' : '. Then select the model here.'}
            </>
          ) : unset ? (
            'Select a model. The node cannot run without a model.'
          ) : undefined
        }
      >
        {(id) => (
          <select id={id} value={model} onChange={(e) => onChange({ model: e.target.value, modelName: '' })}>
            {demo && <option value="simulated">Simulated (no key, no cost)</option>}
            {unset && <option value="simulated">Select a model</option>}
            {missing && <option value={model}>Unknown key</option>}
            {models.map((m) => (
              <option key={m.id} value={m.id}>
                {modelLabel(m)}
              </option>
            ))}
          </select>
        )}
      </Field>
      {model !== 'simulated' && (
        <Field label="Model name" hint={fallbackName ? `Keep this field empty to use ${fallbackName}.` : 'The model id that the provider gives.'}>
          {(id) => (
            <input
              id={id}
              type="text"
              className="mono-input"
              value={modelName}
              maxLength={200}
              placeholder={fallbackName || modelProvider(selected?.provider ?? '')?.modelHint}
              onChange={(e) => onChange({ model, modelName: e.target.value })}
            />
          )}
        </Field>
      )}
    </>
  );
}

type Fallback = { model: string; modelName?: string };

function FallbackFields({ value, models, onChange }: { value: Fallback[]; models: ModelOption[]; onChange: (next: Fallback[] | undefined) => void }) {
  const demo = useContext(DemoContext);
  const update = (next: Fallback[]) => onChange(next.length > 0 ? next : undefined);
  return (
    <fieldset className="kv">
      <legend>Fallback models</legend>
      {value.length === 0 && <p className="hint">None. If the model fails, the node tries the same model again.</p>}
      {value.map((f, i) => (
        <div key={i} className="kv-row">
          <select
            aria-label={`Fallback model ${i + 1}`}
            value={f.model}
            onChange={(e) => update(value.map((x, j) => (j === i ? { model: e.target.value } : x)))}
          >
            {demo && <option value="simulated">Simulated</option>}
            {!demo && f.model === 'simulated' && <option value="simulated">Select a model</option>}
            {f.model !== 'simulated' && !models.some((m) => m.id === f.model) && <option value={f.model}>Unknown key</option>}
            {models.map((m) => (
              <option key={m.id} value={m.id}>
                {modelLabel(m)}
              </option>
            ))}
          </select>
          <input
            type="text"
            className="mono-input"
            aria-label={`Fallback model name ${i + 1}`}
            placeholder="Model name"
            value={f.modelName ?? ''}
            disabled={f.model === 'simulated'}
            maxLength={200}
            onChange={(e) => update(value.map((x, j) => (j === i ? { model: x.model, modelName: e.target.value || undefined } : x)))}
          />
          <button type="button" className="btn btn-sm icon-btn" aria-label={`Remove fallback model ${i + 1}`} onClick={() => update(value.filter((_, j) => j !== i))}>
            ×
          </button>
        </div>
      ))}
      {value.length < 3 && (
        <button type="button" className="btn btn-sm" disabled={!demo && models.length === 0} onClick={() => update([...value, { model: models[0]?.id ?? 'simulated' }])}>
          Add fallback model
        </button>
      )}
      {value.length > 0 && <p className="hint">If a model call fails, the next model in this list gets the request.</p>}
    </fieldset>
  );
}

function AgentFields({ node, tools, models, set }: { node: NodeOf<'agent'>; tools: ToolOption[]; models: ModelOption[]; set: (c: NodeOf<'agent'>['config']) => void }) {
  const c = node.config;
  const demo = useContext(DemoContext);
  return (
    <>
      <ModelFields model={c.model} modelName={c.modelName ?? ''} models={models} onChange={(next) => set({ ...c, model: next.model, modelName: next.modelName || undefined })} />
      <FallbackFields value={c.fallbacks ?? []} models={models} onChange={(fallbacks) => set({ ...c, fallbacks })} />
      {demo && c.model === 'simulated' && (
        <Field label="Persona" hint="The simulated model answers in the style of this persona.">
          {(id) => (
            <select id={id} value={c.persona} onChange={(e) => set({ ...c, persona: e.target.value as typeof c.persona })}>
              {personas.map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </select>
          )}
        </Field>
      )}
      <Field label="Instructions">
        {(id) => <textarea id={id} rows={3} value={c.instructions} onChange={(e) => set({ ...c, instructions: e.target.value })} />}
      </Field>
      <Field label="Prompt" hint="Use {{ $input.text }}, {{ $state.key }}, {{ $vars.name }} or {{ nodes.id.output }}.">
        {(id) => <textarea id={id} rows={3} className="mono-input" value={c.prompt} onChange={(e) => set({ ...c, prompt: e.target.value })} />}
      </Field>
      <fieldset className="kv">
        <legend>Tools the agent can call</legend>
        {tools.length === 0 && (
          <p className="hint">
            None. Add a custom tool or an MCP server on the <a href="/connectors">Connectors</a> page.
          </p>
        )}
        {tools.map((t) => (
          <label key={t.name} className="check">
            <input
              type="checkbox"
              checked={c.tools.includes(t.name)}
              onChange={(e) => set({ ...c, tools: e.target.checked ? [...c.tools, t.name] : c.tools.filter((x) => x !== t.name) })}
            />
            <span>
              <span className="mono">{t.name}</span>
              <span className="hint">{t.description}</span>
            </span>
          </label>
        ))}
      </fieldset>
      <SchemaField value={c.outputSchema} onChange={(outputSchema) => set({ ...c, outputSchema })} />
      <TuningFields config={c} real={!demo || c.model !== 'simulated'} onChange={(t) => set({ ...c, ...t })} />
      <RetryFields config={c} onChange={(r) => set({ ...c, ...r })} />
      <KeyValues label="Write to state" keyLabel="State key" valueLabel="Template" value={c.writeState} onChange={(writeState) => set({ ...c, writeState })} />
    </>
  );
}

function ToolFields({ node, tools, set }: { node: NodeOf<'tool'>; tools: ToolOption[]; set: (c: NodeOf<'tool'>['config']) => void }) {
  const c = node.config;
  const known = tools.some((t) => t.name === c.tool);
  return (
    <>
      <Field label="Tool" hint={tools.find((t) => t.name === c.tool)?.description}>
        {(id) => (
          <select id={id} value={c.tool} onChange={(e) => set({ ...c, tool: e.target.value })}>
            {!known && <option value={c.tool}>{c.tool || 'Choose a tool'}</option>}
            {tools.map((t) => (
              <option key={t.name} value={t.name}>
                {t.name}
              </option>
            ))}
          </select>
        )}
      </Field>
      <KeyValues label="Arguments" keyLabel="Argument" valueLabel="Template" value={c.args} onChange={(args) => set({ ...c, args })} />
      <RetryFields config={c} onChange={(r) => set({ ...c, ...r })} />
      <KeyValues label="Write to state" keyLabel="State key" valueLabel="Template" value={c.writeState} onChange={(writeState) => set({ ...c, writeState })} />
    </>
  );
}

const httpMethods = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const;

function HttpFields({ node, connections, set }: { node: NodeOf<'http'>; connections: ConnectionOption[]; set: (c: NodeOf<'http'>['config']) => void }) {
  const c = node.config;
  const selected = connections.find((k) => k.id === c.connectionId);
  return (
    <>
      <div className="field-row">
        <Field label="Method">
          {(id) => (
            <select id={id} value={c.method} onChange={(e) => set({ ...c, method: e.target.value as typeof c.method })}>
              {httpMethods.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
          )}
        </Field>
        <Field label="Connection">
          {(id) => (
            <select id={id} value={c.connectionId ?? ''} onChange={(e) => set({ ...c, connectionId: e.target.value || undefined })}>
              <option value="">None</option>
              {c.connectionId && !selected && <option value={c.connectionId}>Unknown connection</option>}
              {connections.map((k) => (
                <option key={k.id} value={k.id}>
                  {k.name}
                </option>
              ))}
            </select>
          )}
        </Field>
      </div>
      <Field
        label="URL"
        hint={
          selected
            ? `The worker adds the secret of ${selected.name}. The URL must be on https://${selected.host}.`
            : 'Templates are available, for example https://api.example.com/items/{{ $input.id }}. Add a connection on the Connectors page to send a secret.'
        }
      >
        {(id) => <input id={id} type="text" className="mono" value={c.url} maxLength={2000} onChange={(e) => set({ ...c, url: e.target.value })} />}
      </Field>
      <KeyValues label="Headers" keyLabel="Header" valueLabel="Template" value={c.headers} onChange={(headers) => set({ ...c, headers })} />
      <Field label="Body" hint="Keep it empty for no body. In a JSON body, each template goes in as a JSON value, thus quotes in the text are safe.">
        {(id) => <textarea id={id} rows={5} className="mono" value={c.body} onChange={(e) => set({ ...c, body: e.target.value })} placeholder={'{ "text": "{{ $input.text }}" }'} />}
      </Field>
      <RetryFields config={c} onChange={(r) => set({ ...c, ...r })} />
      <KeyValues label="Write to state" keyLabel="State key" valueLabel="Template" value={c.writeState} onChange={(writeState) => set({ ...c, writeState })} />
      <p className="hint">The output has status, headers and body. Use {'{{ nodes.' + node.id + '.output.body }}'} in a later node.</p>
    </>
  );
}

type CodeLanguage = NodeOf<'code'>['config']['language'];

const codeHint: Record<CodeLanguage, string> = {
  python: "Write a function with the name main. It gets ctx and returns a value that JSON can hold. ctx has input, state, vars and nodes. For example, ctx['nodes']['triage']['output'] is the output of the node triage.",
  javascript: 'Export a function with the name main. It gets ctx and returns a value that JSON can hold. ctx has input, state, vars and nodes. For example, ctx.nodes.triage.output is the output of the node triage. The code is an ES module, thus use import and not require.',
  typescript: 'Export a function with the name main. It gets ctx and returns a value that JSON can hold. ctx has input, state, vars and nodes. For example, ctx.nodes.triage.output is the output of the node triage. The sandbox removes the types and does not check them.',
};

const packageHint: Record<CodeLanguage, string> = {
  python: 'One package on each line, for example langchain or langchain==0.3.1. The sandbox installs them with pip before the code runs.',
  javascript: 'One package on each line, for example langchain or @langchain/core@0.3.0. The sandbox installs them with npm before the code runs.',
  typescript: 'One package on each line, for example langchain or @langchain/core@0.3.0. The sandbox installs them with npm before the code runs.',
};

type CodeSecret = NodeOf<'code'>['config']['secrets'][number];

const secretExample: Record<CodeLanguage, string> = {
  python: 'os.environ["OPENAI_API_KEY"]',
  javascript: 'process.env.OPENAI_API_KEY',
  typescript: 'process.env.OPENAI_API_KEY',
};

function SecretFields({
  value,
  language,
  models,
  connections,
  onChange,
}: {
  value: CodeSecret[];
  language: CodeLanguage;
  models: ModelOption[];
  connections: ConnectionOption[];
  onChange: (next: CodeSecret[]) => void;
}) {
  const set = (i: number, next: CodeSecret) => onChange(value.map((item, j) => (j === i ? next : item)));
  const empty = models.length === 0 && connections.length === 0;
  const add = () => {
    let name = 'API_KEY';
    for (let n = 2; value.some((item) => item.name === name); n++) name = `API_KEY_${n}`;
    const first = models[0] ? { kind: 'model' as const, id: models[0].id } : { kind: 'connection' as const, id: connections[0]?.id ?? '' };
    onChange([...value, { name, ...first }]);
  };
  return (
    <fieldset className="kv">
      <legend>Secrets</legend>
      {value.length === 0 && <p className="hint">None. The code gets no keys and no connections.</p>}
      {value.map((item, i) => {
        const known = item.kind === 'model' ? models.some((m) => m.id === item.id) : connections.some((c) => c.id === item.id);
        return (
          <div key={i} className="kv-row">
            <input
              type="text"
              aria-label={`Secret name ${i + 1}`}
              value={item.name}
              maxLength={64}
              className="mono-input"
              onChange={(e) => set(i, { ...item, name: e.target.value.toUpperCase().replace(/[^A-Z0-9_]/g, '_') })}
            />
            <select
              aria-label={`Secret source ${i + 1}`}
              value={`${item.kind}:${item.id}`}
              onChange={(e) => {
                const [kind, id] = e.target.value.split(':');
                set(i, { ...item, kind: kind as CodeSecret['kind'], id: id ?? '' });
              }}
            >
              {!known && <option value={`${item.kind}:${item.id}`}>Not available</option>}
              {models.length > 0 && (
                <optgroup label="Model keys">
                  {models.map((m) => (
                    <option key={m.id} value={`model:${m.id}`}>
                      {modelLabel(m)}
                    </option>
                  ))}
                </optgroup>
              )}
              {connections.length > 0 && (
                <optgroup label="Connections">
                  {connections.map((c) => (
                    <option key={c.id} value={`connection:${c.id}`}>
                      {c.name}
                    </option>
                  ))}
                </optgroup>
              )}
            </select>
            <button type="button" className="btn btn-sm icon-btn" aria-label={`Remove ${item.name || 'secret'}`} onClick={() => onChange(value.filter((_, j) => j !== i))}>
              ×
            </button>
          </div>
        );
      })}
      <button type="button" className="btn btn-sm" onClick={add} disabled={empty || value.length >= 10}>
        Add secret
      </button>
      <p className="hint">
        {empty
          ? 'Add a model key on the Models page or a connection on the Connectors page first.'
          : `The sandbox gets only these secrets, as environment variables. Read one with ${secretExample[language]}. A model key also gives NAME_BASE_URL and NAME_MODEL when the key has them. The code can send a secret to any address, thus give it only the secrets that it needs.`}
      </p>
    </fieldset>
  );
}

type CodeConfig = NodeOf<'code'>['config'];

const emptyParameters = { type: 'object', properties: {} };

function ToolModeFields({ config, set }: { config: CodeConfig; set: (c: CodeConfig) => void }) {
  const tool = config.tool;
  const [text, setText] = useState(JSON.stringify(tool?.parameters ?? emptyParameters, null, 2));
  const [problem, setProblem] = useState('');
  return (
    <fieldset className="kv">
      <legend>Tool for agents</legend>
      <label className="check">
        <input
          type="checkbox"
          checked={tool !== undefined}
          onChange={(e) => {
            const { tool: _tool, ...rest } = config;
            set(e.target.checked ? { ...rest, tool: { name: 'my_tool', description: 'Describe what the tool does.', parameters: emptyParameters } } : rest);
          }}
        />
        Use this code as a tool
      </label>
      {tool ? (
        <>
          <Field label="Tool name" hint="Small letters, digits and underscores. Agents of this workflow show the tool in their tool list.">
            {(id) => (
              <input
                id={id}
                type="text"
                className="mono"
                value={tool.name}
                maxLength={48}
                onChange={(e) => set({ ...config, tool: { ...tool, name: e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, '_') } })}
              />
            )}
          </Field>
          <Field label="Description" hint="The model reads this text to decide when to call the tool.">
            {(id) => <textarea id={id} rows={2} value={tool.description} maxLength={500} onChange={(e) => set({ ...config, tool: { ...tool, description: e.target.value } })} />}
          </Field>
          <Field label="Parameters" hint={problem || 'A JSON Schema of the arguments. The code gets the arguments as ctx input.'}>
            {(id) => (
              <textarea
                id={id}
                rows={6}
                className="mono"
                spellCheck={false}
                value={text}
                aria-invalid={problem ? true : undefined}
                onChange={(e) => {
                  setText(e.target.value);
                  try {
                    const parsed: unknown = JSON.parse(e.target.value);
                    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new Error('not an object');
                    setProblem('');
                    set({ ...config, tool: { ...tool, parameters: parsed as Record<string, unknown> } });
                  } catch {
                    setProblem('This text is not a JSON object. The last correct schema stays.');
                  }
                }}
              />
            )}
          </Field>
          <p className="hint">A tool does not run in the flow and has no connections. An agent that has this tool calls the code when the model asks for it.</p>
        </>
      ) : (
        <p className="hint">Off. The code runs as a step of the flow.</p>
      )}
    </fieldset>
  );
}

function CodeFields({
  node,
  models,
  connections,
  set,
}: {
  node: NodeOf<'code'>;
  models: ModelOption[];
  connections: ConnectionOption[];
  set: (c: NodeOf<'code'>['config']) => void;
}) {
  const c = node.config;
  const [packages, setPackages] = useState(c.packages.join('\n'));
  return (
    <>
      <Field label="Language">
        {(id) => (
          <select
            id={id}
            value={c.language}
            onChange={(e) => {
              const language = e.target.value as CodeLanguage;
              const untouched = !c.code.trim() || codeLanguages.some((known) => defaultCode[known] === c.code);
              set({ ...c, language, code: untouched ? defaultCode[language] : c.code });
            }}
          >
            {codeLanguages.map((language) => (
              <option key={language} value={language}>
                {codeLanguageLabel[language]}
              </option>
            ))}
          </select>
        )}
      </Field>
      <Field
        label="Code"
        hint={codeHint[c.language]}
      >
        {(id) => (
          <textarea
            id={id}
            rows={14}
            className="mono code-editor"
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            value={c.code}
            maxLength={50_000}
            onChange={(e) => set({ ...c, code: e.target.value })}
            onKeyDown={(e) => {
              if (e.key !== 'Tab' || e.shiftKey) return;
              e.preventDefault();
              const area = e.currentTarget;
              const { selectionStart, selectionEnd } = area;
              const indent = c.language === 'python' ? '    ' : '  ';
              const next = `${c.code.slice(0, selectionStart)}${indent}${c.code.slice(selectionEnd)}`;
              set({ ...c, code: next });
              requestAnimationFrame(() => area.setSelectionRange(selectionStart + indent.length, selectionStart + indent.length));
            }}
          />
        )}
      </Field>
      <Field label="Packages" hint={packageHint[c.language]}>
        {(id) => (
          <textarea
            id={id}
            rows={3}
            className="mono"
            spellCheck={false}
            value={packages}
            onChange={(e) => {
              setPackages(e.target.value);
              set({
                ...c,
                packages: e.target.value
                  .split('\n')
                  .map((line) => line.trim())
                  .filter(Boolean),
              });
            }}
          />
        )}
      </Field>
      <ToolModeFields config={c} set={set} />
      <SecretFields value={c.secrets} language={c.language} models={models} connections={connections} onChange={(secrets) => set({ ...c, secrets })} />
      <div className="field-row">
        <Field label="Time limit in seconds" hint="From 1 to 300.">
          {(id) => <input id={id} type="number" min={1} max={300} value={Math.round(c.timeoutMs / 1000)} onChange={(e) => set({ ...c, timeoutMs: Number(e.target.value) * 1000 })} />}
        </Field>
        <Field label="Memory limit in MB" hint="From 128 to 4096.">
          {(id) => <input id={id} type="number" min={128} max={4096} step={128} value={c.memoryMb} onChange={(e) => set({ ...c, memoryMb: Number(e.target.value) })} />}
        </Field>
      </div>
      <Field label="Retries" hint="The node tries again only after a sandbox problem. An error in your code does not start a retry.">
        {(id) => <input id={id} type="number" min={0} max={5} value={c.retries} onChange={(e) => set({ ...c, retries: Number(e.target.value) })} />}
      </Field>
      {!c.tool && <KeyValues label="Write to state" keyLabel="State key" valueLabel="Template" value={c.writeState} onChange={(writeState) => set({ ...c, writeState })} />}
      <p className="hint">
        {c.tool
          ? 'The code runs in an isolated sandbox, not on the worker. The value that main returns goes back to the model. The text that the code prints shows in the events of the agent.'
          : `The code runs in an isolated sandbox, not on the worker. The output of the node is the value that main returns. Use {{ nodes.${node.id}.output }} in a later node. The text that the code prints shows in the events of the run.`}
      </p>
      <p className="hint">
        {c.language === 'python'
          ? 'To show text while the code runs, call ctx.stream(text). To add the tokens of a model call to the run, call ctx.usage(input_tokens=120, output_tokens=40).'
          : 'To show text while the code runs, call ctx.stream(text). To add the tokens of a model call to the run, call ctx.usage({ inputTokens: 120, outputTokens: 40 }).'}
      </p>
    </>
  );
}

function SubworkflowFields({ node, workflows, set }: { node: NodeOf<'subworkflow'>; workflows: WorkflowOption[]; set: (c: NodeOf<'subworkflow'>['config']) => void }) {
  const c = node.config;
  const selected = workflows.find((w) => w.id === c.workflowId);
  const forEach = c.items !== undefined;
  return (
    <>
      <Field label="Workflow" hint="The node runs the current version of this workflow as one step.">
        {(id) => (
          <select id={id} value={c.workflowId} onChange={(e) => set({ ...c, workflowId: e.target.value })}>
            <option value="">Select a workflow</option>
            {c.workflowId && !selected && <option value={c.workflowId}>Unknown workflow</option>}
            {workflows.map((w) => (
              <option key={w.id} value={w.id}>
                {w.name}
              </option>
            ))}
          </select>
        )}
      </Field>
      <label className="check">
        <input
          type="checkbox"
          checked={forEach}
          onChange={(e) => set(e.target.checked ? { ...c, items: '{{ $input.items }}', input: '{{ $item }}' } : { ...c, items: undefined, input: '{{ $input }}', concurrency: 1 })}
        />
        <span>
          <span>Run one time for each item of a list</span>
          <span className="hint">Each item gets its own run of the workflow. The runs can be parallel.</span>
        </span>
      </label>
      {forEach && (
        <>
          <Field label="List" hint="A template that gives a list, for example {{ $input.items }}. JSON text of a list is also correct.">
            {(id) => <input id={id} type="text" className="mono-input" value={c.items ?? ''} maxLength={2000} onChange={(e) => set({ ...c, items: e.target.value })} />}
          </Field>
          <div className="field-row">
            <Field label="Maximum number of items" hint="The node fails if the list is longer.">
              {(id) => <input id={id} type="number" min={1} max={200} value={c.maxItems} onChange={(e) => set({ ...c, maxItems: Number(e.target.value) })} />}
            </Field>
            <Field label="Parallel runs" hint="From 1 to 8. With 1, the items run one after the other.">
              {(id) => <input id={id} type="number" min={1} max={8} value={c.concurrency} onChange={(e) => set({ ...c, concurrency: Number(e.target.value) })} />}
            </Field>
          </div>
        </>
      )}
      <Field
        label="Input"
        hint={
          forEach
            ? 'A template for the input of each run. {{ $item }} is the item and {{ $index }} is its position, from 0. An object goes in as it is. Text goes in as the text field.'
            : 'A template for the input of the workflow. An object goes in as it is. Text goes in as the text field.'
        }
      >
        {(id) => <textarea id={id} rows={3} className="mono" value={c.input} maxLength={20_000} onChange={(e) => set({ ...c, input: e.target.value })} />}
      </Field>
      <KeyValues label="Write to state" keyLabel="State key" valueLabel="Template" value={c.writeState} onChange={(writeState) => set({ ...c, writeState })} />
      <p className="hint">
        {forEach
          ? 'The output has count and results. The results have the same sequence as the list. '
          : 'The output of the node is the output of the workflow. '}
        Use {'{{ nodes.' + node.id + '.output }}'} in a later node.
      </p>
      <p className="hint">A workflow that has an approval node cannot run as a sub-workflow. Sub-workflows can be 3 levels deep.</p>
    </>
  );
}

function ConfigFields({
  node,
  tools,
  models,
  connections,
  workflows,
  onChange,
}: {
  node: WorkflowNode;
  tools: ToolOption[];
  models: ModelOption[];
  connections: ConnectionOption[];
  workflows: WorkflowOption[];
  onChange: (n: WorkflowNode) => void;
}) {
  switch (node.type) {
    case 'trigger':
      return (
        <Field label="Starts from" hint="Other software can also start a run with POST /api/v1/workflows/:id/runs and an API key. See the API reference at /docs/api.">
          {(id) => (
            <select id={id} value={node.config.kind} onChange={(e) => onChange({ ...node, config: { kind: e.target.value as 'manual' | 'webhook' } })}>
              <option value="manual">manual</option>
              <option value="webhook">webhook</option>
            </select>
          )}
        </Field>
      );
    case 'schedule':
      return <ScheduleFields node={node} set={(config) => onChange({ ...node, config })} />;
    case 'agent':
      return <AgentFields node={node} tools={tools} models={models} set={(config) => onChange({ ...node, config })} />;
    case 'tool':
      return <ToolFields node={node} tools={tools} set={(config) => onChange({ ...node, config })} />;
    case 'http':
      return <HttpFields node={node} connections={connections} set={(config) => onChange({ ...node, config })} />;
    case 'router':
      return <RouterFields node={node} set={(config) => onChange({ ...node, config })} />;
    case 'model_router':
      return <ModelRouterFields node={node} models={models} set={(config) => onChange({ ...node, config })} />;
    case 'foreach':
      return (
        <>
          <Field label="List" hint="A template that gives a list, for example {{ $input.items }} or {{ nodes.search.output.results }}. JSON text of a list is also correct.">
            {(id) => <input id={id} type="text" className="mono-input" value={node.config.items} maxLength={2000} onChange={(e) => onChange({ ...node, config: { ...node.config, items: e.target.value } })} />}
          </Field>
          <Field label="Maximum number of items" hint="The node fails if the list is longer.">
            {(id) => (
              <input
                id={id}
                type="number"
                min={1}
                max={200}
                value={node.config.maxItems}
                onChange={(e) => onChange({ ...node, config: { ...node.config, maxItems: Number(e.target.value) } })}
              />
            )}
          </Field>
          <p className="hint">
            Connect the each output to the first node of the body. Connect the last node of the body back to this node. Connect the done output to the node that runs after the last item.
          </p>
          <p className="hint">
            In the body, use {'{{ nodes.' + node.id + '.output.item }}'} and {'{{ nodes.' + node.id + '.output.index }}'}. After the loop, {'{{ nodes.' + node.id + '.output.results }}'} is the list of the
            outputs of the last node of the body. The items run one after the other.
          </p>
        </>
      );
    case 'loop':
      return (
        <>
          <fieldset className="kv">
            <legend>Stop when</legend>
            <ConditionList
              label="Stop condition"
              match={node.config.match}
              conditions={node.config.until}
              valuePlaceholder={'A template, for example {{ nodes.check.output.ok }}'}
              onChange={(next) => onChange({ ...node, config: { ...node.config, match: next.match, until: next.conditions } })}
            />
          </fieldset>
          <Field label="Maximum number of rounds" hint="The loop stops after this number of rounds, also when the condition is not true.">
            {(id) => (
              <input
                id={id}
                type="number"
                min={1}
                max={50}
                value={node.config.maxIterations}
                onChange={(e) => onChange({ ...node, config: { ...node.config, maxIterations: Number(e.target.value) } })}
              />
            )}
          </Field>
          <p className="hint">
            Connect the each output to the first node of the body. Connect the last node of the body back to this node. Connect the done output to the node that runs after the loop.
          </p>
          <p className="hint">
            The node tests the condition after each round. The condition can use the outputs of the body. In the body, {'{{ nodes.' + node.id + '.output.index }}'} is the number of the round, from 0.
            After the loop, the output has rounds, results and stopped.
          </p>
        </>
      );
    case 'subworkflow':
      return <SubworkflowFields node={node} workflows={workflows} set={(config) => onChange({ ...node, config })} />;
    case 'code':
      return <CodeFields node={node} models={models} connections={connections} set={(config) => onChange({ ...node, config })} />;
    case 'approval':
      return (
        <>
          <Field label="Message to the approver">
            {(id) => <textarea id={id} rows={2} value={node.config.message} onChange={(e) => onChange({ ...node, config: { ...node.config, message: e.target.value } })} />}
          </Field>
          <Field label="Who can decide">
            {(id) => (
              <select id={id} value={node.config.role} onChange={(e) => onChange({ ...node, config: { ...node.config, role: e.target.value as typeof node.config.role } })}>
                {roles.map((r) => (
                  <option key={r} value={r}>
                    {r}
                  </option>
                ))}
              </select>
            )}
          </Field>
          <Field label="Revisions on reject" hint="Send the work back from the rejected branch, up to this many times.">
            {(id) => (
              <input
                id={id}
                type="number"
                min={0}
                max={10}
                value={node.config.maxRevisions}
                onChange={(e) => onChange({ ...node, config: { ...node.config, maxRevisions: Number(e.target.value) } })}
              />
            )}
          </Field>
          <p className="hint">Connect the approved output forward. Connect the rejected output forward, or back to an earlier node to revise.</p>
        </>
      );
    case 'output':
      return (
        <Field label="Output template" hint="The final output of the run.">
          {(id) => <textarea id={id} rows={4} className="mono-input" value={node.config.template} onChange={(e) => onChange({ ...node, config: { template: e.target.value } })} />}
        </Field>
      );
    case 'note':
      return (
        <Field label="Note text">
          {(id) => <textarea id={id} rows={4} value={node.config.text} onChange={(e) => onChange({ ...node, config: { text: e.target.value } })} />}
        </Field>
      );
  }
}

export function NodeSettings({ node, tools, models, connections, workflows, canEdit, demo, onChange, onDelete }: Props) {
  return (
    <form className="node-settings" onSubmit={(e) => e.preventDefault()} aria-label={`${node.name} settings`}>
      <div className="node-settings-head">
        <NodeIcon type={node.type} />
        <span className="muted" style={{ fontSize: 13 }}>{kindLabel[node.type]}</span>
        <span className="chip" title="Node id. Templates use it in {{ nodes.id.output }}.">{node.id}</span>
      </div>
      <fieldset disabled={!canEdit} className="node-settings-body">
        {node.type !== 'note' && (
          <Field label="Name">
            {(id) => <input id={id} type="text" value={node.name} maxLength={80} onChange={(e) => onChange({ ...node, name: e.target.value })} />}
          </Field>
        )}
        <DemoContext.Provider value={demo}>
          <ConfigFields node={node} tools={tools} models={models} connections={connections} workflows={workflows} onChange={onChange} />
        </DemoContext.Provider>
        <div>
          <button type="button" className="btn btn-sm btn-danger" onClick={onDelete}>
            Delete node
          </button>
        </div>
      </fieldset>
    </form>
  );
}
