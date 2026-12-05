use std::io::{BufRead, BufReader, Read};
use std::os::unix::fs::MetadataExt;
use std::os::unix::process::{CommandExt, ExitStatusExt};
use std::path::Path;
use std::process::{Command, Stdio};
use std::sync::mpsc;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::Serialize;

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Log {
    pub stream: String,
    pub text: String,
}

#[derive(Clone, Debug)]
pub struct Limits {
    pub timeout: Duration,
    pub memory_mb: u64,
    pub limit_address_space: bool,
    pub uid: Option<u32>,
    pub max_log_bytes: usize,
}

#[derive(Clone, Debug, PartialEq)]
pub enum Exit {
    Code(i32),
    Signal(i32),
    TimedOut,
    Memory,
}

#[derive(Clone, Debug)]
pub struct Finished {
    pub exit: Exit,
    pub logs: Vec<Log>,
}

fn limit(resource: libc::__rlimit_resource_t, value: u64) -> std::io::Result<()> {
    let rule = libc::rlimit {
        rlim_cur: value as libc::rlim_t,
        rlim_max: value as libc::rlim_t,
    };
    if unsafe { libc::setrlimit(resource, &rule) } == 0 {
        Ok(())
    } else {
        Err(std::io::Error::last_os_error())
    }
}

fn collect<R: Read + Send + 'static>(
    reader: R,
    stream: &'static str,
    logs: Arc<Mutex<(Vec<Log>, usize)>>,
    cap: usize,
    done: mpsc::Sender<()>,
) {
    std::thread::spawn(move || {
        let mut lines = BufReader::new(reader);
        let mut buffer = Vec::new();
        loop {
            buffer.clear();
            match lines
                .by_ref()
                .take(64 * 1024)
                .read_until(b'\n', &mut buffer)
            {
                Ok(0) | Err(_) => break,
                Ok(_) => {}
            }
            let text = String::from_utf8_lossy(&buffer)
                .trim_end_matches(['\n', '\r'])
                .to_string();
            let mut guard = logs.lock().unwrap();
            if guard.1 >= cap {
                continue;
            }
            guard.1 += text.len() + 1;
            guard.0.push(Log {
                stream: stream.to_string(),
                text,
            });
        }
        let _ = done.send(());
    });
}

pub fn kill_uid(uid: u32) {
    for _ in 0..20 {
        let mut found = false;
        let Ok(entries) = std::fs::read_dir("/proc") else {
            return;
        };
        for entry in entries.flatten() {
            let name = entry.file_name();
            let Some(pid) = name.to_str().and_then(|n| n.parse::<i32>().ok()) else {
                continue;
            };
            let Ok(meta) = entry.metadata() else {
                continue;
            };
            if meta.uid() == uid {
                found = true;
                unsafe {
                    libc::kill(pid, libc::SIGKILL);
                }
            }
        }
        if !found {
            return;
        }
        std::thread::sleep(Duration::from_millis(10));
    }
}

fn group_of(pid: i32) -> Option<i32> {
    let stat = std::fs::read_to_string(format!("/proc/{pid}/stat")).ok()?;
    let rest = &stat[stat.rfind(')')? + 1..];
    rest.split_whitespace().nth(2)?.parse().ok()
}

fn private_pages(pid: i32) -> u64 {
    let Ok(statm) = std::fs::read_to_string(format!("/proc/{pid}/statm")) else {
        return 0;
    };
    let mut fields = statm.split_whitespace().skip(1);
    let resident: u64 = fields.next().and_then(|f| f.parse().ok()).unwrap_or(0);
    let shared: u64 = fields.next().and_then(|f| f.parse().ok()).unwrap_or(0);
    resident.saturating_sub(shared)
}

pub fn memory_in_use(group: i32, uid: Option<u32>) -> u64 {
    let Ok(entries) = std::fs::read_dir("/proc") else {
        return 0;
    };
    let page = unsafe { libc::sysconf(libc::_SC_PAGESIZE) }.max(1) as u64;
    let mut pages = 0u64;
    for entry in entries.flatten() {
        let name = entry.file_name();
        let Some(pid) = name.to_str().and_then(|n| n.parse::<i32>().ok()) else {
            continue;
        };
        let member = match uid {
            Some(uid) => entry.metadata().is_ok_and(|meta| meta.uid() == uid),
            None => group_of(pid) == Some(group),
        };
        if member {
            pages += private_pages(pid);
        }
    }
    pages * page
}

pub fn run(
    program: &str,
    args: &[String],
    dir: &Path,
    env: &[(String, String)],
    limits: &Limits,
) -> std::io::Result<Finished> {
    let mut command = Command::new(program);
    command
        .args(args)
        .current_dir(dir)
        .env_clear()
        .envs(env.iter().map(|(k, v)| (k.as_str(), v.as_str())))
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .process_group(0);
    if let Some(uid) = limits.uid {
        command.uid(uid).gid(uid);
    }
    let memory = limits.memory_mb.saturating_mul(1024 * 1024);
    let cpu_seconds = limits.timeout.as_secs() + 5;
    let own_uid = limits.uid.is_some();
    let limit_address_space = limits.limit_address_space;
    unsafe {
        command.pre_exec(move || {
            if limit_address_space {
                limit(libc::RLIMIT_DATA, memory)?;
            }
            limit(libc::RLIMIT_FSIZE, 256 * 1024 * 1024)?;
            limit(libc::RLIMIT_NOFILE, 512)?;
            limit(libc::RLIMIT_CORE, 0)?;
            limit(libc::RLIMIT_CPU, cpu_seconds)?;
            if own_uid {
                limit(libc::RLIMIT_NPROC, 256)?;
            }
            Ok(())
        });
    }

    let mut child = command.spawn()?;
    let pid = child.id() as i32;
    let logs = Arc::new(Mutex::new((Vec::new(), 0usize)));
    let (done_tx, done_rx) = mpsc::channel();
    if let Some(out) = child.stdout.take() {
        collect(
            out,
            "stdout",
            logs.clone(),
            limits.max_log_bytes,
            done_tx.clone(),
        );
    }
    if let Some(err) = child.stderr.take() {
        collect(
            err,
            "stderr",
            logs.clone(),
            limits.max_log_bytes,
            done_tx.clone(),
        );
    }
    drop(done_tx);

    let deadline = Instant::now() + limits.timeout;
    let mut timed_out = false;
    let mut over_memory = false;
    let mut next_check = Instant::now();
    let status = loop {
        if let Some(status) = child.try_wait()? {
            break status;
        }
        let check = Instant::now() >= next_check;
        if check {
            next_check = Instant::now() + Duration::from_millis(100);
        }
        if check && memory_in_use(pid, limits.uid) > memory {
            over_memory = true;
            unsafe {
                libc::kill(-pid, libc::SIGKILL);
            }
            break child.wait()?;
        }
        if Instant::now() >= deadline {
            timed_out = true;
            unsafe {
                libc::kill(-pid, libc::SIGKILL);
            }
            break child.wait()?;
        }
        std::thread::sleep(Duration::from_millis(15));
    };
    unsafe {
        libc::kill(-pid, libc::SIGKILL);
    }
    if let Some(uid) = limits.uid {
        kill_uid(uid);
    }
    let wait_until = Instant::now() + Duration::from_millis(1000);
    for _ in 0..2 {
        let left = wait_until.saturating_duration_since(Instant::now());
        if done_rx.recv_timeout(left).is_err() {
            break;
        }
    }

    let exit = if over_memory {
        Exit::Memory
    } else if timed_out {
        Exit::TimedOut
    } else if let Some(code) = status.code() {
        Exit::Code(code)
    } else {
        Exit::Signal(status.signal().unwrap_or(0))
    };
    let logs = logs.lock().unwrap().0.clone();
    Ok(Finished { exit, logs })
}
