use std::collections::{HashMap, HashSet};

use crate::schema::{WorkflowEdge, WorkflowGraph, WorkflowNode};

#[derive(Debug, Clone)]
pub struct GraphError(pub String);

impl std::fmt::Display for GraphError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}", self.0)
    }
}

impl std::error::Error for GraphError {}

impl WorkflowNode {
    pub fn id(&self) -> &str {
        match self {
            WorkflowNode::Trigger { id, .. } => id,
            WorkflowNode::Schedule { id, .. } => id,
            WorkflowNode::Agent { id, .. } => id,
            WorkflowNode::Tool { id, .. } => id,
            WorkflowNode::Http { id, .. } => id,
            WorkflowNode::Router { id, .. } => id,
            WorkflowNode::ModelRouter { id, .. } => id,
            WorkflowNode::Foreach { id, .. } => id,
            WorkflowNode::Loop { id, .. } => id,
            WorkflowNode::Subworkflow { id, .. } => id,
            WorkflowNode::Code { id, .. } => id,
            WorkflowNode::Approval { id, .. } => id,
            WorkflowNode::Output { id, .. } => id,
            WorkflowNode::Note { id, .. } => id,
        }
    }

    pub fn name(&self) -> &str {
        match self {
            WorkflowNode::Trigger { name, .. } => name,
            WorkflowNode::Schedule { name, .. } => name,
            WorkflowNode::Agent { name, .. } => name,
            WorkflowNode::Tool { name, .. } => name,
            WorkflowNode::Http { name, .. } => name,
            WorkflowNode::Router { name, .. } => name,
            WorkflowNode::ModelRouter { name, .. } => name,
            WorkflowNode::Foreach { name, .. } => name,
            WorkflowNode::Loop { name, .. } => name,
            WorkflowNode::Subworkflow { name, .. } => name,
            WorkflowNode::Code { name, .. } => name,
            WorkflowNode::Approval { name, .. } => name,
            WorkflowNode::Output { name, .. } => name,
            WorkflowNode::Note { name, .. } => name,
        }
    }

    pub fn kind(&self) -> &'static str {
        match self {
            WorkflowNode::Trigger { .. } => "trigger",
            WorkflowNode::Schedule { .. } => "schedule",
            WorkflowNode::Agent { .. } => "agent",
            WorkflowNode::Tool { .. } => "tool",
            WorkflowNode::Http { .. } => "http",
            WorkflowNode::Router { .. } => "router",
            WorkflowNode::ModelRouter { .. } => "model_router",
            WorkflowNode::Foreach { .. } => "foreach",
            WorkflowNode::Loop { .. } => "loop",
            WorkflowNode::Subworkflow { .. } => "subworkflow",
            WorkflowNode::Code { .. } => "code",
            WorkflowNode::Approval { .. } => "approval",
            WorkflowNode::Output { .. } => "output",
            WorkflowNode::Note { .. } => "note",
        }
    }
}

pub fn code_tool_name(node: &WorkflowNode) -> Option<&str> {
    match node {
        WorkflowNode::Code { config, .. } => config.tool.as_ref().map(|tool| tool.name.as_str()),
        _ => None,
    }
}

pub fn is_flow_node(node: &WorkflowNode) -> bool {
    node.kind() != "note" && code_tool_name(node).is_none()
}

pub fn is_loop_edge(edge: &WorkflowEdge) -> bool {
    edge.loop_ == Some(true)
}

pub fn is_error_edge(edge: &WorkflowEdge) -> bool {
    edge.when.as_ref().map(|w| w.to_string()).as_deref() == Some("error")
}

pub fn is_loop_kind(kind: &str) -> bool {
    kind == "foreach" || kind == "loop"
}

pub fn loop_body(forward: &[&WorkflowEdge], loop_id: &str) -> Vec<String> {
    let mut body: Vec<String> = Vec::new();
    let mut stack: Vec<String> = forward
        .iter()
        .filter(|e| e.source == loop_id && e.route.as_deref() == Some("each"))
        .map(|e| e.target.clone())
        .collect();
    while let Some(id) = stack.pop() {
        if body.contains(&id) {
            continue;
        }
        body.push(id.clone());
        for e in forward {
            if e.source == id {
                stack.push(e.target.clone());
            }
        }
    }
    body
}

pub fn can_fail(kind: &str) -> bool {
    matches!(
        kind,
        "agent" | "tool" | "http" | "model_router" | "subworkflow" | "code"
    )
}

pub fn validate_graph(graph: &WorkflowGraph) -> Result<Vec<String>, GraphError> {
    let nodes: Vec<&WorkflowNode> = graph.nodes.iter().filter(|n| is_flow_node(n)).collect();
    let tools: Vec<&WorkflowNode> = graph
        .nodes
        .iter()
        .filter(|n| code_tool_name(n).is_some())
        .collect();
    let tool_names: HashSet<&str> = tools.iter().filter_map(|n| code_tool_name(n)).collect();
    if tool_names.len() != tools.len() {
        return Err(GraphError(
            "Two code nodes are tools with the same name.".into(),
        ));
    }
    for e in &graph.edges {
        if let Some(tool) = tools
            .iter()
            .find(|n| n.id() == e.source || n.id() == e.target)
        {
            return Err(GraphError(format!(
                "The node \"{}\" is a tool for agents. A tool cannot have connections.",
                tool.name()
            )));
        }
    }
    let mut ids: Vec<String> = Vec::new();
    let mut id_set: HashSet<String> = HashSet::new();
    let mut type_of: HashMap<String, &str> = HashMap::new();
    for n in &nodes {
        ids.push(n.id().to_string());
        id_set.insert(n.id().to_string());
        type_of.insert(n.id().to_string(), n.kind());
    }
    if id_set.len() != nodes.len() {
        return Err(GraphError("Two nodes share an id.".into()));
    }
    let entries: Vec<&WorkflowNode> = nodes
        .iter()
        .copied()
        .filter(|n| n.kind() == "trigger" || n.kind() == "schedule")
        .collect();
    if entries.len() != 1 {
        return Err(GraphError(
            "The workflow needs exactly one trigger or schedule node.".into(),
        ));
    }
    let entry = entries[0];

    for e in &graph.edges {
        if !id_set.contains(&e.source) || !id_set.contains(&e.target) {
            return Err(GraphError(format!(
                "Edge {} points at a missing node.",
                e.id
            )));
        }
        if e.target == entry.id() {
            return Err(GraphError(format!(
                "Edge {} points into the {} node.",
                e.id,
                entry.kind()
            )));
        }
        if is_error_edge(e) {
            if !can_fail(type_of.get(e.source.as_str()).copied().unwrap_or("")) {
                return Err(GraphError(format!(
                    "Edge {} is an error branch, but its source node has no error output.",
                    e.id
                )));
            }
            if is_loop_edge(e) {
                return Err(GraphError(format!(
                    "Edge {} is an error branch. An error branch cannot be a loop edge.",
                    e.id
                )));
            }
        }
    }

    let forward: Vec<&WorkflowEdge> = graph.edges.iter().filter(|e| !is_loop_edge(e)).collect();
    let mut indegree: HashMap<String, i64> = ids.iter().map(|id| (id.clone(), 0)).collect();
    for e in &forward {
        *indegree.get_mut(&e.target).unwrap() += 1;
    }
    let mut queue: std::collections::VecDeque<String> = ids
        .iter()
        .filter(|id| indegree[*id] == 0)
        .cloned()
        .collect();
    if queue.is_empty() {
        return Err(GraphError("The workflow has no starting node.".into()));
    }
    let mut order: Vec<String> = Vec::new();
    while let Some(id) = queue.pop_front() {
        order.push(id.clone());
        for e in &forward {
            if e.source != id {
                continue;
            }
            let left = indegree[&e.target] - 1;
            indegree.insert(e.target.clone(), left);
            if left == 0 {
                queue.push_back(e.target.clone());
            }
        }
    }
    if order.len() != id_set.len() {
        return Err(GraphError(
            "The workflow has a cycle. Use a for-each node, a loop node or the rejected output of an approval node to go back.".into(),
        ));
    }

    let reaches = |from: &str, to: &str| -> bool {
        let mut seen: HashSet<String> = HashSet::new();
        let mut stack: Vec<String> = forward
            .iter()
            .filter(|e| e.source == from)
            .map(|e| e.target.clone())
            .collect();
        while let Some(id) = stack.pop() {
            if id == to {
                return true;
            }
            if seen.contains(&id) {
                continue;
            }
            seen.insert(id.clone());
            for e in &forward {
                if e.source == id {
                    stack.push(e.target.clone());
                }
            }
        }
        false
    };

    let name_of: HashMap<&str, &str> = nodes.iter().map(|n| (n.id(), n.name())).collect();
    let loop_edges: Vec<&WorkflowEdge> = graph.edges.iter().filter(|e| is_loop_edge(e)).collect();

    for node in &nodes {
        if !is_loop_kind(node.kind()) {
            continue;
        }
        let (id, name) = (node.id(), node.name());
        for e in forward.iter().filter(|e| e.source == id) {
            let route = e.route.as_deref();
            if route != Some("each") && route != Some("done") {
                return Err(GraphError(format!(
                    "Edge {} must start at the each output or the done output of \"{name}\".",
                    e.id
                )));
            }
        }
        let body = loop_body(&forward, id);
        if body.is_empty() {
            return Err(GraphError(format!(
                "\"{name}\" needs a connection from its each output to the first node of its body."
            )));
        }
        for member in &body {
            if type_of.get(member.as_str()).copied() == Some("approval") {
                return Err(GraphError(format!(
                    "The approval node \"{}\" cannot be in the body of \"{name}\".",
                    name_of.get(member.as_str()).copied().unwrap_or("")
                )));
            }
        }
        let back: Vec<&&WorkflowEdge> = loop_edges
            .iter()
            .filter(|e| {
                e.target == id && type_of.get(e.source.as_str()).copied() != Some("approval")
            })
            .collect();
        if back.len() != 1 {
            return Err(GraphError(format!(
                "\"{name}\" needs one loop edge from the last node of its body back to \"{name}\"."
            )));
        }
        if !body.contains(&back[0].source) {
            return Err(GraphError(format!(
                "Loop edge {} must start at a node in the body of \"{name}\".",
                back[0].id
            )));
        }
        for e in &forward {
            if !body.contains(&e.target) {
                continue;
            }
            if e.source == id && e.route.as_deref() == Some("done") {
                return Err(GraphError(format!(
                    "The done output of \"{name}\" connects to \"{}\", but that node is in the body of \"{name}\".",
                    name_of.get(e.target.as_str()).copied().unwrap_or("")
                )));
            }
            if e.source != id && !body.contains(&e.source) {
                return Err(GraphError(format!(
                    "Edge {} goes into the body of \"{name}\" from outside. Connect it to \"{name}\" instead.",
                    e.id
                )));
            }
        }
    }

    for e in &graph.edges {
        if !is_loop_edge(e) {
            continue;
        }
        if is_loop_kind(type_of.get(e.target.as_str()).copied().unwrap_or(""))
            && type_of.get(e.source.as_str()).copied() != Some("approval")
        {
            continue;
        }
        if type_of.get(e.source.as_str()).copied() != Some("approval") {
            return Err(GraphError(format!(
                "Loop edge {} must start at an approval node.",
                e.id
            )));
        }
        if e.when.as_ref().map(|w| w.to_string()) != Some("rejected".to_string()) {
            return Err(GraphError(format!(
                "Loop edge {} must be on the rejected branch.",
                e.id
            )));
        }
        if e.target == e.source || !reaches(&e.target, &e.source) {
            return Err(GraphError(format!(
                "Loop edge {} must point back to a node before the approval.",
                e.id
            )));
        }
    }

    Ok(order)
}
