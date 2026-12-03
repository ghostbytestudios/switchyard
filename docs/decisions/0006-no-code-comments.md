# 0006. No comments in code

**Status:** accepted

## Context

Comments in code can become incorrect when the code changes. The docs folder and the decision records already explain the design.

## Decision

Do not write comments in source code. This rule applies to TypeScript, TSX, SQL, YAML and shell scripts.

- Use clear names for functions, types and variables.
- Put explanations in `docs/` or in a decision record.
- Put the reason for a change in the commit message or in the pull request.

Generated files, for example `next-env.d.ts`, are not in the scope of this rule.

## Consequences

- When you change a file, remove the comments in that file.
- Some files have comments from before this decision. Remove them when you change these files.
- Reviewers must reject new comments in code.
