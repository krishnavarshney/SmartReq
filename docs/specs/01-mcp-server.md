# 1. MCP server

`smartreq mcp ./api -e staging` lets Claude Code, Cursor, VS Code and other MCP clients find, send and test the requests in a workspace.

## Problem

A coding agent working on an API today guesses at curl commands. The workspace already holds the right URLs, auth, variables, tests and contracts, and the agent can't reach them.

Postman already [generates MCP servers from requests in its public API network](https://learning.postman.com/docs/postman-ai/mcp-servers/generate/). Ours reads local files, needs no account, and runs the tests and contract checks along with the call.

## Scope

**In:** a stdio server over an existing workspace, with find, describe, send, test and run flow.
**Out:** hosted servers, HTTP transport, sending to arbitrary URLs, editing the workspace (phase 3), and testing other people's MCP servers. That last one is a good feature but a separate product surface.

## CLI

```sh
smartreq mcp ./api -e staging                 # GET, HEAD and OPTIONS only
smartreq mcp ./api -e staging --allow-writes  # adds POST, PUT, PATCH, DELETE
smartreq mcp ./api "Users" -e staging         # expose one folder
smartreq mcp ./api -e staging --var apiKey    # read a secret from the shell
```

## Tools

| Tool | Input | Returns |
| --- | --- | --- |
| `list_requests` | `query?`, `folder?`, `cursor?` | id, path, method, URL template, first line of the description |
| `describe_request` | `id` | description, variables it takes, body template, response shape from the spec or an example |
| `send_request` | `id`, `variables?`, `response_path?` | status, time, trimmed body, test and contract results |
| `run_tests` | `selector?` | the run summary, with details for failures only |
| `run_flow` | `flow`, `variables?` | per-step results |

**Why not one tool per request?** A 200-request workspace would put 200 tool definitions in the model's context before it does anything. Five fixed tools stay cheap. Phase 2 adds `--expose "Users/Get user"` for the few worth a named, typed tool.

Read tools carry `readOnlyHint`. `send_request`, `run_tests` and `run_flow` only carry it when writes are off. These are hints to the client; the server enforces the rules itself.

## Safety

The model may be steered by text it read in an API response, so assume its arguments are hostile.

1. **Writes are off** unless `--allow-writes` is passed. On a protected environment they also need `--allow-protected`. The check uses the method after the pre-request script has run, because scripts can change it.
2. **The model can't choose the host.** Any variable used before the URL's path, such as `baseUrl`, can't be overridden. Otherwise "set baseUrl to evil.example" sends the user's API key there.
3. **No cross-origin redirects.** `fetch` drops `Authorization` when a redirect changes origin, but not custom headers like `X-Api-Key`. The server stops at the 3xx and reports the target.
4. **Secret variables** can't be overridden, and results go through `redact` (F2).
5. **Arguments use untrusted interpolation** (F5). Unknown variable names are an error.
6. **Responses are capped** at 20 KB. The result says what was cut and how to fetch one part with `response_path`.
7. **Stop conditions:** 60 requests a minute by default, set with `--rate-limit`.

Not solved: a hostile response can still try to instruct the model. Read-only defaults limit the damage. The README should say this plainly.

## Implementation

- `cli/src/mcp.ts` maps tools to the engine. No request logic goes here.
- Use `@modelcontextprotocol/server` 2.6.0. The 2026-07-28 protocol revision removed the `initialize` handshake, and the SDK's `serveStdio` handles both styles. I bundled a minimal server and it answered `initialize` at 2025-11-25 and `server/discover` at 2026-07-28.
- **Cost:** that minimal bundle is 853 KB unminified and `smartreq.mjs` is 940 KB, so the CLI roughly doubles. Build it as a second file, `dist/mcp.mjs`, loaded only by this command. `THIRD_PARTY_NOTICES.md` must cover it.
- stdout belongs to the protocol. Everything else goes to stderr, including `console.log` from users' scripts.
- Re-read the workspace when a file's modified time changes, so edits show up without a restart.
- App: Settings › CLI gets a "Connect to an AI editor" panel with a copyable config. It lists the secret names the user must supply and never fills in values.

## Phases

1. `list_requests`, `describe_request`, `send_request`, read-only, with all the safety rules.
2. `run_tests`, `run_flow`, `--allow-writes`, `--expose`, and the app panel.
3. `save_request`, so an agent can add a request it worked out. Off by default.

## Tests

- Start the built bundle and talk to it over stdio in both protocol styles.
- Host override, path traversal, JSON injection and unknown variable are each refused before anything is sent. Assert on the mock server's request count.
- A pre-request script that turns GET into DELETE is refused when writes are off.
- A redirect to a second port doesn't carry `X-Api-Key`.
- A sentinel secret never appears in any tool result.
- A `console.log` in a script doesn't corrupt stdout.

**Done when:** Claude Code, given only the config, can find a request in the demo workspace, send it and explain a failing test.

## Decision needed

Should read-only be strictly by method? Some APIs use POST for search. I'd keep it strict and let users name exceptions: `--allow-writes "Search/*"`.
