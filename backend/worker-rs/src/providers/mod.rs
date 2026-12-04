mod anthropic;
mod gemini;
mod http;
mod json;
mod names;
mod openai;

use std::sync::atomic::AtomicBool;
use std::sync::Arc;

use anyhow::{bail, Result};
use switchyard_engine::Provider;

pub use http::ByokOptions;

pub fn build(
    provider: &str,
    api_key: String,
    model: &str,
    opts: ByokOptions,
    cancel: Arc<AtomicBool>,
) -> Result<Box<dyn Provider>> {
    match provider {
        "anthropic" => Ok(Box::new(anthropic::AnthropicProvider::new(
            api_key, model, opts, cancel,
        ))),
        "gemini" => {
            if model.trim().is_empty() {
                bail!("The key for the provider \"gemini\" has no model name.");
            }
            Ok(Box::new(gemini::GeminiProvider::new(
                api_key, model, opts, cancel,
            )))
        }
        "openai" => Ok(Box::new(openai::OpenaiProvider::new(
            api_key, model, opts, cancel,
        ))),
        other => {
            let base_url = opts.base_url.as_deref().map(str::trim).unwrap_or("");
            if base_url.is_empty() {
                bail!("The key for the provider \"{other}\" has no base URL.");
            }
            if model.trim().is_empty() {
                bail!("The key for the provider \"{other}\" has no model name.");
            }
            Ok(Box::new(openai::OpenaiProvider::compatible(
                other, api_key, model, base_url, opts.net, cancel,
            )))
        }
    }
}
