use std::collections::HashMap;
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

const MAX_TOKENS: i64 = 4096;
const DEFAULT_BASE_URL: &str = "https://api.anthropic.com";
const DEFAULT_MODEL: &str = "claude-sonnet-5-5";

pub struct AnthropicProvider {
    api_key: String,
    model: String,
    base_url: String,
    agent: ureq::Agent,
    cancel: Arc<AtomicBool>,
}

impl AnthropicProvider {
    pub fn new(api_key: String, model: &str, opts: ByokOptions, cancel: Arc<AtomicBool>) -> Self {
        AnthropicProvider {
            api_key,
            model: pick_model(model, DEFAULT_MODEL),
            base_url: base_url_of(&opts, DEFAULT_BASE_URL),
            agent: opts.net.agent(3),
            cancel,
        }
    }
}

fn to_messages(messages: &[ChatMessage]) -> Vec<Value> {
    messages
        .iter()
        .map(|m| match m {
            ChatMessage::User { content } => json!({ "role": "user", "content": content }),
            ChatMessage::Assistant { content, tool_calls } => {
                let mut blocks: Vec<Value> = Vec::new();
                if !content.is_empty() {
                    blocks.push(json!({ "type": "text", "text": content }));
                }
                for call in tool_calls {
                    blocks.push(json!({ "type": "tool_use", "id": call.id, "name": wire_name(&call.name), "input": call.args }));
                }
                json!({ "role": "assistant", "content": blocks })
            }
            ChatMessage::Tool { content, tool_call_id } => json!({
                "role": "user",
                "content": [{ "type": "tool_result", "tool_use_id": tool_call_id, "content": content }],
            }),
        })
        .collect()
}

impl Provider for AnthropicProvider {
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
                    "name": wire_name(&t.name),
                    "description": t.description,
                    "input_schema": t
                        .parameters
                        .clone()
                        .unwrap_or_else(|| json!({ "type": "object", "additionalProperties": true })),
                })
            })
            .collect();
        let mut body = json!({
            "model": model_of(req.model, &self.model),
            "max_tokens": req.max_output_tokens.unwrap_or(MAX_TOKENS),
            "messages": to_messages(req.messages),
            "stream": true,
        });
        if !req.system.is_empty() {
            body["system"] = json!(req.system);
        }
        if !tools.is_empty() {
            body["tools"] = json!(tools);
        }
        if let Some(temperature) = req.temperature {
            body["temperature"] = json!(temperature.min(1.0));
        }
        let payload = serde_json::to_vec(&body).unwrap();

        let request = self
            .agent
            .post(&format!("{}/v1/messages", self.base_url))
            .set("content-type", "application/json")
            .set("x-api-key", &self.api_key)
            .set("anthropic-version", "2023-06-01");
        let res = send(request, &payload, "Anthropic")?;

        let mut reader = SseReader::new(res, self.cancel.clone());
        let mut blocks: HashMap<i64, (String, String, String, String)> = HashMap::new();
        let mut input_tokens = 0i64;
        let mut output_tokens = 0i64;
        let mut events: Vec<StreamEvent> = Vec::new();

        while let Some(data) = reader.next_data() {
            let Ok(ev) = serde_json::from_str::<Value>(&data) else {
                continue;
            };
            match ev.get("type").and_then(Value::as_str) {
                Some("message_start") => {
                    if let Some(n) = ev
                        .pointer("/message/usage/input_tokens")
                        .and_then(Value::as_i64)
                    {
                        input_tokens = n;
                    }
                }
                Some("content_block_start") => {
                    let index = ev.get("index").and_then(Value::as_i64).unwrap_or(0);
                    let block = ev.get("content_block");
                    let btype = block
                        .and_then(|b| b.get("type"))
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string();
                    let id = block
                        .and_then(|b| b.get("id"))
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string();
                    let name = block
                        .and_then(|b| b.get("name"))
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string();
                    blocks.insert(index, (btype, id, name, String::new()));
                }
                Some("content_block_delta") => {
                    let delta = ev.get("delta");
                    let dtype = delta
                        .and_then(|d| d.get("type"))
                        .and_then(Value::as_str)
                        .unwrap_or("");
                    if dtype == "text_delta" {
                        if let Some(text) =
                            delta.and_then(|d| d.get("text")).and_then(Value::as_str)
                        {
                            events.push(StreamEvent::Text(text.to_string()));
                        }
                    } else if dtype == "input_json_delta" {
                        let index = ev.get("index").and_then(Value::as_i64).unwrap_or(0);
                        if let Some(entry) = blocks.get_mut(&index) {
                            if let Some(partial) = delta
                                .and_then(|d| d.get("partial_json"))
                                .and_then(Value::as_str)
                            {
                                entry.3.push_str(partial);
                            }
                        }
                    }
                }
                Some("content_block_stop") => {
                    let index = ev.get("index").and_then(Value::as_i64).unwrap_or(0);
                    if let Some((btype, id, name, jsonbuf)) = blocks.get(&index) {
                        if btype == "tool_use" && !id.is_empty() && !name.is_empty() {
                            events.push(StreamEvent::ToolCall(ToolCall {
                                id: id.clone(),
                                name: real_name(name, req.tools),
                                args: parse_args(jsonbuf),
                            }));
                        }
                    }
                }
                Some("message_delta") => {
                    if let Some(n) = ev.pointer("/usage/output_tokens").and_then(Value::as_i64) {
                        output_tokens = n;
                    }
                }
                _ => {}
            }
        }
        events.push(StreamEvent::Usage {
            input_tokens,
            output_tokens,
        });
        events.push(StreamEvent::Done);
        Ok(events)
    }
}
