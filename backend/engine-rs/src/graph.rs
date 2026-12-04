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
            WorkflowNode::Approval { .. } => "approval",
            WorkflowNode::Output { .. } => "output",
            WorkflowNode::Note { .. } => "note",
        }
    }
}

pub fn is_loop_edge(edge: &WorkflowEdge) -> bool {
    edge.loop_ == Some(true)
}

pub fn is_error_edge(edge: &WorkflowEdge) -> bool {
    edge.when.as_ref().map(|w| w.to_string()).as_deref() == Some("error")
}

pub fn can_fail(kind: &str) -> bool {
    matches!(kind, "agent" | "tool" | "http" | "model_router")
}

pub fn validate_graph(graph: &WorkflowGraph) -> Result<Vec<String>, GraphError> {
    let nodes: Vec<&WorkflowNode> = graph.nodes.iter().filter(|n| n.kind() != "note").collect();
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
            "The workflow has a cycle. Use a loop edge from an approval node instead.".into(),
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

    for e in &graph.edges {
        if !is_loop_edge(e) {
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
