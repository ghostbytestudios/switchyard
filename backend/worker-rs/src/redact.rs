use regex::Regex;
use std::sync::OnceLock;

fn patterns() -> &'static [Regex] {
    static PATTERNS: OnceLock<Vec<Regex>> = OnceLock::new();
    PATTERNS.get_or_init(|| {
        vec![
            Regex::new(r"sk-ant-[A-Za-z0-9_-]{10,}").unwrap(),
            Regex::new(r"sk-(proj-)?[A-Za-z0-9]{20,}").unwrap(),
            Regex::new(r"sk-or-[A-Za-z0-9_-]{20,}").unwrap(),
            Regex::new(r"gsk_[A-Za-z0-9]{20,}").unwrap(),
            Regex::new(r"xai-[A-Za-z0-9]{20,}").unwrap(),
            Regex::new(r"AIza[A-Za-z0-9_-]{30,}").unwrap(),
        ]
    })
}

pub fn redact(text: &str, secrets: &[String]) -> String {
    let mut out = text.to_string();
    for secret in secrets {
        if secret.len() >= 8 {
            out = out.replace(secret.as_str(), "[redacted]");
        }
    }
    for re in patterns() {
        out = re.replace_all(&out, "[redacted]").into_owned();
    }
    out
}

#[cfg(test)]
mod tests {
    use super::redact;

    #[test]
    fn removes_known_key_shapes() {
        let text = "a sk-ant-abcdefghij1234 b gsk_abcdefghijklmnopqrstuvwx c";
        assert_eq!(redact(text, &[]), "a [redacted] b [redacted] c");
    }

    #[test]
    fn removes_the_secrets_of_the_run() {
        let secrets = vec!["my-local-secret-42".to_string(), "short".to_string()];
        assert_eq!(
            redact("x my-local-secret-42 short", &secrets),
            "x [redacted] short"
        );
    }
}
