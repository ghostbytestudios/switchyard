use std::io::{Read, Write};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde_json::json;
use tiny_http::{Header, Method, Request, Response, Server};

use crate::config::{Config, MIN_TOKEN};
use crate::exec::Event;
use crate::run::{run_with, RunRequest};

const MAX_BODY: u64 = 8 * 1024 * 1024;

pub struct Slots {
    taken: Mutex<Vec<bool>>,
}

impl Slots {
    pub fn new(count: usize) -> Slots {
        Slots {
            taken: Mutex::new(vec![false; count]),
        }
    }

    pub fn take(&self) -> Option<usize> {
        let mut taken = self.taken.lock().unwrap_or_else(|e| e.into_inner());
        let free = taken.iter().position(|used| !used)?;
        taken[free] = true;
        Some(free)
    }

    pub fn give_back(&self, slot: usize) {
        let mut taken = self.taken.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(used) = taken.get_mut(slot) {
            *used = false;
        }
    }
}

fn same(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

fn authorized(request: &Request, token: &str) -> bool {
    if token.len() < MIN_TOKEN {
        return false;
    }
    let expected = format!("Bearer {token}");
    request.headers().iter().any(|header| {
        header.field.equiv("Authorization")
            && same(header.value.as_str().as_bytes(), expected.as_bytes())
    })
}

fn reply(request: Request, status: u16, body: serde_json::Value) {
    let header = Header::from_bytes("Content-Type", "application/json").unwrap();
    let response = Response::from_string(body.to_string())
        .with_status_code(status)
        .with_header(header);
    let _ = request.respond(response);
}

fn chunk(writer: &mut dyn Write, value: &serde_json::Value) -> bool {
    let line = format!("{value}\n");
    write!(writer, "{:x}\r\n{line}\r\n", line.len())
        .and_then(|_| writer.flush())
        .is_ok()
}

fn stream(request: Request, config: &Config, slot: usize, parsed: &RunRequest) {
    let mut writer = request.into_writer();
    let head = "HTTP/1.1 200 OK\r\nContent-Type: application/x-ndjson\r\nCache-Control: no-store\r\nTransfer-Encoding: chunked\r\n\r\n";
    if writer
        .write_all(head.as_bytes())
        .and_then(|_| writer.flush())
        .is_err()
    {
        return;
    }
    let mut last = Instant::now();
    let response = run_with(config, slot, parsed, &mut |event| {
        let line = match event {
            Event::Log(log) => json!({ "type": "log", "stream": log.stream, "text": log.text }),
            Event::Text(text) => json!({ "type": "text", "text": text }),
            Event::Usage {
                input_tokens,
                output_tokens,
            } => {
                json!({ "type": "usage", "inputTokens": input_tokens, "outputTokens": output_tokens })
            }
            Event::Tick if last.elapsed() >= Duration::from_secs(2) => json!({ "type": "ping" }),
            Event::Tick => return true,
        };
        last = Instant::now();
        chunk(&mut writer, &line)
    });
    let mut result = serde_json::to_value(&response).unwrap_or_else(|_| json!({ "ok": false }));
    result["type"] = json!("result");
    if chunk(&mut writer, &result) {
        let _ = writer.write_all(b"0\r\n\r\n").and_then(|_| writer.flush());
    }
}

fn handle(mut request: Request, config: &Config, slots: &Slots) {
    let path = request.url().split('?').next().unwrap_or("").to_string();
    match (request.method().clone(), path.as_str()) {
        (Method::Get, "/health") => reply(request, 200, json!({ "ok": true })),
        (Method::Post, "/run") => {
            if !authorized(&request, &config.token) {
                return reply(
                    request,
                    401,
                    json!({ "error": "The token is not correct." }),
                );
            }
            let mut body = String::new();
            let read = request
                .as_reader()
                .take(MAX_BODY + 1)
                .read_to_string(&mut body);
            if read.is_err() || body.len() as u64 > MAX_BODY {
                return reply(
                    request,
                    413,
                    json!({ "error": "The request is too large." }),
                );
            }
            let parsed: RunRequest = match serde_json::from_str(&body) {
                Ok(parsed) => parsed,
                Err(error) => {
                    return reply(
                        request,
                        400,
                        json!({ "error": format!("The request is not correct. {error}") }),
                    )
                }
            };
            let Some(slot) = slots.take() else {
                return reply(request, 429, json!({ "error": "The code runner is busy." }));
            };
            stream(request, config, slot, &parsed);
            slots.give_back(slot);
        }
        _ => reply(request, 404, json!({ "error": "Not found." })),
    }
}

pub fn bind(port: u16) -> Result<Server, String> {
    Server::http(("0.0.0.0", port)).map_err(|e| format!("The port {port} is not available. {e}"))
}

pub fn serve(server: Server, config: Config) {
    let server = Arc::new(server);
    let config = Arc::new(config);
    let slots = Arc::new(Slots::new(config.slots));
    let mut threads = Vec::new();
    for _ in 0..config.slots + 2 {
        let server = server.clone();
        let config = config.clone();
        let slots = slots.clone();
        threads.push(std::thread::spawn(move || {
            while let Ok(request) = server.recv() {
                handle(request, &config, &slots);
            }
        }));
    }
    for thread in threads {
        let _ = thread.join();
    }
}
