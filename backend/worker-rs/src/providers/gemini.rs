use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use serde_json::{json, Value};
use switchyard_engine::ChaosSettings;
use switchyard_engine::{
    ChatMessage, GenerateRequest, Provider, RetryableErr, StreamEvent, ToolCall,
};

use super::http::{base_url_of, model_of, send, ByokOptions, SseReader};
use super::names::{real_name, wire_name};

const DEFAULT_BASE_URL: &str = "https://generativelanguage.googleapis.com";

pub struct GeminiProvider {
    api_key: String,
    model: String,
    base_url: String,
    agent: ureq::Agent,
    cancel: Arc<AtomicBool>,
    counter: AtomicU64,
    signatures: Mutex<HashMap<String, String>>,
}

impl GeminiProvider {
    pub fn new(api_key: String, model: &str, opts: ByokOptions, cancel: Arc<AtomicBool>) -> Self {
        GeminiProvider {
            api_key,
            model: model.trim().trim_start_matches("models/").to_string(),
            base_url: base_url_of(&opts, DEFAULT_BASE_URL),
            agent: opts.net.agent(3),
            cancel,
            counter: AtomicU64::new(0),
            signatures: Mutex::new(HashMap::new()),
        }
    }

    fn contents(&self, messages: &[ChatMessage]) -> Vec<Value> {
        let signatures = self.signatures.lock().unwrap();
        let mut names: HashMap<&str, &str> = HashMap::new();
        let mut out: Vec<Value> = Vec::new();
        for m in messages {
            match m {
                ChatMessage::User { content } => {
                    out.push(json!({ "role": "user", "parts": [{ "text": content }] }));
                }
                ChatMessage::Assistant {
                    content,
                    tool_calls,
                } => {
                    let mut parts: Vec<Value> = Vec::new();
                    if !content.is_empty() {
                        parts.push(json!({ "text": content }));
                    }
                    for call in tool_calls {
                        names.insert(call.id.as_str(), call.name.as_str());
                        let mut part = json!({
                            "functionCall": { "name": wire_name(&call.name), "args": call.args },
                        });
                        if let Some(signature) = signatures.get(&call.id) {
                            part["thoughtSignature"] = json!(signature);
                        }
                        parts.push(part);
                    }
                    out.push(json!({ "role": "model", "parts": parts }));
                }
                ChatMessage::Tool {
                    content,
                    tool_call_id,
                } => {
                    let name = names.get(tool_call_id.as_str()).copied().unwrap_or("tool");
                    let response = match serde_json::from_str::<Value>(content) {
                        Ok(v) if v.is_object() => v,
                        Ok(v) => json!({ "result": v }),
                        Err(_) => json!({ "result": content }),
                    };
                    let part = json!({
                        "functionResponse": { "name": wire_name(name), "response": response },
                    });
                    let merged = out.last_mut().filter(|last| {
                        last["role"] == "user" && last["parts"][0].get("functionResponse").is_some()
                    });
                    match merged {
                        Some(last) => last["parts"].as_array_mut().unwrap().push(part),
                        None => out.push(json!({ "role": "user", "parts": [part] })),
                    }
                }
            }
        }
        out
    }
}

impl Provider for GeminiProvider {
    fn generate(
        &self,
        req: &GenerateRequest,
        _chaos: &ChaosSettings,
    ) -> Result<Vec<StreamEvent>, RetryableErr> {
        let mut body = json!({ "contents": self.contents(req.messages) });
        if !req.system.is_empty() {
            body["systemInstruction"] = json!({ "parts": [{ "text": req.system }] });
        }
        if !req.tools.is_empty() {
            let declarations: Vec<Value> = req
                .tools
                .iter()
                .map(|t| {
                    json!({
                        "name": wire_name(&t.name),
                        "description": t.description,
                        "parametersJsonSchema": t
                            .parameters
                            .clone()
                            .unwrap_or_else(|| json!({ "type": "object", "additionalProperties": true })),
                    })
                })
                .collect();
            body["tools"] = json!([{ "functionDeclarations": declarations }]);
        }
        let mut generation = serde_json::Map::new();
        if let Some(temperature) = req.temperature {
            generation.insert("temperature".into(), json!(temperature));
        }
        if let Some(limit) = req.max_output_tokens {
            generation.insert("maxOutputTokens".into(), json!(limit));
        }
        if req.output_schema.is_some() && req.tools.is_empty() {
            generation.insert("responseMimeType".into(), json!("application/json"));
        }
        if !generation.is_empty() {
            body["generationConfig"] = Value::Object(generation);
        }
        let payload = serde_json::to_vec(&body).unwrap();

        let request = self
            .agent
            .post(&format!(
                "{}/v1beta/models/{}:streamGenerateContent?alt=sse",
                self.base_url,
                model_of(req.model, &self.model).trim_start_matches("models/")
            ))
            .set("content-type", "application/json")
            .set("x-goog-api-key", &self.api_key);
        let res = send(request, &payload, "Gemini")?;

        let mut reader = SseReader::new(res, self.cancel.clone());
        let mut usage: Option<(i64, i64)> = None;
        let mut events: Vec<StreamEvent> = Vec::new();
        let mut calls: Vec<ToolCall> = Vec::new();

        while let Some(data) = reader.next_data() {
            let Ok(ev) = serde_json::from_str::<Value>(&data) else {
                continue;
            };
            let parts = ev
                .pointer("/candidates/0/content/parts")
                .and_then(Value::as_array);
            for part in parts.into_iter().flatten() {
                if part.get("thought").and_then(Value::as_bool) == Some(true) {
                    continue;
                }
                if let Some(text) = part.get("text").and_then(Value::as_str) {
                    if !text.is_empty() {
                        events.push(StreamEvent::Text(text.to_string()));
                    }
                }
                if let Some(call) = part.get("functionCall") {
                    let name = call.get("name").and_then(Value::as_str).unwrap_or("");
                    if name.is_empty() {
                        continue;
                    }
                    let id = call
                        .get("id")
                        .and_then(Value::as_str)
                        .filter(|id| !id.is_empty())
                        .map(str::to_string)
                        .unwrap_or_else(|| {
                            format!("gemini-{}", self.counter.fetch_add(1, Ordering::Relaxed))
                        });
                    if let Some(signature) = part.get("thoughtSignature").and_then(Value::as_str) {
                        self.signatures
                            .lock()
                            .unwrap()
                            .insert(id.clone(), signature.to_string());
                    }
                    let args = call
                        .get("args")
                        .filter(|a| a.is_object())
                        .cloned()
                        .unwrap_or_else(|| json!({}));
                    calls.push(ToolCall {
                        id,
                        name: real_name(name, req.tools),
                        args,
                    });
                }
            }
            if let Some(u) = ev.get("usageMetadata") {
                let count = |key: &str| u.get(key).and_then(Value::as_i64).unwrap_or(0);
                usage = Some((
                    count("promptTokenCount"),
                    count("candidatesTokenCount") + count("thoughtsTokenCount"),
                ));
            }
        }

        events.extend(calls.into_iter().map(StreamEvent::ToolCall));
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
