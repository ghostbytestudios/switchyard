use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU32, Ordering};
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use switchyard_runner::config::Config;
use switchyard_runner::packages::{cache_key, valid_package};
use switchyard_runner::run::{run, RunRequest, RunResponse};
use switchyard_runner::server::{bind, serve};

static NEXT: AtomicU32 = AtomicU32::new(0);

fn is_root() -> bool {
    unsafe { libc::geteuid() == 0 }
}

fn scratch(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!(
        "switchyard-runner-{}-{}-{name}",
        std::process::id(),
        NEXT.fetch_add(1, Ordering::Relaxed)
    ));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

fn config() -> Config {
    Config {
        port: 0,
        token: "test-token-0123456789".into(),
        slots: 2,
        work_dir: scratch("work"),
        cache_dir: scratch("cache"),
        uid_base: is_root().then_some(23000 + 10 * NEXT.fetch_add(1, Ordering::Relaxed)),
        python: "python3".into(),
        install_timeout: Duration::from_secs(120),
        max_output_bytes: 64 * 1024,
        max_log_bytes: 16 * 1024,
    }
}

fn request(code: &str) -> RunRequest {
    RunRequest {
        language: "python".into(),
        code: code.into(),
        packages: vec![],
        context: json!({ "input": { "text": "hello" }, "state": {}, "vars": {}, "nodes": {} }),
        timeout_ms: 20_000,
        memory_mb: 256,
        env: BTreeMap::new(),
    }
}

fn go(code: &str) -> RunResponse {
    run(&config(), 0, &request(code))
}

#[test]
fn the_runner_gives_the_value_that_main_returns_and_the_printed_lines() {
    let response = go("import sys\n\ndef main(ctx):\n    print('one')\n    print('two', file=sys.stderr)\n    return {'text': ctx['input']['text'].upper()}\n");
    assert_eq!(response.error, None);
    assert!(response.ok);
    assert_eq!(response.output, Some(json!({ "text": "HELLO" })));
    let lines: Vec<(&str, &str)> = response
        .logs
        .iter()
        .map(|log| (log.stream.as_str(), log.text.as_str()))
        .collect();
    assert!(lines.contains(&("stdout", "one")));
    assert!(lines.contains(&("stderr", "two")));
}

#[test]
fn the_runner_accepts_an_async_main() {
    let response = go(
        "import asyncio\n\nasync def main(ctx):\n    await asyncio.sleep(0)\n    return [1, 2]\n",
    );
    assert_eq!(response.output, Some(json!([1, 2])));
}

#[test]
fn an_error_in_the_code_gives_the_error_and_the_traceback() {
    let response = go("def main(ctx):\n    return 1 / 0\n");
    assert!(!response.ok);
    assert!(!response.retryable);
    assert_eq!(
        response.error.as_deref(),
        Some("ZeroDivisionError: division by zero")
    );
    assert!(response
        .logs
        .iter()
        .any(|log| log.stream == "stderr" && log.text.starts_with("Traceback")));
}

#[test]
fn code_without_main_and_a_value_that_is_not_json_are_errors() {
    assert_eq!(
        go("x = 1\n").error.as_deref(),
        Some("The code has no function with the name main.")
    );
    let response = go("def main(ctx):\n    return {1, 2}\n");
    assert!(response
        .error
        .as_deref()
        .unwrap()
        .starts_with("The value that main returned cannot be JSON."));
}

#[test]
fn the_time_limit_stops_the_code_and_its_child_processes() {
    let mut slow = request(
        "import subprocess, time\n\ndef main(ctx):\n    subprocess.Popen(['sleep', '30'])\n    while True:\n        time.sleep(0.05)\n",
    );
    slow.timeout_ms = 1000;
    let started = Instant::now();
    let response = run(&config(), 0, &slow);
    assert_eq!(
        response.error.as_deref(),
        Some("The code ran longer than 1 seconds.")
    );
    assert!(started.elapsed() < Duration::from_secs(8));
}

#[test]
fn the_memory_limit_stops_a_large_allocation() {
    let mut hungry =
        request("def main(ctx):\n    data = bytearray(900 * 1024 * 1024)\n    return len(data)\n");
    hungry.memory_mb = 128;
    let response = run(&config(), 0, &hungry);
    assert!(!response.ok);
    assert!(
        response
            .error
            .as_deref()
            .unwrap()
            .starts_with("MemoryError"),
        "{:?}",
        response.error
    );
}

#[test]
fn an_output_that_is_too_large_is_an_error() {
    let response = go("def main(ctx):\n    return 'x' * 200000\n");
    assert_eq!(
        response.error.as_deref(),
        Some("The output is larger than 64 KB.")
    );
}

#[test]
fn the_code_gets_only_the_environment_of_the_request() {
    std::env::set_var("RUNNER_TEST_HOST_SECRET", "do-not-leak");
    let mut with_env = request(
        "import os\n\ndef main(ctx):\n    return {'mine': os.environ.get('MY_API_KEY'), 'host': os.environ.get('RUNNER_TEST_HOST_SECRET'), 'token': os.environ.get('CODE_RUNNER_TOKEN')}\n",
    );
    with_env.env.insert("MY_API_KEY".into(), "abc".into());
    let response = run(&config(), 0, &with_env);
    assert_eq!(
        response.output,
        Some(json!({ "mine": "abc", "host": null, "token": null }))
    );

    let mut reserved = request("def main(ctx):\n    return 1\n");
    reserved.env.insert("LD_PRELOAD".into(), "/tmp/x.so".into());
    assert_eq!(
        run(&config(), 0, &reserved).error.as_deref(),
        Some("\"LD_PRELOAD\" is not a correct name for an environment variable.")
    );
}

#[test]
fn a_language_that_is_not_supported_is_an_error() {
    let mut other = request("puts 1");
    other.language = "ruby".into();
    assert_eq!(
        run(&config(), 0, &other).error.as_deref(),
        Some("The code runner does not support the language \"ruby\".")
    );
}

#[test]
fn package_names_are_checked() {
    assert!(valid_package("python", "langchain"));
    assert!(valid_package("python", "langchain-core[all]>=0.3,<0.4"));
    assert!(!valid_package("python", "--index-url=http://x"));
    assert!(!valid_package("python", "git+https://example.com/x.git"));
    assert!(!valid_package("python", "../x"));
    assert!(!valid_package("python", "a b"));
    assert!(!valid_package("python", "a;b"));
    assert_eq!(
        cache_key("python", &["b".into(), "a".into()]),
        cache_key("python", &["a".into(), "b".into(), "a".into()])
    );
    assert_ne!(
        cache_key("python", &["a".into()]),
        cache_key("python", &["a".into(), "b".into()])
    );

    let mut bad = request("def main(ctx):\n    return 1\n");
    bad.packages = vec!["-r/etc/passwd".into()];
    assert_eq!(
        run(&config(), 0, &bad).error.as_deref(),
        Some("The package \"-r/etc/passwd\" is not a correct package name.")
    );
}

fn make_wheel(dir: &std::path::Path) {
    let script = r#"
import sys, zipfile
path = sys.argv[1] + "/tinypkg-1.0-py3-none-any.whl"
with zipfile.ZipFile(path, "w") as wheel:
    wheel.writestr("tinypkg/__init__.py", "def shout(text):\n    return text.upper() + '!'\n")
    wheel.writestr("tinypkg-1.0.dist-info/METADATA", "Metadata-Version: 2.1\nName: tinypkg\nVersion: 1.0\n")
    wheel.writestr("tinypkg-1.0.dist-info/WHEEL", "Wheel-Version: 1.0\nGenerator: test\nRoot-Is-Purelib: true\nTag: py3-none-any\n")
    wheel.writestr("tinypkg-1.0.dist-info/RECORD", "")
"#;
    let status = std::process::Command::new("python3")
        .args(["-c", script, dir.to_str().unwrap()])
        .status()
        .unwrap();
    assert!(status.success());
}

#[test]
fn packages_install_one_time_from_a_local_index_and_the_code_can_import_them() {
    let wheels = scratch("wheels");
    make_wheel(&wheels);
    std::env::set_var("PIP_NO_INDEX", "1");
    std::env::set_var("PIP_FIND_LINKS", wheels.to_str().unwrap());
    let config = config();
    let mut with_package = request(
        "import tinypkg\n\ndef main(ctx):\n    return tinypkg.shout(ctx['input']['text'])\n",
    );
    with_package.packages = vec!["tinypkg==1.0".into()];
    let first = run(&config, 0, &with_package);
    assert_eq!(first.error, None, "{:?}", first.logs);
    assert_eq!(first.output, Some(json!("HELLO!")));

    std::fs::remove_dir_all(&wheels).unwrap();
    let second = run(&config, 1, &with_package);
    assert_eq!(second.output, Some(json!("HELLO!")));

    let mut missing = request("def main(ctx):\n    return 1\n");
    missing.packages = vec!["not-a-real-package-xyz".into()];
    let third = run(&config, 0, &missing);
    assert!(third
        .error
        .as_deref()
        .unwrap()
        .starts_with("The packages did not install."));
}

#[test]
fn each_slot_has_its_own_user_when_the_runner_is_root() {
    if !is_root() {
        eprintln!("skipped: the test process is not root");
        return;
    }
    let config = config();
    let secret = scratch("secret").join("key.txt");
    std::fs::write(&secret, "root only").unwrap();
    std::fs::set_permissions(&secret, std::os::unix::fs::PermissionsExt::from_mode(0o600)).unwrap();
    let code = format!(
        "import os\n\ndef main(ctx):\n    try:\n        open({:?}).read()\n        seen = True\n    except PermissionError:\n        seen = False\n    return {{'uid': os.getuid(), 'seen': seen}}\n",
        secret.to_str().unwrap()
    );
    let base = config.uid_base.unwrap();
    let first = run(&config, 0, &request(&code));
    let second = run(&config, 1, &request(&code));
    assert_eq!(first.output, Some(json!({ "uid": base, "seen": false })));
    assert_eq!(
        second.output,
        Some(json!({ "uid": base + 1, "seen": false }))
    );
}

fn body_of(response: ureq::Response) -> Value {
    serde_json::from_str(&response.into_string().unwrap()).unwrap()
}

fn post(url: &str, token: Option<&str>, body: &Value) -> (u16, Value) {
    let mut call = ureq::post(url).timeout(Duration::from_secs(30));
    if let Some(token) = token {
        call = call.set("Authorization", &format!("Bearer {token}"));
    }
    match call.send_string(&body.to_string()) {
        Ok(response) => (response.status(), body_of(response)),
        Err(ureq::Error::Status(status, response)) => (status, body_of(response)),
        Err(error) => panic!("{error}"),
    }
}

#[test]
fn the_server_needs_the_token_and_refuses_work_when_all_slots_are_in_use() {
    let mut config = config();
    config.slots = 1;
    let token = config.token.clone();
    let server = bind(0).unwrap();
    let port = server.server_addr().to_ip().unwrap().port();
    std::thread::spawn(move || serve(server, config));
    let base = format!("http://127.0.0.1:{port}");

    let health = body_of(ureq::get(&format!("{base}/health")).call().unwrap());
    assert_eq!(health, json!({ "ok": true }));

    let body = json!({ "language": "python", "code": "def main(ctx):\n    return ctx['input']\n",
        "context": { "input": 5 }, "timeoutMs": 10000, "memoryMb": 256 });
    assert_eq!(post(&format!("{base}/run"), None, &body).0, 401);
    assert_eq!(
        post(&format!("{base}/run"), Some("wrong-token-000000"), &body).0,
        401
    );
    let (status, answer) = post(&format!("{base}/run"), Some(&token), &body);
    assert_eq!(status, 200);
    assert_eq!(answer["ok"], json!(true));
    assert_eq!(answer["output"], json!(5));

    let slow = json!({ "language": "python", "code": "import time\n\ndef main(ctx):\n    time.sleep(1.5)\n    return 1\n",
        "timeoutMs": 10000, "memoryMb": 256 });
    let slow_url = format!("{base}/run");
    let slow_token = token.clone();
    let busy = std::thread::spawn(move || post(&slow_url, Some(&slow_token), &slow));
    std::thread::sleep(Duration::from_millis(500));
    let (status, answer) = post(&format!("{base}/run"), Some(&token), &body);
    assert_eq!(status, 429);
    assert_eq!(answer["error"], json!("The code runner is busy."));
    assert_eq!(busy.join().unwrap().1["output"], json!(1));
}
