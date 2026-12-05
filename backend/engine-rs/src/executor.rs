use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use indexmap::IndexMap;
use serde_json::{json, Map, Number, Value};

use crate::code::{CodeEvent, CodeFeed, CodeRequest, CodeRunner, CodeSecret};
use crate::conditions::{conditions_of, test_group};
use crate::graph::{
    code_tool_name, is_error_edge, is_flow_node, is_loop_edge, is_loop_kind, loop_body,
    validate_graph, GraphError,
};
use crate::provider::{
    approx_tokens, ChatMessage, GenerateRequest, Provider, ProviderMap, RetryableErr, Simulated,
    ToolSpec,
};
use crate::rng::{between, derive_seed, mulberry32, SeedPart};
use crate::schema::{ChaosSettings, WorkflowEdge, WorkflowGraph, WorkflowNode};
use crate::schema_check::{check_schema, schema_instruction, strip_code_fence};
use crate::template::{resolve_body, resolve_string, resolve_template};
use crate::tools::{is_builtin, run_tool, tool_specs, ToolHost, HTTP_TOOL};

const PRICE_INPUT: f64 = 3.0 / 1_000_000.0;
const PRICE_OUTPUT: f64 = 15.0 / 1_000_000.0;
const MAX_DEPTH: usize = 3;
const MAX_CODE_TOKENS: i64 = 1_000_000_000;

#[derive(Clone, Debug, Default)]
pub struct Tokens {
    pub input: i64,
    pub output: i64,
}

#[derive(Clone, Debug)]
pub struct NodeRecord {
    pub status: String,
    pub output: Option<Value>,
    pub attempts: i64,
    pub error: Option<String>,
}

#[derive(Clone, Debug, Default)]
pub struct LoopState {
    pub index: i64,
    pub items: Vec<Value>,
    pub results: Vec<Value>,
    pub finished: bool,
    pub stopped: Option<String>,
}

#[derive(Clone, Debug)]
pub struct RunSnapshot {
    pub nodes: IndexMap<String, NodeRecord>,
    pub edges: IndexMap<String, String>,
    pub state: Map<String, Value>,
    pub tokens: Tokens,
    pub steps: i64,
    pub revisions: IndexMap<String, i64>,
    pub loops: IndexMap<String, LoopState>,
    pub extra_steps: i64,
}

#[derive(Clone, Debug)]
struct LoopInfo {
    body: Vec<String>,
    result_from: String,
    allowance: i64,
}

#[derive(Clone, Debug)]
pub struct ApprovalDecision {
    pub decision: String,
    pub comment: Option<String>,
    pub by: Option<String>,
    pub iteration: Option<i64>,
}

impl ApprovalDecision {
    fn to_value(&self) -> Value {
        let mut m = Map::new();
        m.insert("decision".into(), json!(self.decision));
        if let Some(c) = &self.comment {
            m.insert("comment".into(), json!(c));
        }
        if let Some(b) = &self.by {
            m.insert("by".into(), json!(b));
        }
        if let Some(i) = self.iteration {
            m.insert("iteration".into(), json!(i));
        }
        Value::Object(m)
    }
}

pub struct Limits {
    pub max_steps: i64,
    pub max_tokens: i64,
}

impl Default for Limits {
    fn default() -> Self {
        Limits {
            max_steps: 50,
            max_tokens: 200_000,
        }
    }
}

pub struct ExecuteOptions<'a> {
    pub graph: &'a WorkflowGraph,
    pub input: Value,
    pub vars: Value,
    pub snapshot: Option<RunSnapshot>,
    pub approvals: IndexMap<String, ApprovalDecision>,
    pub seed: i64,
    pub chaos: ChaosSettings,
    pub limits: Limits,
}

#[derive(Default)]
pub struct Hooks<'a> {
    pub providers: ProviderMap,
    pub tools: Option<Box<dyn ToolHost>>,
    pub workflows: HashMap<String, WorkflowGraph>,
    pub code: Option<Box<dyn CodeRunner>>,
    pub on_event: Option<&'a mut dyn FnMut(&Value)>,
    pub cancel: Option<Arc<AtomicBool>>,
}

#[derive(Clone, Debug)]
pub struct RunResult {
    pub status: String,
    pub snapshot: RunSnapshot,
    pub output: Option<Value>,
    pub error: Option<String>,
    pub tokens: i64,
    pub cost_usd: f64,
    pub events: Vec<Value>,
}

#[derive(Clone, Copy)]
struct Shared<'s> {
    providers: &'s ProviderMap,
    tool_host: Option<&'s dyn ToolHost>,
    workflows: &'s HashMap<String, WorkflowGraph>,
    code: Option<&'s dyn CodeRunner>,
    cancel: Option<&'s AtomicBool>,
}

struct RunErr {
    message: String,
    retryable: bool,
}

enum Taken {
    All,
    None,
    Error,
    LoopEach,
    LoopDone,
    Router(String),
    Approval(String),
}

enum Outcome {
    Done { output: Option<Value>, taken: Taken },
    Waiting { message: String },
}

pub fn js_number(x: f64) -> Value {
    if x.is_finite() && x.fract() == 0.0 && x.abs() < 9e15 {
        Value::Number(Number::from(x as i64))
    } else {
        Number::from_f64(x)
            .map(Value::Number)
            .unwrap_or(Value::Null)
    }
}

fn round6(x: f64) -> f64 {
    format!("{x:.6}").parse().unwrap_or(x)
}

fn persona_str(node: &WorkflowNode) -> String {
    if let WorkflowNode::Agent { config, .. } = node {
        serde_json::to_value(config.persona)
            .ok()
            .and_then(|v| v.as_str().map(str::to_string))
            .unwrap_or_else(|| "generic".into())
    } else {
        "generic".into()
    }
}

struct Engine<'a, 's> {
    graph: &'a WorkflowGraph,
    order: Vec<String>,
    forward: Vec<WorkflowEdge>,
    node_index: HashMap<String, usize>,
    loop_back: HashMap<String, (String, i64)>,
    loops: HashMap<String, LoopInfo>,
    input: Value,
    vars: Value,
    approvals: IndexMap<String, ApprovalDecision>,
    seed: i64,
    chaos: ChaosSettings,
    max_steps: i64,
    max_tokens: i64,
    snap: RunSnapshot,
    events: Vec<Value>,
    failure: Option<String>,
    waiting: bool,
    cancelled: bool,
    shared: Shared<'s>,
    depth: usize,
    on_event: Option<&'a mut dyn FnMut(&Value)>,
}

pub fn execute_run(opts: ExecuteOptions) -> Result<RunResult, GraphError> {
    execute_run_with(opts, Hooks::default())
}

pub fn execute_run_with<'a>(
    opts: ExecuteOptions<'a>,
    hooks: Hooks<'a>,
) -> Result<RunResult, GraphError> {
    let Hooks {
        providers,
        tools,
        workflows,
        code,
        on_event,
        cancel,
    } = hooks;
    let shared = Shared {
        providers: &providers,
        tool_host: tools.as_deref(),
        workflows: &workflows,
        code: code.as_deref(),
        cancel: cancel.as_deref(),
    };
    start(opts, shared, on_event, 0)
}

fn start<'a>(
    opts: ExecuteOptions<'a>,
    shared: Shared<'_>,
    on_event: Option<&'a mut dyn FnMut(&Value)>,
    depth: usize,
) -> Result<RunResult, GraphError> {
    let order = validate_graph(opts.graph)?;

    let live: Vec<&WorkflowNode> = opts
        .graph
        .nodes
        .iter()
        .filter(|n| is_flow_node(n))
        .collect();
    let mut node_index: HashMap<String, usize> = HashMap::new();
    for (i, n) in opts.graph.nodes.iter().enumerate() {
        if is_flow_node(n) {
            node_index.insert(n.id().to_string(), i);
        }
    }

    let forward: Vec<WorkflowEdge> = opts
        .graph
        .edges
        .iter()
        .filter(|e| !is_loop_edge(e))
        .cloned()
        .collect();

    let mut loop_back: HashMap<String, (String, i64)> = HashMap::new();
    for e in &opts.graph.edges {
        if !is_loop_edge(e) {
            continue;
        }
        if !live
            .iter()
            .any(|n| n.id() == e.source && n.kind() == "approval")
        {
            continue;
        }
        let max_revisions = match opts.graph.nodes.iter().find(|n| n.id() == e.source) {
            Some(WorkflowNode::Approval { config, .. }) => config.max_revisions,
            _ => 0,
        };
        loop_back.insert(e.source.clone(), (e.target.clone(), max_revisions));
    }

    let mut loops: HashMap<String, LoopInfo> = HashMap::new();
    let forward_refs: Vec<&WorkflowEdge> = forward.iter().collect();
    for n in &live {
        if !is_loop_kind(n.kind()) {
            continue;
        }
        let body = loop_body(&forward_refs, n.id());
        let result_from = opts
            .graph
            .edges
            .iter()
            .find(|e| {
                is_loop_edge(e)
                    && e.target == n.id()
                    && !live
                        .iter()
                        .any(|m| m.id() == e.source && m.kind() == "approval")
            })
            .map(|e| e.source.clone())
            .unwrap_or_default();
        let allowance = 1 + body
            .iter()
            .filter_map(|id| live.iter().find(|m| m.id() == id))
            .map(|m| 1 + retries_of(m))
            .sum::<i64>();
        loops.insert(
            n.id().to_string(),
            LoopInfo {
                body,
                result_from,
                allowance,
            },
        );
    }

    let resumed = opts.snapshot.is_some();
    let mut snap = opts.snapshot.unwrap_or_else(|| RunSnapshot {
        nodes: IndexMap::new(),
        edges: IndexMap::new(),
        state: state_from_graph(opts.graph),
        tokens: Tokens::default(),
        steps: 0,
        revisions: IndexMap::new(),
        loops: IndexMap::new(),
        extra_steps: 0,
    });
    for n in &live {
        let id = n.id().to_string();
        let reset = match snap.nodes.get(&id) {
            None => true,
            Some(r) => r.status == "running" || r.status == "waiting",
        };
        if reset {
            let attempts = snap.nodes.get(&id).map(|r| r.attempts).unwrap_or(0);
            snap.nodes.insert(
                id,
                NodeRecord {
                    status: "pending".into(),
                    output: None,
                    attempts,
                    error: None,
                },
            );
        }
    }

    let mut engine = Engine {
        graph: opts.graph,
        order,
        forward,
        node_index,
        loop_back,
        loops,
        input: opts.input,
        vars: opts.vars,
        approvals: opts.approvals,
        seed: opts.seed,
        chaos: opts.chaos,
        max_steps: opts.limits.max_steps,
        max_tokens: opts.limits.max_tokens,
        snap,
        events: Vec::new(),
        failure: None,
        waiting: false,
        cancelled: false,
        shared,
        depth,
        on_event,
    };
    Ok(engine.run(resumed))
}

fn state_from_graph(graph: &WorkflowGraph) -> Map<String, Value> {
    graph.state.clone()
}

impl Engine<'_, '_> {
    fn node(&self, id: &str) -> &WorkflowNode {
        &self.graph.nodes[self.node_index[id]]
    }

    fn emit(&mut self, typ: &str, fields: Vec<(&str, Value)>) {
        let mut m = Map::new();
        m.insert("type".into(), json!(typ));
        for (k, v) in fields {
            m.insert(k.into(), v);
        }
        m.insert("t".into(), json!(0));
        let event = Value::Object(m);
        if let Some(sink) = self.on_event.as_mut() {
            sink(&event);
        }
        self.events.push(event);
    }

    fn is_cancelled(&self) -> bool {
        self.shared
            .cancel
            .map(|flag| flag.load(Ordering::Relaxed))
            .unwrap_or(false)
    }

    fn total_tokens(&self) -> i64 {
        self.snap.tokens.input + self.snap.tokens.output
    }

    fn cost(&self) -> f64 {
        self.snap.tokens.input as f64 * PRICE_INPUT + self.snap.tokens.output as f64 * PRICE_OUTPUT
    }

    fn scope(&self) -> Value {
        let mut nodes = Map::new();
        for (id, rec) in &self.snap.nodes {
            let mut o = Map::new();
            o.insert("output".into(), rec.output.clone().unwrap_or(Value::Null));
            nodes.insert(id.clone(), Value::Object(o));
        }
        let mut m = Map::new();
        m.insert("$input".into(), self.input.clone());
        m.insert("$state".into(), Value::Object(self.snap.state.clone()));
        m.insert("$vars".into(), self.vars.clone());
        m.insert("nodes".into(), Value::Object(nodes));
        Value::Object(m)
    }

    fn incoming(&self, id: &str) -> Vec<&WorkflowEdge> {
        self.forward.iter().filter(|e| e.target == id).collect()
    }

    fn run(&mut self, resumed: bool) -> RunResult {
        self.emit("run.started", vec![("resumed", json!(resumed))]);

        while self.failure.is_none() && !self.cancelled {
            if self.is_cancelled() {
                self.cancelled = true;
                break;
            }
            let mut batch: Vec<String> = Vec::new();
            let mut progressed = true;
            while progressed {
                progressed = false;
                for id in self.order.clone() {
                    if self.snap.nodes.get(&id).map(|r| r.status.as_str()) != Some("pending") {
                        continue;
                    }
                    if batch.contains(&id) {
                        continue;
                    }
                    let inc: Vec<WorkflowEdge> = self.incoming(&id).into_iter().cloned().collect();
                    if !inc.iter().all(|e| self.snap.edges.contains_key(&e.id)) {
                        continue;
                    }
                    if !inc.is_empty()
                        && inc.iter().all(|e| {
                            self.snap.edges.get(&e.id).map(String::as_str) == Some("skipped")
                        })
                    {
                        self.set_status(&id, "skipped");
                        self.resolve_outgoing(&id, &Taken::None);
                        self.emit(
                            "node.skipped",
                            vec![
                                ("nodeId", json!(id)),
                                ("reason", json!("No incoming path was taken.")),
                            ],
                        );
                        progressed = true;
                        continue;
                    }
                    self.set_status(&id, "running");
                    batch.push(id);
                }
            }
            if batch.is_empty() {
                if self.advance_loops() {
                    continue;
                }
                break;
            }
            for id in batch {
                if self.is_cancelled() {
                    self.cancelled = true;
                    break;
                }
                self.run_body(&id);
            }
        }

        let tokens = self.total_tokens();
        let cost_usd = round6(self.cost());

        if self.cancelled {
            return RunResult {
                status: "cancelled".to_string(),
                snapshot: self.snap.clone(),
                output: None,
                error: None,
                tokens,
                cost_usd,
                events: self.events.clone(),
            };
        }

        let (status, output, error) = if let Some(f) = self.failure.clone() {
            self.emit(
                "run.completed",
                vec![
                    ("status", json!("failed")),
                    ("error", json!(f)),
                    ("tokens", json!(tokens)),
                    ("costUsd", js_number(cost_usd)),
                ],
            );
            ("failed".to_string(), None, Some(f))
        } else if self.waiting {
            self.emit(
                "run.completed",
                vec![
                    ("status", json!("waiting")),
                    ("tokens", json!(tokens)),
                    ("costUsd", js_number(cost_usd)),
                ],
            );
            ("waiting".to_string(), None, None)
        } else {
            let finished_output = |id: &&String| {
                self.node(id).kind() == "output"
                    && self.snap.nodes.get(*id).map(|r| r.status.as_str()) == Some("done")
            };
            let in_a_body = |id: &&String| self.loops.values().any(|info| info.body.contains(*id));
            let last_output = self
                .order
                .iter()
                .rfind(|id| finished_output(id) && !in_a_body(id))
                .or_else(|| self.order.iter().rfind(finished_output))
                .and_then(|id| self.snap.nodes.get(id).and_then(|r| r.output.clone()));
            let mut fields = vec![("status", json!("succeeded"))];
            if let Some(o) = &last_output {
                fields.push(("output", o.clone()));
            }
            fields.push(("tokens", json!(tokens)));
            fields.push(("costUsd", js_number(cost_usd)));
            self.emit("run.completed", fields);
            ("succeeded".to_string(), last_output, None)
        };

        RunResult {
            status,
            snapshot: self.snap.clone(),
            output,
            error,
            tokens,
            cost_usd,
            events: self.events.clone(),
        }
    }

    fn set_status(&mut self, id: &str, status: &str) {
        if let Some(rec) = self.snap.nodes.get_mut(id) {
            rec.status = status.into();
        }
    }

    fn resolve_outgoing(&mut self, id: &str, taken: &Taken) {
        let edges: Vec<WorkflowEdge> = self
            .forward
            .iter()
            .filter(|e| e.source == id)
            .cloned()
            .collect();
        for e in edges {
            let each = e.route.as_deref() == Some("each");
            match taken {
                Taken::LoopEach if !each => continue,
                Taken::LoopDone if each => continue,
                _ => {}
            }
            let val = if taken_matches(taken, &e) {
                "taken"
            } else {
                "skipped"
            };
            self.snap.edges.insert(e.id.clone(), val.into());
        }
    }

    fn policy(&self, node: &WorkflowNode) -> i64 {
        retries_of(node)
    }

    fn status_of(&self, id: &str) -> &str {
        self.snap
            .nodes
            .get(id)
            .map(|r| r.status.as_str())
            .unwrap_or("pending")
    }

    fn settled(&self, id: &str) -> bool {
        matches!(self.status_of(id), "done" | "skipped" | "failed")
            && !self.snap.loops.contains_key(id)
    }

    fn advance_loops(&mut self) -> bool {
        let active: Vec<String> = self.snap.loops.keys().cloned().collect();
        let mut advanced = false;
        for id in active {
            let Some(info) = self.loops.get(&id).cloned() else {
                continue;
            };
            let Some(state) = self.snap.loops.get(&id) else {
                continue;
            };
            if state.finished || self.status_of(&id) != "done" {
                continue;
            }
            if !info.body.iter().all(|member| self.settled(member)) {
                continue;
            }
            let result = self
                .snap
                .nodes
                .get(&info.result_from)
                .and_then(|r| r.output.clone())
                .unwrap_or(Value::Null);
            let stop = match self.loop_stop(&id) {
                Ok(stop) => stop,
                Err(message) => {
                    self.fail_node(&id, message);
                    return false;
                }
            };
            let last = stop.is_some();
            if let Some(state) = self.snap.loops.get_mut(&id) {
                state.results.push(result);
                if last {
                    state.finished = true;
                    state.stopped = stop;
                } else {
                    state.index += 1;
                }
            }
            if !last {
                self.reset_body(&id, &info);
            }
            self.snap.extra_steps += 1;
            self.set_status(&id, "pending");
            advanced = true;
        }
        advanced
    }

    fn loop_stop(&self, id: &str) -> Result<Option<String>, String> {
        let Some(state) = self.snap.loops.get(id) else {
            return Ok(Some("items".into()));
        };
        match self.node(id) {
            WorkflowNode::Loop { config, .. } => {
                let any = config.match_.to_string() == "any";
                if test_group(any, &conditions_of(&config.until), None, &self.scope())? {
                    return Ok(Some("condition".into()));
                }
                if state.index + 1 >= config.max_iterations.get() as i64 {
                    return Ok(Some("limit".into()));
                }
                Ok(None)
            }
            _ => Ok((state.index + 1 >= state.items.len() as i64).then(|| "items".into())),
        }
    }

    fn run_loop(&mut self, id: &str) -> Outcome {
        let allowance = self.loops.get(id).map(|l| l.allowance).unwrap_or(1);
        let state = match self.snap.loops.get(id).cloned() {
            Some(state) if state.finished => {
                self.snap.loops.shift_remove(id);
                return Outcome::Done {
                    output: Some(json!({
                        "rounds": state.results.len(),
                        "results": state.results,
                        "stopped": state.stopped,
                    })),
                    taken: Taken::LoopDone,
                };
            }
            Some(state) => state,
            None => {
                let state = LoopState::default();
                self.snap.loops.insert(id.to_string(), state.clone());
                state
            }
        };
        self.snap.extra_steps += allowance;
        self.emit(
            "loop.iteration",
            vec![("nodeId", json!(id)), ("index", json!(state.index))],
        );
        Outcome::Done {
            output: Some(json!({ "index": state.index })),
            taken: Taken::LoopEach,
        }
    }

    fn reset_body(&mut self, id: &str, info: &LoopInfo) {
        for member in &info.body {
            self.snap.nodes.insert(
                member.clone(),
                NodeRecord {
                    status: "pending".into(),
                    output: None,
                    attempts: 0,
                    error: None,
                },
            );
            self.snap.loops.shift_remove(member);
        }
        let stale: Vec<String> = self
            .forward
            .iter()
            .filter(|e| {
                info.body.contains(&e.source)
                    || (e.source == id && e.route.as_deref() == Some("each"))
            })
            .map(|e| e.id.clone())
            .collect();
        for edge_id in stale {
            self.snap.edges.shift_remove(&edge_id);
        }
    }

    fn run_foreach(&mut self, id: &str) -> Result<Outcome, RunErr> {
        let node = self.node(id).clone();
        let WorkflowNode::Foreach { config, .. } = &node else {
            unreachable!()
        };
        let allowance = self.loops.get(id).map(|l| l.allowance).unwrap_or(1);
        if let Some(state) = self.snap.loops.get(id).cloned() {
            let count = state.items.len() as i64;
            if state.finished {
                self.snap.loops.shift_remove(id);
                return Ok(Outcome::Done {
                    output: Some(json!({ "count": count, "results": state.results })),
                    taken: Taken::LoopDone,
                });
            }
            return Ok(self.start_iteration(id, &state, allowance));
        }
        let scope = self.scope();
        let items = list_of(resolve_template(&config.items, &scope)).ok_or_else(|| RunErr {
            message: format!("{} did not give a list.", config.items.as_str()),
            retryable: false,
        })?;
        let limit = config.max_items.get() as usize;
        if items.len() > limit {
            return Err(RunErr {
                message: format!(
                    "The list has {} items. The limit of this node is {limit}.",
                    items.len()
                ),
                retryable: false,
            });
        }
        if items.is_empty() {
            return Ok(Outcome::Done {
                output: Some(json!({ "count": 0, "results": [] })),
                taken: Taken::Router("done".into()),
            });
        }
        let state = LoopState {
            index: 0,
            items,
            results: Vec::new(),
            finished: false,
            stopped: None,
        };
        self.snap.loops.insert(id.to_string(), state.clone());
        Ok(self.start_iteration(id, &state, allowance))
    }

    fn start_iteration(&mut self, id: &str, state: &LoopState, allowance: i64) -> Outcome {
        let count = state.items.len() as i64;
        self.snap.extra_steps += allowance;
        self.emit(
            "loop.iteration",
            vec![
                ("nodeId", json!(id)),
                ("index", json!(state.index)),
                ("count", json!(count)),
            ],
        );
        let item = state
            .items
            .get(state.index as usize)
            .cloned()
            .unwrap_or(Value::Null);
        Outcome::Done {
            output: Some(json!({ "item": item, "index": state.index, "count": count })),
            taken: Taken::LoopEach,
        }
    }

    fn code_event(&mut self, id: &str, feed: &mut CodeFeed, event: CodeEvent) {
        match event {
            CodeEvent::Log(log) => {
                if let Some(log) = feed.log(log) {
                    self.emit(
                        "node.log",
                        vec![
                            ("nodeId", json!(id)),
                            ("stream", json!(log.stream)),
                            ("text", json!(log.text)),
                        ],
                    );
                }
            }
            CodeEvent::Text(text) => {
                if let Some(text) = feed.text(text) {
                    self.emit(
                        "node.token",
                        vec![("nodeId", json!(id)), ("text", json!(text))],
                    );
                }
            }
            CodeEvent::Usage {
                input_tokens,
                output_tokens,
            } => {
                self.snap.tokens.input += input_tokens.clamp(0, MAX_CODE_TOKENS);
                self.snap.tokens.output += output_tokens.clamp(0, MAX_CODE_TOKENS);
            }
        }
    }

    fn code_tool(&self, name: &str) -> Option<WorkflowNode> {
        self.graph
            .nodes
            .iter()
            .find(|node| code_tool_name(node) == Some(name))
            .cloned()
    }

    fn exec_code(
        &mut self,
        id: &str,
        code: &WorkflowNode,
        args: Option<&Value>,
    ) -> Result<Value, RunErr> {
        let WorkflowNode::Code { config, .. } = code else {
            unreachable!()
        };
        let runner = self.shared.code.ok_or_else(|| RunErr {
            message: "Code nodes are not available. The worker has no sandbox service.".into(),
            retryable: false,
        })?;
        let mut context = self.scope();
        if let Some(map) = context.as_object_mut() {
            for (from, to) in [("$input", "input"), ("$state", "state"), ("$vars", "vars")] {
                let value = map.remove(from).unwrap_or(Value::Null);
                map.insert(to.into(), value);
            }
            if let Some(args) = args {
                map.insert("input".into(), args.clone());
            }
        }
        let request = CodeRequest {
            node_id: code.id().to_string(),
            language: config.language.to_string(),
            code: config.code.to_string(),
            packages: config.packages.iter().map(|p| p.to_string()).collect(),
            secrets: config
                .secrets
                .iter()
                .map(|secret| CodeSecret {
                    name: secret.name.to_string(),
                    kind: secret.kind.to_string(),
                    id: secret.id.to_string(),
                })
                .collect(),
            context,
            timeout_ms: config.timeout_ms,
            memory_mb: config.memory_mb,
        };
        let mut feed = CodeFeed::default();
        let live = args.is_none();
        let finished = runner.run(&request, &mut |event| {
            if live || !matches!(event, CodeEvent::Text(_)) {
                self.code_event(id, &mut feed, event)
            }
        });
        let (logs, finished) = match finished {
            Ok(result) => (result.logs, Ok(result.output)),
            Err(failure) => (
                failure.logs,
                Err(RunErr {
                    message: failure.message,
                    retryable: failure.retryable,
                }),
            ),
        };
        for log in logs {
            self.code_event(id, &mut feed, CodeEvent::Log(log));
        }
        if self.total_tokens() > self.max_tokens {
            return Err(RunErr {
                message: format!("Token budget of {} exceeded.", self.max_tokens),
                retryable: false,
            });
        }
        finished
    }

    fn run_code(&mut self, id: &str) -> Result<Outcome, RunErr> {
        let node = self.node(id).clone();
        let WorkflowNode::Code { config, .. } = &node else {
            unreachable!()
        };
        let output = self.exec_code(id, &node, None)?;
        self.write_state(&config.write_state.clone(), &Some(output.clone()));
        Ok(Outcome::Done {
            output: Some(output),
            taken: Taken::All,
        })
    }

    fn run_subworkflow(&mut self, id: &str, attempt: i64) -> Result<Outcome, RunErr> {
        let node = self.node(id).clone();
        let WorkflowNode::Subworkflow { config, .. } = &node else {
            unreachable!()
        };
        let fatal = |message: String| RunErr {
            message,
            retryable: false,
        };
        if self.depth >= MAX_DEPTH {
            return Err(fatal(format!(
                "A sub-workflow can be at most {MAX_DEPTH} levels deep."
            )));
        }
        let shared = self.shared;
        let child = shared
            .workflows
            .get(config.workflow_id.as_str())
            .ok_or_else(|| {
                fatal("The workflow of this node was not found. Select a workflow again.".into())
            })?;
        let scope = self.scope();
        let items = match config.items.as_ref().filter(|tpl| !tpl.is_empty()) {
            Some(tpl) => Some(
                list_of(resolve_template(tpl, &scope))
                    .ok_or_else(|| fatal(format!("{} did not give a list.", tpl.as_str())))?,
            ),
            None => None,
        };
        let inputs: Vec<Value> = match &items {
            None => vec![child_input(resolve_template(&config.input, &scope))],
            Some(list) => {
                let limit = config.max_items.get() as usize;
                if list.len() > limit {
                    return Err(fatal(format!(
                        "The list has {} items. The limit of this node is {limit}.",
                        list.len()
                    )));
                }
                list.iter()
                    .enumerate()
                    .map(|(index, item)| {
                        let mut local = scope.clone();
                        local["$item"] = item.clone();
                        local["$index"] = json!(index);
                        child_input(resolve_template(&config.input, &local))
                    })
                    .collect()
            }
        };

        let width = if items.is_some() {
            config.concurrency.get() as usize
        } else {
            1
        };
        let base_seed = self.seed as u32;
        let depth = self.depth + 1;
        let max_steps = self.max_steps;
        let vars = self.vars.clone();
        let chaos = self.chaos.clone();
        let mut outputs: Vec<Value> = Vec::new();
        let mut index = 0usize;
        for chunk in inputs.chunks(width.max(1)) {
            if self.is_cancelled() {
                self.cancelled = true;
                return Err(fatal("The run was cancelled.".into()));
            }
            let budget = self.max_tokens - self.total_tokens();
            let first = index;
            let run_one = |offset: usize, input: &Value| {
                let seed = derive_seed(
                    base_seed,
                    &seed_parts(id, &[attempt.into(), "sub".into(), (first + offset).into()]),
                );
                start(
                    ExecuteOptions {
                        graph: child,
                        input: input.clone(),
                        vars: vars.clone(),
                        snapshot: None,
                        approvals: IndexMap::new(),
                        seed: seed as i64,
                        chaos: chaos.clone(),
                        limits: Limits {
                            max_steps,
                            max_tokens: budget,
                        },
                    },
                    shared,
                    None,
                    depth,
                )
            };
            let finished: Vec<Result<RunResult, GraphError>> = if chunk.len() == 1 {
                vec![run_one(0, &chunk[0])]
            } else {
                std::thread::scope(|threads| {
                    let run_one = &run_one;
                    let handles: Vec<_> = chunk
                        .iter()
                        .enumerate()
                        .map(|(offset, input)| threads.spawn(move || run_one(offset, input)))
                        .collect();
                    handles
                        .into_iter()
                        .map(|handle| {
                            handle.join().unwrap_or_else(|_| {
                                Err(GraphError("A sub-workflow run stopped.".into()))
                            })
                        })
                        .collect()
                })
            };
            let mut problem: Option<String> = None;
            for result in finished {
                let position = index;
                index += 1;
                let label = |message: &str| match &items {
                    Some(_) => format!("Item {position}: {message}"),
                    None => message.to_string(),
                };
                let result = match result {
                    Ok(result) => result,
                    Err(e) => {
                        problem
                            .get_or_insert(label(&format!("The sub-workflow is not valid. {e}")));
                        continue;
                    }
                };
                self.snap.tokens.input += result.snapshot.tokens.input;
                self.snap.tokens.output += result.snapshot.tokens.output;
                for event in &result.events {
                    let status = match event.get("type").and_then(Value::as_str) {
                        Some("node.completed") => "done",
                        Some("node.failed") => "failed",
                        _ => continue,
                    };
                    let child_id = event.get("nodeId").and_then(Value::as_str).unwrap_or("");
                    let name = child
                        .nodes
                        .iter()
                        .find(|n| n.id() == child_id)
                        .map(|n| n.name().to_string())
                        .unwrap_or_else(|| child_id.to_string());
                    let mut fields = vec![
                        ("nodeId", json!(id)),
                        ("name", json!(name)),
                        ("status", json!(status)),
                    ];
                    if items.is_some() {
                        fields.push(("index", json!(position)));
                    }
                    self.emit("subworkflow.node", fields);
                }
                match result.status.as_str() {
                    "succeeded" => outputs.push(result.output.unwrap_or(Value::Null)),
                    "waiting" => {
                        problem.get_or_insert(label(
                            "The sub-workflow stopped at an approval node. A sub-workflow cannot wait for an approval.",
                        ));
                    }
                    "cancelled" => {
                        self.cancelled = true;
                        problem.get_or_insert("The run was cancelled.".into());
                    }
                    _ => {
                        problem.get_or_insert(label(
                            result
                                .error
                                .as_deref()
                                .unwrap_or("The sub-workflow failed."),
                        ));
                    }
                }
            }
            if self.total_tokens() > self.max_tokens {
                return Err(fatal(format!(
                    "Token budget of {} exceeded.",
                    self.max_tokens
                )));
            }
            if let Some(message) = problem {
                return Err(fatal(message));
            }
        }

        let output = match &items {
            Some(_) => json!({ "count": outputs.len(), "results": outputs }),
            None => outputs.into_iter().next().unwrap_or(Value::Null),
        };
        self.write_state(&config.write_state.clone(), &Some(output.clone()));
        Ok(Outcome::Done {
            output: Some(output),
            taken: Taken::All,
        })
    }

    fn run_body(&mut self, id: &str) {
        let retries = self.policy(self.node(id));
        let mut attempt = 0;
        loop {
            attempt += 1;
            self.snap.steps += 1;
            if self.snap.steps > self.max_steps + self.snap.extra_steps {
                self.fail_node(id, format!("Step budget of {} exceeded.", self.max_steps));
                return;
            }
            if let Some(rec) = self.snap.nodes.get_mut(id) {
                rec.attempts = attempt;
            }
            self.emit(
                "node.started",
                vec![("nodeId", json!(id)), ("attempt", json!(attempt))],
            );
            match self.run_node(id, attempt) {
                Ok(outcome) => {
                    self.handle_outcome(id, outcome);
                    return;
                }
                Err(e) if e.retryable && attempt <= retries => {
                    let jitter_seed = derive_seed(
                        self.seed as u32,
                        &seed_parts(id, &[attempt.into(), "jitter".into()]),
                    );
                    let mut rng = mulberry32(jitter_seed);
                    let delay =
                        250.0 * 2f64.powi((attempt - 1) as i32) + between(&mut rng, 0.0, 100.0);
                    self.emit(
                        "node.retrying",
                        vec![
                            ("nodeId", json!(id)),
                            ("attempt", json!(attempt)),
                            ("error", json!(e.message)),
                            ("delayMs", json!(delay as i64)),
                        ],
                    );
                }
                Err(e) => {
                    if self.has_error_branch(id) && self.total_tokens() <= self.max_tokens {
                        self.handle_failure(id, e.message);
                    } else {
                        self.fail_node(id, e.message);
                    }
                    return;
                }
            }
        }
    }

    fn has_error_branch(&self, id: &str) -> bool {
        self.forward
            .iter()
            .any(|e| e.source == id && is_error_edge(e))
    }

    fn handle_failure(&mut self, id: &str, message: String) {
        let output = json!({ "error": message });
        if let Some(rec) = self.snap.nodes.get_mut(id) {
            rec.status = "failed".into();
            rec.error = Some(message.clone());
            rec.output = Some(output);
        }
        self.resolve_outgoing(id, &Taken::Error);
        self.emit(
            "node.failed",
            vec![
                ("nodeId", json!(id)),
                ("error", json!(message)),
                ("handled", json!(true)),
            ],
        );
    }

    fn fail_node(&mut self, id: &str, message: String) {
        if let Some(rec) = self.snap.nodes.get_mut(id) {
            rec.status = "failed".into();
            rec.error = Some(message.clone());
        }
        if self.failure.is_none() {
            self.failure = Some(format!("{}: {}", self.node(id).name(), message));
        }
        self.emit(
            "node.failed",
            vec![("nodeId", json!(id)), ("error", json!(message))],
        );
    }

    fn run_node(&mut self, id: &str, attempt: i64) -> Result<Outcome, RunErr> {
        let node = self.node(id).clone();
        match &node {
            WorkflowNode::Trigger { .. } | WorkflowNode::Schedule { .. } => Ok(Outcome::Done {
                output: Some(self.input.clone()),
                taken: Taken::All,
            }),
            WorkflowNode::Agent { .. } => self.run_agent(id, attempt),
            WorkflowNode::Tool { config, .. } => {
                let scope = self.scope();
                let mut args = Map::new();
                for (k, tpl) in &config.args {
                    args.insert(
                        k.clone(),
                        resolve_template(tpl, &scope).unwrap_or(Value::Null),
                    );
                }
                let seed = derive_seed(self.seed as u32, &seed_parts(id, &[attempt.into()]));
                let output = self.call_tool(id, &config.tool, &Value::Object(args), seed)?;
                self.write_state(&config.write_state.clone(), &Some(output.clone()));
                Ok(Outcome::Done {
                    output: Some(output),
                    taken: Taken::All,
                })
            }
            WorkflowNode::Http { config, .. } => {
                let scope = self.scope();
                let mut headers = Map::new();
                for (k, tpl) in &config.headers {
                    headers.insert(k.clone(), Value::String(resolve_string(tpl, &scope)));
                }
                let mut args = Map::new();
                args.insert("method".into(), json!(config.method.to_string()));
                args.insert("url".into(), json!(resolve_string(&config.url, &scope)));
                args.insert("headers".into(), Value::Object(headers));
                args.insert("timeoutMs".into(), json!(config.timeout_ms));
                if let Some(body) = resolve_body(&config.body, &scope) {
                    args.insert("body".into(), body);
                }
                if let Some(connection) = &config.connection_id {
                    if !connection.is_empty() {
                        args.insert("connectionId".into(), json!(connection.to_string()));
                    }
                }
                let seed = derive_seed(self.seed as u32, &seed_parts(id, &[attempt.into()]));
                let output = self.call_tool(id, HTTP_TOOL, &Value::Object(args), seed)?;
                self.write_state(&config.write_state.clone(), &Some(output.clone()));
                Ok(Outcome::Done {
                    output: Some(output),
                    taken: Taken::All,
                })
            }
            WorkflowNode::Router { config, .. } => {
                let scope = self.scope();
                let value = resolve_string(&config.value, &scope);
                let mut route = config.default_route.clone();
                for r in &config.routes {
                    let hit = if r.conditions.is_empty() {
                        r.equals == value
                    } else {
                        let any =
                            r.match_.as_ref().map(|m| m.to_string()) == Some("any".to_string());
                        test_group(
                            any,
                            &conditions_of(&r.conditions),
                            Some(&config.value),
                            &scope,
                        )
                        .map_err(|message| RunErr {
                            message,
                            retryable: false,
                        })?
                    };
                    if hit {
                        route = r.route.clone();
                        break;
                    }
                }
                let out = json!({ "value": value, "route": route });
                Ok(Outcome::Done {
                    output: Some(out),
                    taken: Taken::Router(route),
                })
            }
            WorkflowNode::ModelRouter { .. } => self.run_model_router(id, attempt),
            WorkflowNode::Foreach { .. } => self.run_foreach(id),
            WorkflowNode::Loop { .. } => Ok(self.run_loop(id)),
            WorkflowNode::Subworkflow { .. } => self.run_subworkflow(id, attempt),
            WorkflowNode::Code { .. } => self.run_code(id),
            WorkflowNode::Approval { config, .. } => {
                let decision = self.approvals.get(id);
                let current = self.snap.revisions.get(id).copied().unwrap_or(0);
                match decision {
                    Some(d) if d.iteration.unwrap_or(0) == current => Ok(Outcome::Done {
                        output: Some(d.to_value()),
                        taken: Taken::Approval(d.decision.clone()),
                    }),
                    _ => Ok(Outcome::Waiting {
                        message: config.message.clone(),
                    }),
                }
            }
            WorkflowNode::Output { config, .. } => {
                let scope = self.scope();
                let output = resolve_template(&config.template, &scope);
                Ok(Outcome::Done {
                    output,
                    taken: Taken::All,
                })
            }
            WorkflowNode::Note { .. } => Ok(Outcome::Done {
                output: None,
                taken: Taken::None,
            }),
        }
    }

    fn run_agent(&mut self, id: &str, attempt: i64) -> Result<Outcome, RunErr> {
        let node = self.node(id).clone();
        let WorkflowNode::Agent { config, .. } = &node else {
            unreachable!()
        };
        let mut chain: Vec<(String, String)> = vec![(
            config.model.clone(),
            config
                .model_name
                .as_ref()
                .map(|m| m.to_string())
                .unwrap_or_default(),
        )];
        for fallback in &config.fallbacks {
            chain.push((
                fallback.model.to_string(),
                fallback
                    .model_name
                    .as_ref()
                    .map(|m| m.to_string())
                    .unwrap_or_default(),
            ));
        }
        let mut active = 0usize;
        let simulated = Simulated;
        let scope = self.scope();
        let persona = persona_str(&node);
        let output_schema: Option<Value> = if config.output_schema.is_empty() {
            None
        } else {
            Some(Value::Object(config.output_schema.clone()))
        };
        let mut system = resolve_string(&config.instructions, &scope);
        if let Some(schema) = &output_schema {
            if !system.is_empty() {
                system.push_str("\n\n");
            }
            system.push_str(&schema_instruction(schema));
        }
        let mut specs = Vec::new();
        for name in config.tools.iter() {
            match self.code_tool(name) {
                Some(WorkflowNode::Code { config: code, .. }) => {
                    if let Some(tool) = &code.tool {
                        specs.push(ToolSpec {
                            name: tool.name.to_string(),
                            description: tool.description.to_string(),
                            parameters: Some(Value::Object(tool.parameters.clone())),
                        });
                    }
                }
                _ => specs.extend(tool_specs(
                    std::slice::from_ref(name),
                    self.shared.tool_host,
                )),
            }
        }
        let revision: i64 = self.snap.revisions.values().sum();
        let mut messages = vec![ChatMessage::User {
            content: resolve_string(&config.prompt, &scope),
        }];
        let mut text = String::new();
        let max_turns = config.max_turns.map(|n| n.get() as i64).unwrap_or(4);
        for turn in 0..max_turns {
            let mut calls = Vec::new();
            text.clear();
            let events = loop {
                let (model, model_name) = &chain[active];
                let mut parts = vec![SeedPart::from(id), attempt.into(), turn.into()];
                if revision > 0 {
                    parts.push(revision.into());
                }
                if active > 0 {
                    parts.push("fallback".into());
                    parts.push((active as i64).into());
                }
                let gen_seed = derive_seed(self.seed as u32, &parts);
                let req = GenerateRequest {
                    persona: &persona,
                    system: system.clone(),
                    messages: &messages,
                    tools: &specs,
                    model: model_name,
                    temperature: config.temperature,
                    max_output_tokens: config.max_output_tokens.map(|n| n.get() as i64),
                    output_schema: output_schema.as_ref(),
                    seed: gen_seed,
                };
                let generated = if model == "simulated" {
                    simulated.generate(&req, &self.chaos)
                } else {
                    match self.shared.providers.get(model) {
                        Some(provider) => provider.generate(&req, &self.chaos),
                        None => Err(RetryableErr {
                            message: format!("No provider is configured for \"{model}\"."),
                            code: "not_configured".into(),
                            retryable: false,
                        }),
                    }
                };
                match generated {
                    Ok(events) => break events,
                    Err(err) => {
                        if active + 1 >= chain.len() {
                            return Err(RunErr {
                                message: err.message,
                                retryable: err.retryable,
                            });
                        }
                        active += 1;
                        self.emit(
                            "node.fallback",
                            vec![
                                ("nodeId", json!(id)),
                                ("index", json!(active)),
                                ("error", json!(err.message)),
                            ],
                        );
                    }
                }
            };
            for ev in events {
                match ev {
                    crate::provider::StreamEvent::Text(t) => {
                        text.push_str(&t);
                        self.emit(
                            "node.token",
                            vec![("nodeId", json!(id)), ("text", json!(t))],
                        );
                    }
                    crate::provider::StreamEvent::ToolCall(c) => calls.push(c),
                    crate::provider::StreamEvent::Usage {
                        input_tokens,
                        output_tokens,
                    } => {
                        self.snap.tokens.input += input_tokens;
                        self.snap.tokens.output += output_tokens;
                        if self.total_tokens() > self.max_tokens {
                            return Err(RunErr {
                                message: format!("Token budget of {} exceeded.", self.max_tokens),
                                retryable: false,
                            });
                        }
                    }
                    crate::provider::StreamEvent::Done => {}
                }
            }
            if calls.is_empty() {
                break;
            }
            messages.push(ChatMessage::Assistant {
                content: text.clone(),
                tool_calls: calls.clone(),
            });
            for (i, call) in calls.iter().enumerate() {
                let tseed = derive_seed(
                    self.seed as u32,
                    &seed_parts(id, &[attempt.into(), turn.into(), "tool".into(), i.into()]),
                );
                if call.name == HTTP_TOOL || !config.tools.contains(&call.name) {
                    return Err(RunErr {
                        message: format!(
                            "The model called \"{}\", but this agent does not have that tool.",
                            call.name
                        ),
                        retryable: false,
                    });
                }
                let result = self.call_tool(id, &call.name, &call.args, tseed)?;
                messages.push(ChatMessage::Tool {
                    content: serde_json::to_string(&result).unwrap(),
                    tool_call_id: call.id.clone(),
                });
            }
        }

        let mut output = json!({ "text": text });
        if let Some(schema) = &output_schema {
            output =
                serde_json::from_str::<Value>(strip_code_fence(&text)).map_err(|_| RunErr {
                    message: "Model returned malformed JSON".into(),
                    retryable: true,
                })?;
            if let Some(problem) = check_schema(&output, schema) {
                return Err(RunErr {
                    message: format!("The output does not match the schema at {problem}"),
                    retryable: true,
                });
            }
        } else if text.trim().starts_with('{') {
            match serde_json::from_str::<Value>(&text) {
                Ok(v) => output = v,
                Err(_) => {
                    return Err(RunErr {
                        message: "Model returned malformed JSON".into(),
                        retryable: true,
                    })
                }
            }
        }
        self.write_state(&config.write_state.clone(), &Some(output.clone()));
        Ok(Outcome::Done {
            output: Some(output),
            taken: Taken::All,
        })
    }

    fn run_model_router(&mut self, id: &str, attempt: i64) -> Result<Outcome, RunErr> {
        let node = self.node(id).clone();
        let WorkflowNode::ModelRouter { config, .. } = &node else {
            unreachable!()
        };
        let scope = self.scope();
        let input = resolve_string(&config.input, &scope);
        let default_route = config.default_route.to_string();
        let mut names: Vec<String> = Vec::new();
        let mut listing = String::new();
        for r in &config.routes {
            let name = r.route.to_string();
            listing.push_str(&format!("- {name}"));
            if !r.description.trim().is_empty() {
                listing.push_str(&format!(": {}", r.description.trim()));
            }
            listing.push('\n');
            if !names.contains(&name) {
                names.push(name);
            }
        }
        if !names.contains(&default_route) {
            listing.push_str(&format!(
                "- {default_route}: Use this route when no other route applies.\n"
            ));
            names.push(default_route.clone());
        }
        let schema = json!({
            "type": "object",
            "required": ["route"],
            "properties": {
                "route": { "type": "string", "enum": names },
                "reason": { "type": "string" },
            },
        });
        let mut system = resolve_string(&config.instructions, &scope);
        if !system.is_empty() {
            system.push_str("\n\n");
        }
        system.push_str(&format!(
            "Select the one route that applies to the input. Give a short reason.\nRoutes:\n{listing}\n{}",
            schema_instruction(&schema)
        ));
        let seed = derive_seed(
            self.seed as u32,
            &seed_parts(id, &[attempt.into(), "route".into()]),
        );

        let mut text = String::new();
        if config.model == "simulated" {
            let mut rng = mulberry32(seed);
            let lo = self.chaos.latency_ms.0 as f64;
            let hi = self.chaos.latency_ms.1 as f64;
            let _ = between(&mut rng, lo, hi);
            if rng() < self.chaos.failure_rate {
                return Err(RunErr {
                    message: "Simulated rate limit (429)".into(),
                    retryable: true,
                });
            }
            let route = simulated_route(&input, config, &default_route);
            text = json!({ "route": route }).to_string();
            self.snap.tokens.input += approx_tokens(&system) + approx_tokens(&input);
            self.snap.tokens.output += approx_tokens(&text);
            self.emit(
                "node.token",
                vec![("nodeId", json!(id)), ("text", json!(text))],
            );
        } else {
            let messages = vec![ChatMessage::User {
                content: input.clone(),
            }];
            let model_name = config
                .model_name
                .as_ref()
                .map(|m| m.to_string())
                .unwrap_or_default();
            let req = GenerateRequest {
                persona: "generic",
                system,
                messages: &messages,
                tools: &[],
                model: &model_name,
                temperature: None,
                max_output_tokens: None,
                output_schema: Some(&schema),
                seed,
            };
            let events = match self.shared.providers.get(&config.model) {
                Some(provider) => provider.generate(&req, &self.chaos),
                None => Err(RetryableErr {
                    message: format!("No provider is configured for \"{}\".", config.model),
                    code: "not_configured".into(),
                    retryable: false,
                }),
            }
            .map_err(|err| RunErr {
                message: err.message,
                retryable: err.retryable,
            })?;
            for ev in events {
                match ev {
                    crate::provider::StreamEvent::Text(t) => {
                        text.push_str(&t);
                        self.emit(
                            "node.token",
                            vec![("nodeId", json!(id)), ("text", json!(t))],
                        );
                    }
                    crate::provider::StreamEvent::Usage {
                        input_tokens,
                        output_tokens,
                    } => {
                        self.snap.tokens.input += input_tokens;
                        self.snap.tokens.output += output_tokens;
                    }
                    _ => {}
                }
            }
        }
        if self.total_tokens() > self.max_tokens {
            return Err(RunErr {
                message: format!("Token budget of {} exceeded.", self.max_tokens),
                retryable: false,
            });
        }

        let answer = serde_json::from_str::<Value>(strip_code_fence(&text)).ok();
        let picked = answer
            .as_ref()
            .and_then(|a| a.get("route"))
            .and_then(Value::as_str)
            .map(str::to_string)
            .unwrap_or_else(|| text.trim().to_string());
        let known = names.contains(&picked);
        let route = if known { picked } else { default_route };
        let mut out = Map::new();
        out.insert("route".into(), json!(route));
        if let Some(reason) = answer
            .as_ref()
            .and_then(|a| a.get("reason"))
            .and_then(Value::as_str)
        {
            out.insert("reason".into(), json!(reason));
        }
        if !known {
            out.insert("fallback".into(), json!(true));
        }
        let output = Value::Object(out);
        self.write_state(&config.write_state.clone(), &Some(output.clone()));
        Ok(Outcome::Done {
            output: Some(output),
            taken: Taken::Router(route),
        })
    }

    fn call_tool(
        &mut self,
        id: &str,
        name: &str,
        args: &Value,
        seed: u32,
    ) -> Result<Value, RunErr> {
        let code_tool = self.code_tool(name);
        let hosted = self
            .shared
            .tool_host
            .is_some_and(|h| h.spec(name).is_some());
        if code_tool.is_none() && !is_builtin(name) && !hosted {
            return Err(RunErr {
                message: format!("Unknown tool \"{name}\"."),
                retryable: false,
            });
        }
        self.emit(
            "node.tool_call",
            vec![
                ("nodeId", json!(id)),
                ("tool", json!(name)),
                ("args", args.clone()),
            ],
        );
        let mut rng = mulberry32(seed);
        let lo = self.chaos.latency_ms.0 as f64 / 2.0;
        let hi = self.chaos.latency_ms.1 as f64 / 2.0;
        let _ = between(&mut rng, lo, hi);
        if rng() < self.chaos.failure_rate {
            self.emit(
                "node.tool_result",
                vec![
                    ("nodeId", json!(id)),
                    ("tool", json!(name)),
                    ("ok", json!(false)),
                    ("ms", json!(0)),
                ],
            );
            return Err(RunErr {
                message: format!("{name} returned 429 (simulated)"),
                retryable: true,
            });
        }
        let outcome = if let Some(code) = &code_tool {
            self.exec_code(id, code, Some(args))
        } else if is_builtin(name) {
            run_tool(name, args).map_err(|e| RunErr {
                message: e.0,
                retryable: false,
            })
        } else {
            match self.shared.tool_host.and_then(|h| h.run(name, args)) {
                Some(result) => result.map_err(|e| RunErr {
                    message: e.message,
                    retryable: e.retryable,
                }),
                None => Err(RunErr {
                    message: format!("Unknown tool \"{name}\"."),
                    retryable: false,
                }),
            }
        };
        let result = match outcome {
            Ok(result) => result,
            Err(err) => {
                self.emit(
                    "node.tool_result",
                    vec![
                        ("nodeId", json!(id)),
                        ("tool", json!(name)),
                        ("ok", json!(false)),
                        ("ms", json!(0)),
                    ],
                );
                return Err(err);
            }
        };
        self.emit(
            "node.tool_result",
            vec![
                ("nodeId", json!(id)),
                ("tool", json!(name)),
                ("ok", json!(true)),
                ("ms", json!(0)),
            ],
        );
        Ok(result)
    }

    fn write_state(&mut self, writes: &IndexMap<String, String>, output: &Option<Value>) {
        for (key, tpl) in writes {
            let mut scope = self.scope();
            if let Value::Object(map) = &mut scope {
                map.insert("output".into(), output.clone().unwrap_or(Value::Null));
            }
            let value = resolve_template(tpl, &scope);
            match &value {
                Some(v) => {
                    self.snap.state.insert(key.clone(), v.clone());
                    self.emit(
                        "state.updated",
                        vec![("key", json!(key)), ("value", v.clone())],
                    );
                }
                None => {
                    self.snap.state.insert(key.clone(), Value::Null);
                    self.emit("state.updated", vec![("key", json!(key))]);
                }
            }
        }
    }

    fn handle_outcome(&mut self, id: &str, outcome: Outcome) {
        match outcome {
            Outcome::Waiting { message } => {
                self.set_status(id, "waiting");
                self.waiting = true;
                self.emit(
                    "node.waiting",
                    vec![("nodeId", json!(id)), ("message", json!(message))],
                );
            }
            Outcome::Done { output, taken } => {
                if self.node(id).kind() == "approval" {
                    if let Some((target_id, max_revisions)) = self.loop_back.get(id).cloned() {
                        let rejected = output
                            .as_ref()
                            .and_then(|o| o.get("decision"))
                            .and_then(Value::as_str)
                            == Some("rejected");
                        let rev = self.snap.revisions.get(id).copied().unwrap_or(0);
                        if rejected && rev < max_revisions {
                            self.emit_completed(id, &output);
                            self.snap.revisions.insert(id.to_string(), rev + 1);
                            let body = self.loop_body(id, &target_id);
                            for bid in &body {
                                self.snap.nodes.insert(
                                    bid.clone(),
                                    NodeRecord {
                                        status: "pending".into(),
                                        output: None,
                                        attempts: 0,
                                        error: None,
                                    },
                                );
                            }
                            let to_clear: Vec<String> = self
                                .forward
                                .iter()
                                .filter(|e| body.contains(&e.source) && body.contains(&e.target))
                                .map(|e| e.id.clone())
                                .collect();
                            for eid in to_clear {
                                self.snap.edges.shift_remove(&eid);
                            }
                            for bid in &body {
                                if let Some(info) = self.loops.get(bid).cloned() {
                                    self.snap.loops.shift_remove(bid);
                                    self.reset_body(bid, &info);
                                }
                            }
                            self.emit(
                                "loop.revise",
                                vec![
                                    ("approvalId", json!(id)),
                                    ("targetId", json!(target_id)),
                                    ("revision", json!(rev + 1)),
                                ],
                            );
                            return;
                        }
                    }
                }
                self.set_status(id, "done");
                if let Some(rec) = self.snap.nodes.get_mut(id) {
                    rec.output = output.clone();
                }
                self.resolve_outgoing(id, &taken);
                self.emit_completed(id, &output);
            }
        }
    }

    fn emit_completed(&mut self, id: &str, output: &Option<Value>) {
        let tokens = self.total_tokens();
        let mut fields = vec![("nodeId", json!(id))];
        if let Some(o) = output {
            fields.push(("output", o.clone()));
        }
        fields.push(("tokens", json!(tokens)));
        fields.push(("ms", json!(0)));
        self.emit("node.completed", fields);
    }

    fn loop_body(&self, approval_id: &str, target_id: &str) -> Vec<String> {
        let mut down: Vec<String> = Vec::new();
        let mut stack = vec![target_id.to_string()];
        while let Some(cur) = stack.pop() {
            if down.contains(&cur) {
                continue;
            }
            down.push(cur.clone());
            for e in &self.forward {
                if e.source == cur {
                    stack.push(e.target.clone());
                }
            }
        }
        let mut body: Vec<String> = Vec::new();
        let mut up = vec![approval_id.to_string()];
        while let Some(cur) = up.pop() {
            if body.contains(&cur) || !down.contains(&cur) {
                continue;
            }
            body.push(cur.clone());
            for e in &self.forward {
                if e.target == cur {
                    up.push(e.source.clone());
                }
            }
        }
        body
    }
}

fn retries_of(node: &WorkflowNode) -> i64 {
    match node {
        WorkflowNode::Agent { config, .. } => config.retries,
        WorkflowNode::Tool { config, .. } => config.retries,
        WorkflowNode::Http { config, .. } => config.retries,
        WorkflowNode::ModelRouter { config, .. } => config.retries,
        WorkflowNode::Code { config, .. } => config.retries,
        _ => 0,
    }
}

fn child_input(value: Option<Value>) -> Value {
    match value {
        Some(Value::Object(map)) => Value::Object(map),
        Some(Value::String(text)) => json!({ "text": text }),
        None | Some(Value::Null) => json!({}),
        Some(other) => json!({ "value": other }),
    }
}

fn list_of(value: Option<Value>) -> Option<Vec<Value>> {
    match value {
        Some(Value::Array(items)) => Some(items),
        Some(Value::String(text)) => match serde_json::from_str::<Value>(text.trim()) {
            Ok(Value::Array(items)) => Some(items),
            _ => None,
        },
        _ => None,
    }
}

fn route_words(text: &str) -> Vec<String> {
    text.to_lowercase()
        .split(|c: char| !c.is_alphanumeric())
        .filter(|w| w.chars().count() >= 3)
        .map(str::to_string)
        .collect()
}

fn simulated_route(
    input: &str,
    config: &crate::schema::ModelRouterConfig,
    default_route: &str,
) -> String {
    let seen = route_words(input);
    let mut best: Option<(usize, String)> = None;
    for r in &config.routes {
        let mut keys = route_words(&r.route);
        keys.extend(route_words(&r.description));
        keys.sort();
        keys.dedup();
        let score = keys.iter().filter(|k| seen.contains(k)).count();
        if score > 0 && best.as_ref().is_none_or(|(top, _)| score > *top) {
            best = Some((score, r.route.to_string()));
        }
    }
    best.map(|(_, route)| route)
        .unwrap_or_else(|| default_route.to_string())
}

fn seed_parts(id: &str, rest: &[SeedPart]) -> Vec<SeedPart> {
    let mut parts = vec![SeedPart::from(id)];
    parts.extend_from_slice(rest);
    parts
}

fn taken_matches(taken: &Taken, edge: &WorkflowEdge) -> bool {
    if is_error_edge(edge) {
        return matches!(taken, Taken::Error);
    }
    match taken {
        Taken::All | Taken::LoopEach | Taken::LoopDone => true,
        Taken::None | Taken::Error => false,
        Taken::Router(route) => edge.route.is_none() || edge.route.as_deref() == Some(route),
        Taken::Approval(decision) => {
            let when = edge
                .when
                .as_ref()
                .map(|w| w.to_string())
                .unwrap_or_else(|| "approved".into());
            &when == decision
        }
    }
}
