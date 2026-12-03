# 0011. Reject-and-revise loops

**Status:** accepted.

## Context

The engine runs a directed acyclic graph. A node runs once. An approval node stops the run for a person. Before, a rejected approval could only go forward, so the work could not go back for a revision.

Many workflows need a revise step. A reviewer rejects a draft. The writer revises it. The reviewer looks again. This needs a controlled loop, not a free cycle. A free cycle can run forever and is hard to read.

## Decision

- Add a loop edge. A loop edge has `loop: true`. It starts at an approval node, on the rejected branch, and points back to an earlier node.
- `validateGraph` keeps the forward graph acyclic. It ignores loop edges for the cycle check. It checks that each loop edge starts at an approval node, is on the rejected branch, and points back to a node that reaches the approval.
- Add `maxRevisions` to the approval node. The default is 1.
- When the approval is rejected and the revision count is below `maxRevisions`, the engine resets the nodes between the loop target and the approval, re-runs them, and the approval waits for a fresh decision.
- Past the cap, the run follows the normal rejected edge. Thus a workflow can add a "gave up" path.
- Each revision keeps its own approval decision. Add an `iteration` to the approvals table. The approval consumes only the decision for the current revision.
- The agent seed folds in the revision count. Thus the simulated provider gives a different draft for each revision.

## Consequences

- The step budget and `maxRevisions` both bound the loop. A loop cannot run forever.
- A node outside the loop body keeps its first result. Only the nodes between the loop target and the approval run again.
- The approvals table has one row for each revision. The audit log keeps each decision.
- A run snapshot now has a `revisions` map. An old snapshot without it reads as no revisions.
- The engine stays pure. The loop is part of the executor, not a new service.
