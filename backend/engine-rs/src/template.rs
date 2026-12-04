use serde_json::Value;

fn is_js_ws(c: u8) -> bool {
    matches!(c, b' ' | b'\t' | b'\n' | b'\r' | 0x0b | 0x0c)
}

fn is_ident_first(c: u8) -> bool {
    c == b'$' || c == b'_' || c.is_ascii_alphanumeric()
}

fn is_ident_rest(c: u8) -> bool {
    c == b'$' || c == b'_' || c == b'.' || c == b'-' || c.is_ascii_alphanumeric()
}

fn parse_ref_at(b: &[u8], i: usize) -> Option<(usize, String)> {
    if i + 2 > b.len() || b[i] != b'{' || b[i + 1] != b'{' {
        return None;
    }
    let mut j = i + 2;
    while j < b.len() && is_js_ws(b[j]) {
        j += 1;
    }
    if j >= b.len() || !is_ident_first(b[j]) {
        return None;
    }
    let start = j;
    j += 1;
    while j < b.len() && is_ident_rest(b[j]) {
        j += 1;
    }
    let path = std::str::from_utf8(&b[start..j]).ok()?.to_string();
    while j < b.len() && is_js_ws(b[j]) {
        j += 1;
    }
    if j + 2 > b.len() || b[j] != b'}' || b[j + 1] != b'}' {
        return None;
    }
    Some((j + 2, path))
}

fn whole_ref(template: &str) -> Option<String> {
    let b = template.as_bytes();
    let mut i = 0;
    while i < b.len() && is_js_ws(b[i]) {
        i += 1;
    }
    let (end, path) = parse_ref_at(b, i)?;
    let mut j = end;
    while j < b.len() && is_js_ws(b[j]) {
        j += 1;
    }
    if j == b.len() {
        Some(path)
    } else {
        None
    }
}

pub fn lookup(scope: &Value, path: &str) -> Option<Value> {
    let mut current = scope.clone();
    for key in path.split('.') {
        match current {
            Value::Object(ref map) => current = map.get(key)?.clone(),
            _ => return None,
        }
    }
    Some(current)
}

fn stringify(value: &Option<Value>) -> String {
    match value {
        None | Some(Value::Null) => String::new(),
        Some(Value::String(s)) => s.clone(),
        Some(v) => serde_json::to_string(v).unwrap_or_default(),
    }
}

pub fn resolve_template(template: &str, scope: &Value) -> Option<Value> {
    if let Some(path) = whole_ref(template) {
        return lookup(scope, &path);
    }
    let b = template.as_bytes();
    let mut out = String::new();
    let mut i = 0;
    let mut lit_start = 0;
    while i < b.len() {
        if let Some((end, path)) = parse_ref_at(b, i) {
            out.push_str(&template[lit_start..i]);
            out.push_str(&stringify(&lookup(scope, &path)));
            i = end;
            lit_start = end;
        } else {
            i += 1;
        }
    }
    out.push_str(&template[lit_start..]);
    Some(Value::String(out))
}

fn resolve_deep(value: &Value, scope: &Value) -> Value {
    match value {
        Value::String(s) => resolve_template(s, scope).unwrap_or(Value::Null),
        Value::Array(items) => Value::Array(items.iter().map(|v| resolve_deep(v, scope)).collect()),
        Value::Object(map) => Value::Object(
            map.iter()
                .map(|(k, v)| (k.clone(), resolve_deep(v, scope)))
                .collect(),
        ),
        other => other.clone(),
    }
}

pub fn resolve_body(template: &str, scope: &Value) -> Option<Value> {
    if template.trim().is_empty() {
        return None;
    }
    match serde_json::from_str::<Value>(template) {
        Ok(parsed) => Some(resolve_deep(&parsed, scope)),
        Err(_) => resolve_template(template, scope).filter(|v| !v.is_null()),
    }
}

pub fn render(template: &str, value_of: &dyn Fn(&str) -> String) -> String {
    let b = template.as_bytes();
    let mut out = String::new();
    let mut i = 0;
    let mut lit_start = 0;
    while i < b.len() {
        if let Some((end, path)) = parse_ref_at(b, i) {
            out.push_str(&template[lit_start..i]);
            out.push_str(&value_of(&path));
            i = end;
            lit_start = end;
        } else {
            i += 1;
        }
    }
    out.push_str(&template[lit_start..]);
    out
}

pub fn resolve_string(template: &str, scope: &Value) -> String {
    stringify(&resolve_template(template, scope))
}
