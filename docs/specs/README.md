# Feature specs

Status: draft, nothing here is built yet. File references are to `main` at `bbf40ae`, except the AI layer, which is on PR #29.

| Order | Spec | Size | Needs |
| --- | --- | --- | --- |
| 0 | [Foundations](00-foundations.md) | M | nothing |
| 1 | [MCP server](01-mcp-server.md) | M | 0 |
| 2 | [Environment compare and snapshots](02-compare-and-snapshots.md) | L | 0 |
| 3 | [CI generator](03-ci-generator.md) | S | 0, better after 2 |
| 4 | [Fuzzing](04-fuzzing.md) | L | 0 |
| 5 | [Published API docs](05-api-docs.md) | L | 0 |
| 6 | [Agentic flow builder](06-agentic-flow-builder.md) | L | 0, PR #29 |

Sizes are relative to each other, not time estimates.

## Why this order

- **Foundations first.** Two of the items are existing bugs that lose data or leak secrets. The rest are needed by three or more features.
- **MCP second.** It's mostly a new front end on the existing engine, and it puts SmartReq inside editors people already have open.
- **Snapshots before CI.** The generated pipeline should run snapshots, so generating it first means generating it twice.
- **Agentic flows last.** It has the most unknowns, and its quality depends on the user's model. Everything before it works without AI.

## Rules that apply to every spec

1. No backend. Everything runs in the browser, the CLI or the user's own CI.
2. Protected environments keep their meaning. No feature gets a quieter way around `guardProtected` or `askProtected`.
3. Secrets never go into a file, report, prompt or tool result.
4. Engine code is pure and lives in `src/`, so the app and CLI share it. `cli/src/` holds only argument parsing and output.
5. CLI exit codes stay `0` passed, `1` failed, `2` usage error.
6. New workspace fields are optional, and `smartreq/1` files without them load unchanged.

## What already exists

These aren't in scope because they already work: load testing (`smartreq load`), the mock server (`smartreq mock`), response contract checks, chat notifications (`--notify`), shape comparison against a saved report (`--baseline`), and two GitHub Actions templates in `examples/github-actions/`.
