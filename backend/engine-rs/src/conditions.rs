use regex::RegexBuilder;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::template::resolve_template;

#[derive(Clone, Debug, Deserialize)]
pub struct Condition {
    #[serde(default)]
    pub value: Option<String>,
    pub op: String,
    #[serde(default)]
    pub compare: Option<String>,
    #[serde(default, rename = "ignoreCase")]
    pub ignore_case: Option<bool>,
}

pub fn conditions_of<T: Serialize>(items: &[T]) -> Vec<Condition> {
    items
        .iter()
        .filter_map(|item| serde_json::to_value(item).ok())
        .filter_map(|value| serde_json::from_value(value).ok())
        .collect()
}

fn text_of(value: &Option<Value>) -> String {
    match value {
        None | Some(Value::Null) => String::new(),
        Some(Value::String(s)) => s.clone(),
        Some(v) => serde_json::to_string(v).unwrap_or_default(),
    }
}

fn number_of(value: &Option<Value>) -> Option<f64> {
    match value {
        Some(Value::Number(n)) => n.as_f64(),
        Some(Value::String(s)) => {
            let trimmed = s.trim();
            if trimmed.is_empty() {
                None
            } else {
                trimmed.parse::<f64>().ok().filter(|n| n.is_finite())
            }
        }
        _ => None,
    }
}

fn is_empty(value: &Option<Value>) -> bool {
    match value {
        None | Some(Value::Null) => true,
        Some(Value::String(s)) => s.trim().is_empty(),
        Some(Value::Array(items)) => items.is_empty(),
        Some(Value::Object(map)) => map.is_empty(),
        Some(_) => false,
    }
}

fn fold(text: String, ignore_case: bool) -> String {
    if ignore_case {
        text.to_lowercase()
    } else {
        text
    }
}

fn contains(left: &Option<Value>, right: &str, ignore_case: bool) -> bool {
    let needle = fold(right.to_string(), ignore_case);
    if let Some(Value::Array(items)) = left {
        return items
            .iter()
            .any(|item| fold(text_of(&Some(item.clone())), ignore_case) == needle);
    }
    fold(text_of(left), ignore_case).contains(&needle)
}

fn matches(left: &Option<Value>, pattern: &str, ignore_case: bool) -> Result<bool, String> {
    let regex = RegexBuilder::new(pattern)
        .case_insensitive(ignore_case)
        .size_limit(1 << 20)
        .build()
        .map_err(|_| format!("The regular expression \"{pattern}\" is not valid."))?;
    Ok(regex.is_match(&text_of(left)))
}

pub fn test(
    condition: &Condition,
    default_value: Option<&str>,
    scope: &Value,
) -> Result<bool, String> {
    let template = condition
        .value
        .as_deref()
        .filter(|v| !v.is_empty())
        .or(default_value)
        .unwrap_or("");
    let left = resolve_template(template, scope);
    let right = text_of(&resolve_template(
        condition.compare.as_deref().unwrap_or(""),
        scope,
    ));
    let ignore_case = condition.ignore_case.unwrap_or(false);
    let compare_numbers = |check: fn(f64, f64) -> bool| -> bool {
        match (
            number_of(&left),
            number_of(&Some(Value::String(right.clone()))),
        ) {
            (Some(a), Some(b)) => check(a, b),
            _ => false,
        }
    };
    Ok(match condition.op.as_str() {
        "equals" => fold(text_of(&left), ignore_case) == fold(right, ignore_case),
        "not_equals" => fold(text_of(&left), ignore_case) != fold(right, ignore_case),
        "contains" => contains(&left, &right, ignore_case),
        "not_contains" => !contains(&left, &right, ignore_case),
        "starts_with" => fold(text_of(&left), ignore_case).starts_with(&fold(right, ignore_case)),
        "ends_with" => fold(text_of(&left), ignore_case).ends_with(&fold(right, ignore_case)),
        "matches" => matches(&left, &right, ignore_case)?,
        "gt" => compare_numbers(|a, b| a > b),
        "gte" => compare_numbers(|a, b| a >= b),
        "lt" => compare_numbers(|a, b| a < b),
        "lte" => compare_numbers(|a, b| a <= b),
        "is_empty" => is_empty(&left),
        "is_not_empty" => !is_empty(&left),
        other => return Err(format!("The operator \"{other}\" is not known.")),
    })
}

pub fn test_group(
    any: bool,
    conditions: &[Condition],
    default_value: Option<&str>,
    scope: &Value,
) -> Result<bool, String> {
    if conditions.is_empty() {
        return Ok(false);
    }
    for condition in conditions {
        let hit = test(condition, default_value, scope)?;
        if any && hit {
            return Ok(true);
        }
        if !any && !hit {
            return Ok(false);
        }
    }
    Ok(!any)
}
