# 0008. No AI attribution

**Status:** accepted

## Context

Commits, pull requests and files are the work of the project owner. AI tools help with the work. The project does not show these tools as authors.

## Decision

Do not add AI attribution to the repository or to its pull requests. This rule applies to:

- Commit authors and committers. Use the identity of the project owner.
- Commit message trailers, for example `Co-Authored-By` or session links.
- Pull request text, for example "Generated with" lines or attribution headers.
- Files in the repository.

Names of AI models and providers in the product, for example the `anthropic` provider for model keys, are not attribution. They stay.

## Consequences

- New commits and pull requests do not have AI attribution.
- Commits that are already on `main` keep their messages until the owner decides to rewrite the history of `main`.
