mod anthropic;
mod http;
mod json;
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
        "openai" => Ok(Box::new(openai::OpenaiProvider::new(
            api_key, model, opts, cancel,
        ))),
        other => bail!("No provider adapter for \"{other}\"."),
    }
}
