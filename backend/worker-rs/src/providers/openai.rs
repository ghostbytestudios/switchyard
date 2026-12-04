use std::collections::BTreeMap;
use std::sync::atomic::AtomicBool;
use std::sync::Arc;

use serde_json::{json, Value};
use switchyard_engine::ChaosSettings;
use switchyard_engine::{
    ChatMessage, GenerateRequest, Provider, RetryableErr, StreamEvent, ToolCall,
};

use super::http::{base_url_of, model_of, pick_model, send, ByokOptions, SseReader};
use super::json::parse_args;
use super::names::{real_name, wire_name};
use crate::net::NetPolicy;

const DEFAULT_BASE_URL: &str = "https://api.openai.com/v1";
const DEFAULT_MODEL: &str = "gpt-4o";
const OPTIONAL_FIELDS: [&str; 2] = ["stream_options", "response_format"];

pub struct OpenaiProvider {
    api_key: String,
    model: String,
    base_url: String,
    label: String,
    token_limit_field: &'static str,
    agent: ureq::Agent,
    cancel: Arc<AtomicBool>,
}

impl OpenaiProvider {
    pub fn new(api_key: String, model: &str, opts: ByokOptions, cancel: Arc<AtomicBool>) -> Self {
        OpenaiProvider {
            api_key,
            model: pick_model(model, DEFAULT_MODEL),
            base_url: base_url_of(&opts, DEFAULT_BASE_URL),
            label: "OpenAI".into(),
            token_limit_field: "max_completion_tokens",
            agent: opts.net.agent(3),
            cancel,
        }
    }

    pub fn compatible(
        label: &str,
        api_key: String,
        model: &str,
        base_url: &str,
        net: NetPolicy,
        cancel: Arc<AtomicBool>,
    ) -> Self {
        OpenaiProvider {
            api_key,
            model: model.trim().to_string(),
            base_url: base_url.trim().trim_end_matches('/').to_string(),
            label: label.to_string(),
            token_limit_field: "max_tokens",
            agent: net.agent(3),
            cancel,
        }
    }

    fn post(&self, body: &Value) -> Result<ureq::Response, RetryableErr> {
        let payload = serde_json::to_vec(body).unwrap();
        let request = self
            .agent
            .post(&format!("{}/chat/completions", self.base_url))
            .set("content-type", "application/json")
            .set("authorization", &format!("Bearer {}", self.api_key));
        send(request, &payload, &self.label)
    }
}

fn to_messages(req: &GenerateRequest) -> Vec<Value> {
    let mut out: Vec<Value> = Vec::new();
    if !req.system.is_empty() {
        out.push(json!({ "role": "system", "content": req.system }));
    }
    for m in req.messages {
        match m {
            ChatMessage::User { content } => {
                out.push(json!({ "role": "user", "content": content }))
            }
            ChatMessage::Assistant {
                content,
                tool_calls,
            } => {
                let mut message = json!({
                    "role": "assistant",
                    "content": if content.is_empty() { Value::Null } else { json!(content) },
                });
                if !tool_calls.is_empty() {
                    message["tool_calls"] = json!(tool_calls
                        .iter()
                        .map(|c| json!({
                            "id": c.id,
                            "type": "function",
                            "function": { "name": wire_name(&c.name), "arguments": serde_json::to_string(&c.args).unwrap() },
                        }))
                        .collect::<Vec<_>>());
                }
                out.push(message);
            }
            ChatMessage::Tool {
                content,
                tool_call_id,
            } => out
                .push(json!({ "role": "tool", "tool_call_id": tool_call_id, "content": content })),
        }
    }
    out
}

impl Provider for OpenaiProvider {
    fn generate(
        &self,
        req: &GenerateRequest,
        _chaos: &ChaosSettings,
    ) -> Result<Vec<StreamEvent>, RetryableErr> {
        let tools: Vec<Value> = req
            .tools
            .iter()
            .map(|t| {
                json!({
                    "type": "function",
                    "function": {
                        "name": wire_name(&t.name),
                        "description": t.description,
                        "parameters": t.parameters.clone().unwrap_or_else(
                            || json!({ "type": "object", "properties": {}, "additionalProperties": true }),
                        ),
                    },
                })
            })
            .collect();
        let mut body = json!({
            "model": model_of(req.model, &self.model),
            "messages": to_messages(req),
            "stream": true,
            "stream_options": { "include_usage": true },
        });
        if !tools.is_empty() {
            body["tools"] = json!(tools);
        }
        if let Some(temperature) = req.temperature {
            body["temperature"] = json!(temperature);
        }
        if let Some(limit) = req.max_output_tokens {
            body[self.token_limit_field] = json!(limit);
        }
        if let Some(schema) = req.output_schema {
            body["response_format"] = json!({
                "type": "json_schema",
                "json_schema": { "name": "output", "schema": schema },
            });
        }
        let res = loop {
            match self.post(&body) {
                Ok(res) => break res,
                Err(err) => {
                    let refused = OPTIONAL_FIELDS.iter().find(|field| {
                        !err.retryable
                            && err.message.contains(**field)
                            && body.get(**field).is_some()
                    });
                    match refused {
                        Some(field) => {
                            body.as_object_mut().unwrap().remove(*field);
                        }
                        None => return Err(err),
                    }
                }
            }
        };

        let mut reader = SseReader::new(res, self.cancel.clone());
        let mut calls: BTreeMap<i64, (String, String, String)> = BTreeMap::new();
        let mut usage: Option<(i64, i64)> = None;
        let mut events: Vec<StreamEvent> = Vec::new();

        while let Some(data) = reader.next_data() {
            if data == "[DONE]" {
                break;
            }
            let Ok(ev) = serde_json::from_str::<Value>(&data) else {
                continue;
            };
            let delta = ev.pointer("/choices/0/delta");
            if let Some(content) = delta.and_then(|d| d.get("content")).and_then(Value::as_str) {
                if !content.is_empty() {
                    events.push(StreamEvent::Text(content.to_string()));
                }
            }
            if let Some(tool_calls) = delta
                .and_then(|d| d.get("tool_calls"))
                .and_then(Value::as_array)
            {
                for tc in tool_calls {
                    let index = tc.get("index").and_then(Value::as_i64).unwrap_or(0);
                    let entry = calls
                        .entry(index)
                        .or_insert_with(|| (String::new(), String::new(), String::new()));
                    if let Some(id) = tc.get("id").and_then(Value::as_str) {
                        entry.0 = id.to_string();
                    }
                    if let Some(name) = tc.pointer("/function/name").and_then(Value::as_str) {
                        entry.1 = name.to_string();
                    }
                    if let Some(args) = tc.pointer("/function/arguments").and_then(Value::as_str) {
                        entry.2.push_str(args);
                    }
                }
            }
            if let Some(u) = ev.get("usage").filter(|u| !u.is_null()) {
                let input = u.get("prompt_tokens").and_then(Value::as_i64).unwrap_or(0);
                let output = u
                    .get("completion_tokens")
                    .and_then(Value::as_i64)
                    .unwrap_or(0);
                usage = Some((input, output));
            }
        }

        for (_, (id, name, args)) in calls {
            if !name.is_empty() {
                let call_id = if id.is_empty() { name.clone() } else { id };
                events.push(StreamEvent::ToolCall(ToolCall {
                    id: call_id,
                    name: real_name(&name, req.tools),
                    args: parse_args(&args),
                }));
            }
        }
        if let Some((input_tokens, output_tokens)) = usage {
            events.push(StreamEvent::Usage {
                input_tokens,
                output_tokens,
            });
        }
        events.push(StreamEvent::Done);
        Ok(events)
    }
}
