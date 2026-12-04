use switchyard_engine::ToolSpec;

pub fn wire_name(name: &str) -> String {
    name.chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '_' || c == '-' {
                c
            } else {
                '_'
            }
        })
        .take(64)
        .collect()
}

pub fn real_name(wire: &str, tools: &[ToolSpec]) -> String {
    tools
        .iter()
        .find(|t| wire_name(&t.name) == wire)
        .map(|t| t.name.clone())
        .unwrap_or_else(|| wire.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_dotted_name_goes_out_safe_and_comes_back_whole() {
        let tools = vec![ToolSpec {
            name: "kb.search".into(),
            description: String::new(),
            parameters: None,
        }];
        assert_eq!(wire_name("kb.search"), "kb_search");
        assert_eq!(real_name("kb_search", &tools), "kb.search");
        assert_eq!(real_name("other", &tools), "other");
    }
}
