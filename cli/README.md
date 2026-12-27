# SmartReq CLI

Run the collections, flows and data-driven tests you build in [SmartReq](https://smart-req.vercel.app) from a terminal or a CI pipeline, with JUnit and JSON reports.

Try the browser-based client directly at **[https://smart-req.vercel.app](https://smart-req.vercel.app)** — no install or account needed. The CLI reads a workspace **folder**: the one you connect in the app with **Collections › Save to a folder (Git)**. It uses the same request engine as the app, so variables, pre-request scripts, auth, bodies and `pm.test` scripts behave the same.

## Install

```sh
npx smartreq --help                     # run without installing
npm install --save-dev smartreq         # or pin it in a project
npm install --global smartreq           # or put `smartreq` on your PATH
```

From this repository, without publishing:

```sh
npm run build:cli
node cli/dist/smartreq.mjs --help
```

It needs Node 20 or later and has no runtime dependencies: the build is one bundled file.

## Commands

```sh
smartreq run  ./api                              # every collection, in order
smartreq run  ./api "Users/Admin" Orders          # a folder and a collection
smartreq run  ./api "Users/Admin/Delete user"     # one request
smartreq bulk ./api "Users/Get user" --data users.csv -c 10
smartreq flow ./api "Checkout"                     # flows, with step-to-step values
smartreq list ./api                                # what's in the folder
smartreq compare ./api -e staging --with production # what differs between two environments
smartreq fuzz ./api "Users/Get user"               # look for crashes and bad input that's accepted
smartreq docs ./api -o ./site                      # API docs as a static website
smartreq ci   ./api                                # write a GitHub Actions or GitLab CI file
smartreq mcp  ./api                                # let an AI editor use these requests
smartreq agent                                     # local helper the app sends requests through
```

Selectors are paths of names separated by `/`. Matching ignores case, and the file slugs work too (`users/get-user`).

Guides: [compare and snapshots](https://github.com/krishnavarshney/SmartReq/blob/main/cli/docs/compare.md), [fuzzing](https://github.com/krishnavarshney/SmartReq/blob/main/cli/docs/fuzz.md), [API docs](https://github.com/krishnavarshney/SmartReq/blob/main/cli/docs/docs.md), [CI files](https://github.com/krishnavarshney/SmartReq/blob/main/cli/docs/ci.md), [AI editors (MCP)](https://github.com/krishnavarshney/SmartReq/blob/main/cli/docs/mcp.md), [flow inputs, checks and cleanup](https://github.com/krishnavarshney/SmartReq/blob/main/cli/docs/flow-steps.md).

| Option | |
| --- | --- |
| `-e, --env <name>` | Environment to use. Globals always apply. |
| `--allow-protected` | Allow POST, PUT, PATCH and DELETE when `--env` is an environment marked protected in the app. Without it the run stops before sending anything. |
| `-v, --var NAME=value` | Set or override a variable. Repeatable. |
| `-v, --var NAME` | Take the value from the shell's `$NAME`. Use this for CI secrets. |
| `-d, --data <file>` | CSV with a header row, or a JSON array of objects. The selection runs once per row. |
| `-c, --concurrency <n>` | Data rows in flight at once. Defaults: `bulk` 5, `run` 1. Requests within a row always run in order. |
| `--delay <ms>` | Pause between requests. |
| `--timeout <ms>` | Per-request timeout. Default: each request's own setting, which is 30 s. |
| `--bail` | Stop at the first failure. The rest are reported as skipped. |
| `--junit <file>` | Write a JUnit XML report. |
| `--json <file>` | Write a JSON report that includes full responses. |
| `--no-redact` | Keep secret values in the output, reports and notifications. By default they're replaced with `[redacted]`. |
| `-q, --quiet` | Print only the summary. |
| `--no-color` | Plain output. `NO_COLOR` is honoured too. |

### What counts as a failure

- **Network errors and pre-request script errors** always fail. They're reported as JUnit `<error>`.
- **A request with tests** passes when all its tests pass, whatever the status code. This lets a test like `pm.response.to.have.status(404)` pass.
- **A request without tests** fails on a 4xx or 5xx status.

Exit codes: `0` everything passed, `1` something failed, `2` bad arguments or an unreadable workspace.

### Variables between requests

Variables resolve the same way as in the app: globals, then the collection's and folders' own variables, then the environment, then `--var` (later wins). Requests set to inherit auth use their nearest folder or collection auth.

The app's secrets vault stays in the browser, so the CLI can't read it. Pass those values explicitly, for example `--var vault.apiToken="$API_TOKEN"`.

In `run` and `bulk`, a value a test script sets with `pm.environment.set('token', …)` is available to the later requests in that run (or in that data row), the same way it works in Postman's collection runner. Flows use their own extraction and `{{steps.N.body…}}` references, as in the app.

### Secrets

The app writes secret-looking variables (names containing token, secret, password, apiKey, auth and so on) to `*.secret.json`, and the folder's `.gitignore` keeps those files out of Git. In CI they won't exist, so pass the values in yourself:

```sh
smartreq run ./api -e staging --var apiToken        # reads $apiToken
smartreq run ./api -e staging --var apiToken="$TOKEN"
```

The CLI warns about any secret variable that ends up with no value.

## Contract testing

If a collection has an OpenAPI or Swagger document attached, every response is checked against it. The document is attached automatically when you import the collection from OpenAPI, or you can add it with **Settings… › Contract** on the collection. The check covers:

- the status is documented (exact, `2XX`-style range, or `default`)
- the content type is documented
- the body matches the schema

The result is reported as a test, "Matches the OpenAPI contract", with every problem's JSON path:

```
✗ Matches the OpenAPI contract (GET /users/{id} → 200): $.email should be a valid email, got "n/a"; $.posts[1].likes is null, but the schema does not allow null
```

```sh
smartreq run ./api --contract ./openapi.yaml       # or a URL; checked before the collections' own specs
smartreq run ./api --no-contract                    # skip it
```

Requests the spec doesn't describe aren't checked. The validator is deliberately lenient where real specs tend to be loose: `oneOf` passes when any branch matches, unknown formats are ignored, and objects stay open unless the schema sets `additionalProperties: false`.

## Baselines

A `--json` report doubles as a baseline. Later runs compare against it and fail on:

- requests that passed before and fail now
- a status that moves to another class (2xx → 4xx)
- tests that passed before and fail now
- **breaking response changes**: a JSON field that was removed or changed type

New fields, fixed requests and slower responses are reported but don't fail the run.

```sh
smartreq run ./api -e staging --json api/baseline.json             # record (commit it)
smartreq run ./api -e staging --baseline api/baseline.json          # compare
smartreq run ./api -e staging --baseline api/baseline.json --fail-if-slower 50
```

Secrets are replaced with `[redacted]` in reports, so a baseline is safe to commit as far as SmartReq can tell: it knows the values of your secret variables and credentials, and fields with names like `token` or `password`. It can't recognise personal data, so look through the responses first. **Reports written by 0.1.0 contain secrets in plain text.** If you committed one, rotate those keys and record the baseline again.

`--fail-if-slower 50` also fails requests that got 50% slower, as long as they're at least 50 ms slower; single requests are noisy, so pick a generous value. Data rows are matched by their values, not their position.

## Load testing

```sh
smartreq load ./api "Users/Get user" -e staging --rate 100 --duration 2m --ramp 30s \
  -t "p95<300" -t "p99<1s" -t "errors<1%" --junit reports/load.xml
```

- **Open model.** `--rate` requests start every second whether or not earlier ones have finished, so a slow server shows up as higher latency instead of a quietly lower rate. Closed-loop tools that wait for each response hide exactly the slowdowns you're looking for.
- **`--ramp`** increases the rate linearly from zero before holding it.
- **`--max-inflight`** (default 500) caps open requests. Arrivals beyond it are **dropped and counted**, not queued, so an overloaded server can't make the test look better than it was. `-t "dropped<1%"` turns that into a failure.
- **Thresholds** `-t` decide the exit code. The metrics are `p50` `p90` `p95` `p99` `max` `avg` (ms, or add `s`), `errors` and `dropped` (a count, or add `%`) and `rps`. Without thresholds, any error fails the run.
- Several selected requests are sent round-robin, and `--data` rows are used in turn. Test scripts are skipped unless you pass `--tests`. Without tests, an error is a network failure or a 4xx/5xx.

The output has a per-second line (sent, p95, in flight, errors), a summary with latency percentiles and status counts, and optional JUnit (one test case per threshold) and JSON (with a per-second timeline) reports.

One Node process comfortably drives a few hundred to a few thousand requests per second, depending on response size and the machine. Beyond that, run several machines, or use a dedicated tool such as k6 or Gatling. Only load test systems you own or are allowed to test.

## Monitors and notifications

`--notify <webhook>` posts a summary when a run fails (or every time, with `--notify-on always`). The payload includes `text` (Slack, Mattermost, Google Chat, Teams workflows), `content` (Discord), a structured `summary`, and a link to the CI run on GitHub Actions, GitLab or CircleCI.

Put that on a schedule and you have a monitor. [`examples/github-actions/api-monitor.yml`](../examples/github-actions/api-monitor.yml) checks production every 15 minutes and alerts a chat channel. [`api-tests.yml`](../examples/github-actions/api-tests.yml) runs on every push with a baseline. A browser tab can't run on a schedule, which is why monitors live here and not in the app.

## Mock server

```sh
smartreq mock ./api --port 4010          # a workspace folder
smartreq mock ./openapi.yaml             # or just a spec
```

It serves, for each route:

1. **Saved examples.** In the app, send a request that's saved in a collection, then use **Examples › Save this response as an example** in the response bar. Examples are stored in the request's file, so they're versioned in Git with everything else.
2. **Responses from OpenAPI specs** attached to collections, or passed with `--spec`. Each one uses the spec's example, or a value generated from the schema that respects its bounds and formats.

Literal path segments beat parameters (`/users/me` before `/users/{id}`), and examples beat spec responses. A client can pick a response with `Prefer: code=404`, `Prefer: example=Not found` or `?__example=Not found`; otherwise the first 2xx is sent. Every response has permissive CORS headers and an `x-smartreq-mock` header naming its source. Unknown routes get a 404 that lists the available ones. `--delay <ms>` simulates a slow network. It listens on 127.0.0.1 unless you pass `--host 0.0.0.0`.

## Agent: send the app's requests from your computer

```sh
smartreq agent                       # http://127.0.0.1:9119, accepts the hosted app
smartreq agent --port 9200 --allow-origin https://smartreq.example.com
smartreq agent --insecure            # also accept self-signed certificates
```

Browsers block APIs that don't send CORS headers, won't let a page set `Cookie`, `Host`, `Origin` or `User-Agent`, hide `Set-Cookie`, can't skip TLS verification and only report detailed timings when the server allows it. The agent is a small local server that sends requests for the [SmartReq web app](https://smart-req.vercel.app) with Node instead, so none of that applies. It prints a pairing token; paste it in the app under **Settings › Agent**, turn on **Send through the SmartReq agent**, and use **Test connection**.

What comes back: status, every header (each `Set-Cookie` separately, so the Cookies tab works), the body (text, or base64 for binary) and DNS, connect, TLS, time to first byte and download timings, which the Timeline shows. Each request uses a fresh connection, so the connection phases are always measured. Redirects are followed like `fetch` does (303 becomes GET, credentials are dropped across origins) unless the request turns redirects off, in which case you get the real 3xx response.

| Option | |
| --- | --- |
| `-p, --port <n>` | Port on 127.0.0.1. Default 9119. |
| `--allow-origin <origin>` | Also accept calls from this app origin. Repeatable. |
| `--insecure` | Skip TLS certificate verification for every upstream request. Off by default, and announced loudly when on. |
| `--max-body <MB>` | Largest request and response body. Default 50. |
| `--allow-no-origin` | Accept calls without an `Origin` header, for curl and scripts. They still need the token. |

Set `SMARTREQ_AGENT_TOKEN` (32 characters or more) to choose the token instead of getting a new one each start.

If the app can't reach the agent, it sends directly from the browser and says so once. WebSocket and SSE connections always go directly for now.

### Security model

A local server that sends arbitrary requests is a confused deputy: any website you visit could try to use it to reach your intranet or localhost services. Every call has to pass all of these checks:

- **Loopback only.** It listens on `127.0.0.1`, never on other interfaces; `--host` is refused.
- **Host check.** The `Host` header must be `127.0.0.1:<port>` or `localhost:<port>`. That defeats DNS rebinding, where an attacker's domain is re-pointed at 127.0.0.1.
- **Origin allow list.** Only the SmartReq app origins (the hosted app at `https://smart-req.vercel.app`, plus `http://localhost:5173`, `:4173`, `:5175` and the same on `127.0.0.1`) and `--allow-origin` values are accepted. Vercel preview deployments are not on the list; pass one with `--allow-origin` if you need it. Other origins and `Origin: null` get a 403 with no CORS headers, so the browser won't even let the page read the refusal. Calls without an `Origin` are refused too, since browsers always send one on these calls; `--allow-no-origin` lets local tools in, still with the token.
- **Pairing token.** 32 random bytes (base64url), required in `X-SmartReq-Agent-Token` on everything except CORS preflights, compared in constant time. A wrong or missing token gets a 401.
- **Strict CORS.** Preflights are answered only for allowed origins, including Chrome's Private Network Access preflight (`Access-Control-Allow-Private-Network: true`).
- **Limits.** Bodies are capped (`--max-body`), requests time out (the request's timeout, at most 10 minutes), only `http:` and `https:` targets are sent, and redirects to any other scheme (`file:`, `data:` and so on) are not followed.
- **TLS** is verified unless you start the agent with `--insecure`.

Anyone who has the token and can reach 127.0.0.1 on your machine can send requests as you, so treat it like a password. Restarting the agent issues a new one (unless you set `SMARTREQ_AGENT_TOKEN`). In the app, the token is stored in this browser's local storage, like the Gemini API key.

## GitHub Actions

```yaml
name: API tests
on:
  push:
  schedule:
    - cron: '17 * * * *'   # also works as a basic hourly monitor
jobs:
  api:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: 22 }
      - run: npx smartreq run ./api -e staging --var apiToken --junit reports/api.xml
        env:
          apiToken: ${{ secrets.STAGING_API_TOKEN }}
      - uses: actions/upload-artifact@v4
        if: always()
        with: { name: api-junit, path: reports/ }
```

Most CI systems (GitLab, Jenkins, CircleCI, Azure DevOps, and GitHub with a test-report action) read the JUnit file and show each request as a test case.

## Limits

- `--timeout` and the request's timeout apply. The **SSL verification** setting doesn't: Node always verifies certificates. To trust a private CA, set `NODE_EXTRA_CA_CERTS=/path/to/ca.pem`.
- Node's `fetch` ignores `HTTP(S)_PROXY` by default. Recent Node 22 and 24 releases honour it when `NODE_USE_ENV_PROXY=1` is set.
- Response history isn't written to the folder, so the CLI never sees it.

## Example

[`examples/smartreq-demo`](../examples/smartreq-demo) is a small workspace that this repository's CI runs against its mock API:

```sh
node e2e/mock-server.mjs &
node cli/dist/smartreq.mjs run examples/smartreq-demo -e local --var apiKey=dev
```
