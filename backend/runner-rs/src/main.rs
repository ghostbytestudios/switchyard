use std::collections::BTreeMap;

use switchyard_runner::config::Config;
use switchyard_runner::run::{run, RunRequest};
use switchyard_runner::server::{bind, serve};

fn main() {
    if std::env::args().any(|arg| arg == "--health") {
        let port = std::env::var("PORT").unwrap_or_else(|_| "8788".to_string());
        let healthy = std::net::TcpStream::connect(format!("127.0.0.1:{port}")).is_ok();
        std::process::exit(if healthy { 0 } else { 1 });
    }
    let config = match Config::from_env() {
        Ok(config) => config,
        Err(message) => {
            eprintln!("{message}");
            std::process::exit(1);
        }
    };
    for dir in [&config.work_dir, &config.cache_dir] {
        if let Err(error) = std::fs::create_dir_all(dir) {
            eprintln!("The folder {} is not available. {error}", dir.display());
            std::process::exit(1);
        }
    }
    if std::env::args().any(|arg| arg == "--selftest") {
        let jobs = [
            ("python", "import os\n\ndef main(ctx):\n    return {'sum': ctx['input']['a'] + ctx['input']['b'], 'root': os.getuid() == 0}\n"),
            ("javascript", "export const main = (ctx) => ({ sum: ctx.input.a + ctx.input.b, root: process.getuid() === 0 });\n"),
            ("typescript", "export const main = (ctx: { input: { a: number; b: number } }) => ({ sum: ctx.input.a + ctx.input.b, root: process.getuid() === 0 });\n"),
        ];
        let expected = serde_json::json!({ "sum": 5, "root": false });
        let mut passed = true;
        for (language, code) in jobs {
            let request = RunRequest {
                language: language.to_string(),
                code: code.to_string(),
                packages: Vec::new(),
                context: serde_json::json!({ "input": { "a": 2, "b": 3 } }),
                timeout_ms: 20_000,
                memory_mb: 256,
                env: BTreeMap::new(),
            };
            let response = run(&config, config.slots - 1, &request);
            passed = passed && response.ok && response.output.as_ref() == Some(&expected);
            println!(
                "{language}: {}",
                serde_json::to_string(&response).unwrap_or_else(|_| "{}".to_string())
            );
        }
        std::process::exit(if passed { 0 } else { 1 });
    }
    let server = match bind(config.port) {
        Ok(server) => server,
        Err(message) => {
            eprintln!("{message}");
            std::process::exit(1);
        }
    };
    eprintln!(
        "The code runner listens on port {} with {} slots.",
        config.port, config.slots
    );
    serve(server, config);
}
