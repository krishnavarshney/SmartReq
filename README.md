<div align="center">

<img src="public/favicon.svg" width="72" height="72" alt="SmartReq logo">

# SmartReq
<a href="https://www.producthunt.com/products/smartreq?embed=true&amp;utm_source=badge-featured&amp;utm_medium=badge&amp;utm_campaign=badge-smartreq" target="_blank" rel="noopener noreferrer"><img alt="SmartReq - API client in your browser. Collections in Git, tests in CI | Product Hunt" width="250" height="54" src="https://api.producthunt.com/widgets/embed-image/v1/featured.svg?post_id=1385881&amp;theme=light&amp;t=1798471698190"></a><a href="https://indietide.com/products/smartreq?utm_source=badge" target="_blank" rel="nofollow">
  <img src="https://indietide.com/badge/smartreq.svg" alt="Launched on IndieTide" width="200" height="54" />
</a><br>
**An API client that runs in your browser, keeps your collections in Git, and runs the same tests in CI.**

Debug a request, run it against a spreadsheet of inputs, and chain requests into flows. Then compare staging with production, fuzz for crashes, publish API docs, and run your tests in CI.
[![CI](https://github.com/krishnavarshney/SmartReq/actions/workflows/ci.yml/badge.svg)](https://github.com/krishnavarshney/SmartReq/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/smartreq?logo=npm&label=smartreq)](https://www.npmjs.com/package/smartreq)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178c6?logo=typescript&logoColor=white)
![React 19](https://img.shields.io/badge/React-19-149eca?logo=react&logoColor=white)
![Node](https://img.shields.io/badge/CLI-Node%2020%2B-5fa04e?logo=nodedotjs&logoColor=white)
![PWA](https://img.shields.io/badge/PWA-works%20offline-5a0fc8)

<a href="https://smart-req.vercel.app"><img src="https://img.shields.io/badge/Open_the_app-smart--req.vercel.app-7c3aed?style=for-the-badge" alt="Open the app"></a>
&nbsp;
<a href="https://www.npmjs.com/package/smartreq"><img src="https://img.shields.io/badge/npx-smartreq-cb3837?style=for-the-badge&logo=npm&logoColor=white" alt="npx smartreq"></a>

[Features](#features) · [Quick start](#quick-start) · [CLI and CI](#command-line-and-ci) · [Agent](#the-smartreq-agent) · [Architecture](#architecture) · [Development](#development) · [Roadmap](#roadmap)

<br>

<a href="docs/media/smartreq-demo.mp4"><img src="docs/media/smartreq-demo.gif" alt="24 second tour: a request answered with 200 OK, Body Builder generating 12 request bodies, a bulk run of all 12 that flags 3 failures, a four-step flow passing values between steps, and the smartreq CLI running the same tests in a terminal" width="100%"></a>

<sub>24 seconds, real app and real CLI output. <a href="docs/media/smartreq-demo.mp4">Watch it with sound (MP4)</a>.</sub>

</div>

<br>

<table>
<tr>
<td width="33%" valign="top">

**🔒 Local first**<br>
No account and no sync server. Your workspace lives in the browser, and the only traffic is the APIs you call, plus your AI provider if you add a key.

</td>
<td width="33%" valign="top">

**📁 Collections are files**<br>
One readable JSON file per request, folder, environment and flow. Diffs and reviews like code; secrets stay out of Git.

</td>
<td width="33%" valign="top">

**⚙️ Same engine in CI**<br>
`npx smartreq run` executes what you built in the app, with JUnit and JSON reports for your pipeline.

</td>
</tr>
<tr>
<td valign="top">

**📊 Data-driven runs**<br>
Run one request against a CSV or JSON file with up to 50 in parallel, then retry only the rows that failed.

</td>
<td valign="top">

**🔗 Flows**<br>
Chain requests and pass a token or an ID from one step to the next, with a sequence diagram of the whole exchange.

</td>
<td valign="top">

**📐 Contract checks**<br>
Every response is checked against your OpenAPI spec, with problems reported by JSON path.

</td>
</tr>
<tr>
<td valign="top">

**✨ Describe a flow**<br>
Say what should happen, and AI drafts the steps from your saved requests. You review it before anything runs. [See it](#flows)

</td>
<td valign="top">

**🔀 Compare and approve**<br>
See what differs between staging and production, or get told when an approved response changes. [See it](#compare-environments-and-approve-responses)

</td>
<td valign="top">

**🧪 Fuzzing**<br>
Send broken variations of a request and find the crashes, missing auth checks and bad input that gets accepted. [See it](#fuzzing)

</td>
</tr>
<tr>
<td valign="top">

**📖 API docs**<br>
Publish a collection as a static site with search, code samples and an OpenAPI file. [See it](#published-api-docs)

</td>
<td valign="top">

**🚦 CI in a click**<br>
Get a GitHub Actions or GitLab file for your workspace, with the secrets it needs listed. [See it](#add-to-ci)

</td>
<td valign="top">

**🤖 AI editors**<br>
Let Claude Code, Cursor or VS Code find and send your saved requests. Read-only by default. [See it](#use-it-from-an-ai-editor)

</td>
</tr>
</table>

## Why SmartReq

Most API clients want an account and keep your collections on their servers. SmartReq is the opposite: it's a static web app, so nothing about your APIs leaves your machine, and your collections are plain files you commit next to the code they test. The [`smartreq` CLI](cli/README.md) reads those same files and runs them with the same request engine, so a test that passes in the app passes in CI.

```mermaid
flowchart LR
    A["SmartReq in the browser<br/>(IndexedDB)"] -- "Save to a folder" --> F[("api/ folder<br/>smartreq/1 JSON files")]
    F -- "git push" --> G[Git repository]
    G --> C["CI: npx smartreq run<br/>JUnit + JSON reports"]
    A -. "optional" .-> AG["smartreq agent<br/>on 127.0.0.1"]
    AG --> API[(Your API)]
    A --> API
    C --> API
```

Bulk runs against CSV/JSON data, multi-step flows, OpenAPI contract checks, fuzzing, load tests, baselines and a mock server are built in, not plugins.

## Features

### Request

Method, URL and Send in one bar. `{{variables}}` are highlighted by where they come from (environment, data row, built-in), show their resolved value on hover, and autocomplete when you type `{{`. Paste a `curl` command into the URL field to import it.

- Params kept in sync with the URL, `:id` path variables, headers with the auto-generated ones listed
- Auth: Bearer, Basic, API key, JWT, OAuth 2.0 (client credentials and password), or **inherit** it from the folder or collection
- Bodies: JSON, form-data, URL-encoded, raw text/XML/HTML/CSV, GraphQL
- **Comments in JSON bodies**: start a line with `//` (or press `Ctrl/Cmd + /`) to switch a field off without deleting it. Commented lines are stripped before sending, Beautify keeps them, and the editor tells you how many lines won't be sent.
- **GraphQL**: fetch the schema by introspection (or load an SDL / introspection file), then get field, argument and type completions and inline validation as you type
- **WebSocket and Server-Sent Events**: connect, send and watch a live message log with filtering, pretty JSON and timestamps. SSE runs over `fetch`, so it can send headers, auth and a POST body (handy for streaming AI APIs).
- Pre-request scripts and `pm.test` style test scripts
- Cancel in-flight requests. Network, CORS, timeout and script errors come with the likely cause.
- **SmartReq agent**: send requests from your computer instead of the browser, with no CORS limits. See [The SmartReq agent](#the-smartreq-agent).
- **Share a request as a link**: the request is compressed into the link's `#fragment`, so it never touches a server. Tokens, passwords, API keys, cookies and secret-looking headers, query params and form fields are removed first, while `{{variables}}` stay as references. Opening a link adds a new tab and never sends anything. Request bodies are shared as they are, so keep literal secrets out of them or use a variable.

<img src="docs/images/jsonc-body.png" alt="A POST body with two lines commented out with //, and a note that 2 commented lines are not sent" width="100%">

<p align="center"><sub><b>JSON with comments.</b> Turn fields on and off while you experiment; what's sent is always valid JSON.</sub></p>

### Response inspection

Pretty, raw and table views with search, headers, cookies, test results, comparison with earlier responses, and CSV/XLS export. Large responses stay fast: only the lines on screen are rendered and highlighted. Save a response as a named **example**; the mock server serves it later.

**Act on any value** in a JSON response: right-click it (long-press on a phone, or Enter on the focused line) to add a test (equals, exists, is a type, has length), save it as a variable, or copy its path or value. Tests are written into the request's Tests script as plain `pm.test` lines you can read and edit. Variables go to the active environment, else the collection, else globals.

<img src="docs/images/value-actions.png" alt="Right-click menu on a customer value in a JSON response: add an equals, exists or is-a-string test, save as variable, copy path or value" width="100%">

<table>
<tr>
<td width="50%"><img src="docs/images/timeline.png" alt="Timeline tab with request phases and a response time history chart"></td>
<td width="50%"><img src="docs/images/visualize.png" alt="Visualize tab charting order items by customer with min, average, max and sum"></td>
</tr>
<tr>
<td><b>Timeline.</b> Where the time went for this response, plus the response time of recent sends against their median. When the server sends <code>Timing-Allow-Origin</code> you get DNS, TCP, TLS and TTFB; otherwise SmartReq shows the phases it measures itself.</td>
<td><b>Visualize.</b> Finds chartable data anywhere in a JSON body (lists of records, number series, repeating values, numeric fields) and plots a field or counts records by a field like <code>status</code>.</td>
</tr>
</table>

### Bulk runs

<img src="docs/images/bulk.png" alt="Bulk mode: a data grid of order IDs, a request template using {{orderId}}, and results with two failed rows" width="100%">

Upload or paste CSV/JSON, or edit the grid directly. Every `{{column}}` the template uses is checked against your data before the run. Run with 1 to 50 concurrent requests and an optional delay, pause, resume, stop, and retry only the failed rows. Results stream in with status, time and size, and the summary has p50/p95 latency and a status breakdown.

### Flows

<img src="docs/images/flow.png" alt="Flow mode: a four-step checkout journey where a token and an order ID are extracted and passed to later steps" width="100%">

Chain saved or flow-only requests. Pass values between steps with extraction rules (`{{token}}` from a body path or header) or direct references like `{{steps.1.body.id}}`. Each step shows its status, timing, request, response and tests, and a sequence diagram view shows the whole exchange.

**Describe a flow** in plain words and AI plans the steps from your saved requests. You get an unsaved draft that marks steps that change data, shows where each value comes from and flags fields it couldn't confirm. Nothing runs until you run it. Steps can also have inputs, checks and cleanup steps, with or without AI ([guide](cli/docs/flow-steps.md)).

<table>
<tr>
<td width="50%"><img src="docs/images/features/flow-draft.png" alt="A drafted six-step flow with steps that change data marked and the source of each value shown"></td>
<td width="50%"><img src="docs/images/features/flow-fix.png" alt="Suggest a fix: a proposed change to a failed check, shown as a diff with a warning that it changes a check"></td>
</tr>
<tr>
<td><b>The draft.</b> Every step comes from a saved request. Nothing is saved or sent yet.</td>
<td><b>Suggest a fix.</b> When a step fails, AI can propose a change. You see it as a diff, and the flow never reruns by itself.</td>
</tr>
</table>

### Compare environments and approve responses

Send the same requests to staging and production and see which fields were added, removed or changed type. Or approve a response as a **snapshot** and get told when it changes, in the app or in CI ([guide](cli/docs/compare.md)).

<table>
<tr>
<td width="50%"><img src="docs/images/features/compare-folder-desktop.png" alt="A collection compared between Staging and Production: one request has three breaking changes, listed by JSON path"></td>
<td width="50%"><img src="docs/images/features/compare-snapshot-desktop.png" alt="Snapshot dialog listing what changed since the approved response, with Accept and Ignore this field"></td>
</tr>
<tr>
<td><b>Two environments.</b> A whole folder at once. Only requests that read data are sent.</td>
<td><b>Snapshots.</b> What changed since you approved the response. Accept it, or ignore fields that always change.</td>
</tr>
</table>

### Fuzzing

**Fuzz…** on a request sends valid and broken variations of it and groups what goes wrong: crashes, broken contracts, bad input that gets accepted and endpoints that work without auth. Open a finding in a tab or save it as a test. Only fuzz systems you own or are allowed to test ([guide](cli/docs/fuzz.md)).

<table>
<tr>
<td width="50%"><img src="docs/images/features/fuzz-results-desktop.png" alt="Fuzz results for a Create order request: it works without auth, and it crashes when coupon is null"></td>
<td width="50%"><img src="docs/images/features/fuzz-saved-test-desktop.png" alt="The crashing request saved in a Fuzz findings folder and reopened in a tab, returning a 500"></td>
</tr>
<tr>
<td><b>Findings.</b> 100 cases grouped into the few problems behind them, with what was sent and the answer.</td>
<td><b>Saved as a test.</b> The exact request that crashed, ready to rerun until it is fixed.</td>
</tr>
</table>

### Published API docs

**Publish docs…** on a collection writes a static site with search, code samples and an OpenAPI file, ready for any static host. You see what goes public before anything is written. Readers can send requests from the page if you allow it ([guide](cli/docs/docs.md)).

<table>
<tr>
<td width="50%"><img src="docs/images/features/docs-page-desktop.png" alt="A page from a published docs site: the request, its parameters, code samples and an example response"></td>
<td width="50%"><img src="docs/images/features/docs-publish-desktop.png" alt="Publish docs dialog with a list of what goes public next to a live preview"></td>
</tr>
<tr>
<td><b>The site.</b> One page per request. It also works without JavaScript.</td>
<td><b>Before you publish.</b> A preview, and a list of exactly what goes public.</td>
</tr>
</table>

### Contract testing

Attach an OpenAPI 3 or Swagger 2 spec to a collection (automatic when you import from OpenAPI) and every response is checked against it: documented status, content type and body schema. Problems are reported by JSON path in the Tests tab, for example `$.email should be a valid email, got "n/a"`. A spec's `pattern` regexes are checked only when they're safe to run (no catastrophic backtracking). Any that are skipped are named in the result, such as `(1 pattern not checked)`, so a pass never hides a field that wasn't validated.

### Discovery

Give it a base URL and it crawls same-host GET endpoints, asks an AI model to suggest more paths from each response, and drafts an OpenAPI spec you can save as a collection. Optional, and only active once you add an AI key in Settings › AI.

**AI features** (response insights, test and script generation, flow drafts and fixes, request descriptions, Discovery) use your own key for **Google Gemini** or **OpenRouter**, kept only in your browser. Models are listed live from the provider, so nothing breaks when one is retired: Gemini's *Auto* follows the newest stable Flash model, and OpenRouter shows every model with its price and a Free filter. Answers appear as they're written.

### Workspace

- Collections and folders with drag and drop, inline rename, duplicate and keyboard navigation
- **Collection and folder settings**: variables and auth that every request inside inherits. Precedence is globals, then collection, then folders, then the environment, then the data row.
- Environments and globals, with secret-looking values masked
- **Protected environments**: mark production as protected and the URL bar turns red, POST, PUT, PATCH and DELETE ask before sending (naming the host and environment), and bulk and flow runs are blocked unless you choose to run anyway. The CLI applies the same rule and needs `--allow-protected`.
- **Secrets vault**: values encrypted on the device with your passphrase (AES-GCM, key from PBKDF2-SHA-256), used as `{{vault.name}}`. Previews show them masked, history stores them redacted, and the vault locks after 15 idle minutes.
- History grouped by day; click an entry to restore the request or bulk run
- Import OpenAPI 3 / Swagger, Postman v2.0/v2.1, Insomnia (v4 and v5), Bruno (export or the collection folder), HAR recordings and cURL; export the whole workspace as JSON
- **Moving from Postman**: drop a collection together with its environment and globals exports in one go. Before anything is imported you get a review: what was found, `{{variables}}` nothing defines, scripts that call Postman APIs SmartReq doesn't have (`pm.sendRequest`, `postman.setNextRequest` and so on), auth and file fields it can't carry over, and what to do with globals you already have. Collection and folder scripts are folded into each request in Postman's order. Imported scripts run as they are, so read ones you didn't write.
- A first-run welcome screen with the next steps: a new request, an example that sends straight away, import, or a Git folder
- Command palette, light/dark/system themes, mobile layout, installable PWA that works offline

<table>
<tr>
<td width="50%"><img src="docs/images/protected.png" alt="Sending POST with the Production environment active: the URL bar is outlined red and a dialog asks to confirm, showing the method, host and environment"></td>
<td width="50%"><img src="docs/images/welcome.png" alt="First-run welcome screen with New request, Try an example, Import, Sync a Git folder and New collection"></td>
</tr>
<tr>
<td><b>Protected environments.</b> Production says so, and asks before anything that changes data.</td>
<td><b>Welcome.</b> A fresh workspace starts with what to do next instead of an empty pane.</td>
</tr>
</table>

### On your phone

<table>
<tr>
<td width="50%" align="center"><img src="docs/images/mobile-request.png" alt="SmartReq on a phone: the request editor with the URL bar, Send button and a Request/Response switch" width="300"></td>
<td width="50%" align="center"><img src="docs/images/mobile-response.png" alt="SmartReq on a phone: a 200 OK JSON response after sending" width="300"></td>
</tr>
</table>

The same app on a phone: request and response as full-height panes, a swipe-away sidebar, no zoom-on-focus, notch-safe layout, and long-press for value actions. The newer features work there too:

<table>
<tr>
<td width="33%" align="center"><img src="docs/images/features/flow-draft-phone.png" alt="A drafted flow on a phone" width="260"></td>
<td width="33%" align="center"><img src="docs/images/features/compare-snapshot-phone.png" alt="Snapshot changes on a phone" width="260"></td>
<td width="33%" align="center"><img src="docs/images/features/fuzz-results-phone.png" alt="Fuzz results on a phone" width="260"></td>
</tr>
<tr>
<td align="center"><sub>Flow draft</sub></td>
<td align="center"><sub>Snapshot changes</sub></td>
<td align="center"><sub>Fuzz results</sub></td>
</tr>
<tr>
<td width="33%" align="center"><img src="docs/images/features/docs-try-it-phone.png" alt="Sending a request from a published docs page on a phone" width="260"></td>
<td width="33%" align="center"><img src="docs/images/features/ci-phone-light.png" alt="Add to CI on a phone" width="260"></td>
<td width="33%" align="center"><img src="docs/images/features/mcp-phone-light.png" alt="AI editor config on a phone" width="260"></td>
</tr>
<tr>
<td align="center"><sub>Published docs</sub></td>
<td align="center"><sub>Add to CI</sub></td>
<td align="center"><sub>AI editor config</sub></td>
</tr>
</table>

<details>
<summary><b>Keyboard shortcuts</b></summary>

| Shortcut | Action |
| --- | --- |
| `Ctrl/Cmd + K` | Command palette |
| `Ctrl/Cmd + Enter` | Send request |
| `Ctrl/Cmd + S` | Save request |
| `Ctrl/Cmd + B` | Toggle sidebar |
| `Ctrl/Cmd + F` | Search the response |
| `Ctrl/Cmd + /` | Comment a JSON body line in or out |

</details>

## Quick start

### Use in your browser

Open **[https://smart-req.vercel.app](https://smart-req.vercel.app)**. There's nothing to install and no account. Your workspace stays in your browser (IndexedDB), and SmartReq can be installed as an offline-capable PWA.

### Run locally

You need Node 20 or later.

```bash
git clone https://github.com/krishnavarshney/SmartReq.git
cd SmartReq
npm ci
npm run dev
```

Open http://localhost:5173. To try it against a local API with CORS already set up, run `node e2e/mock-server.mjs` and send `GET http://localhost:4010/users/1`.

To keep your workspace in a repository, use **Collections › Save to a folder (Git)** (Chromium-based browsers) and pick a folder in your project. Changes you make outside SmartReq, like a `git pull`, load when you return to the tab. If both sides changed, you choose which to keep.

## Command line and CI

The CLI runs a workspace folder headless. It's one bundled file with no runtime dependencies.

```bash
npx smartreq run examples/smartreq-demo -e local --var apiKey=dev

# or from a clone, without the npm package
npm run build:cli
node cli/dist/smartreq.mjs run examples/smartreq-demo -e local --var apiKey=dev
```

```text
Users
  ✓ Get user GET 200 15ms
      ✓ responds 200
      ✓ returns the requested user
      ✓ has an address
      ✓ Matches the OpenAPI contract (GET /users/{id} → 200)
  ✓ Errors / Server error is reported GET 500 2ms
      ✓ responds 500 with an error body
      ✓ Matches the OpenAPI contract (GET /fail → 500)

Requests 2 passed of 2, 6/6 tests passed in 24ms
```

<details open>
<summary><b>Commands and flags</b></summary>

| Command | What it does |
| --- | --- |
| `smartreq run ./api [selectors]` | Run collections, folders or single requests. JUnit (`--junit`) and JSON (`--json`) reports. |
| `smartreq bulk ./api "Users/Get user" --data users.csv` | Run requests once per data row, with concurrency. |
| `smartreq flow ./api "Checkout"` | Run flows, passing values between steps. |
| `smartreq load ./api "Users/Get user" --rate 100 --duration 2m -t "p95<300"` | Open-model load test with ramp-up and pass/fail thresholds. |
| `smartreq mock ./api --port 4010` | Serve saved examples and OpenAPI responses as a local API. |
| `smartreq list ./api` | Show what's in the folder. |
| `smartreq compare ./api -e staging --with production` | Show which responses differ between two environments. |
| `smartreq fuzz ./api "Users/Get user"` | Send valid and broken variations, and report crashes. |
| `smartreq docs ./api -o ./site` | Write API docs as a static website. |
| `smartreq ci ./api` | Write a GitHub Actions or GitLab CI file for this workspace. |
| `smartreq mcp ./api` | Let an AI editor find, send and test your saved requests. |
| `smartreq agent` | Local helper the app can send requests through, without the browser's limits. |

Useful flags: `--snapshots` checks responses against the ones you approved, `--baseline report.json` fails on regressions and breaking response changes against an earlier run, `--contract spec.yaml` checks responses against a spec, and `--notify <webhook>` posts to Slack, Discord, Teams or Google Chat when a run fails. Running a mutating request against a protected environment stops before anything is sent unless you pass `--allow-protected`. Exit codes are `0` passed, `1` failed, `2` usage or load error.

</details>

Ready-made GitHub Actions workflows are in [`examples/github-actions`](examples/github-actions): one runs your API tests on every push against a baseline, the other is a scheduled monitor. The full CLI reference is in [`cli/README.md`](cli/README.md).

### Add to CI

**Add to CI** in the Collections header writes that file for you, for GitHub Actions or GitLab, and lists the secrets to add ([guide](cli/docs/ci.md)).

<table>
<tr>
<td width="50%"><img src="docs/images/features/ci-desktop-light.png" alt="Add to CI: a generated GitHub Actions workflow and the secrets it needs"></td>
<td width="50%"><img src="docs/images/features/ci-monitor-dark.png" alt="Add to CI set to GitLab and a schedule, for a protected environment"></td>
</tr>
<tr>
<td><b>On every push.</b> The file, where to save it, and the secrets to add.</td>
<td><b>On a schedule.</b> The same for a monitor, here on GitLab.</td>
</tr>
</table>

### Use it from an AI editor

`smartreq mcp` lets Claude Code, Cursor or VS Code find and send your saved requests. It's read-only unless you allow writes, and an assistant can't choose the host. The values of your secret variables are replaced with `[redacted]`. **Settings › Agent** has the config to copy. Read [what it doesn't hide](cli/docs/mcp.md) before pointing it at sensitive data.

<img src="docs/images/features/mcp-desktop-light.png" alt="Settings, Agent tab: Connect to an AI editor, with a config for Claude Code" width="100%">

A minimal job looks like this:

```yaml
# .github/workflows/api-tests.yml
on: [push]
jobs:
  api-tests:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: 20 }
      - run: npx smartreq run ./api -e staging --junit reports/junit.xml
```

## The SmartReq agent

SmartReq sends requests with `fetch` from the page, so the browser's rules apply:

| Browser limit | With the agent |
| --- | --- |
| The API has to allow your origin through CORS | No CORS check |
| `Host`, `Cookie` and some other headers can't be set | Any header |
| `Set-Cookie` and some response headers are hidden | All headers readable |
| TLS verification can't be turned off | Self-signed certificates with `--insecure` |
| Detailed timing needs `Timing-Allow-Origin` | DNS, connect, TLS and TTFB measured by Node |

Run `npx smartreq agent`, paste its pairing token in **Settings › Agent**, and HTTP requests go from your computer. From 0.1.1 it accepts the hosted app at smart-req.vercel.app without extra flags; Chrome may ask once whether the page can access devices on your local network, which you need to allow.

<img src="docs/images/agent.png" alt="Settings, Agent tab: the npx smartreq agent command, the agent switched on and connected to agent 0.1.1" width="100%">

It listens on 127.0.0.1 only, checks the Host header, answers only the app's origins and rejects calls without the token; see [the security model](cli/README.md#security-model). Single sends and bulk runs go through it today. Flows, discovery, OAuth token requests, WebSocket and SSE still go from the browser.

Other limits the agent doesn't change: WebSocket handshakes can't carry custom headers (put credentials in the URL or the first message), and saving to a folder uses the File System Access API, which only Chromium-based browsers support.

## Architecture

<details>
<summary><b>Source layout</b></summary>

```text
src/
  api/              request engine: builds and sends requests (shared with the CLI)
  agent/            wire protocol shared with `smartreq agent`, and the app's client for it
  components/
    request/        request composer, tabs, URL bar
    response/       response viewer, Timeline, Visualize, tests
    bulk/ flow/     bulk runner and flow builder
    discovery/      endpoint discovery
    sidebar/ modals/
    ui/             app primitives built on shadcn/ui
    shadcn/         shadcn/ui sources, kept close to upstream
    animate-ui/     Animate UI's animated Lucide icons, as published in its registry
  storage/          IndexedDB store, smartreq/1 file format, folder sync, secrets vault
  utils/            variables, scripting sandbox, OpenAPI, GraphQL, contract validator
    importers/      Insomnia, Bruno and HAR
cli/src/            smartreq CLI: run, bulk, flow, load, compare, fuzz, docs, ci, mcp, mock, agent
e2e/                Playwright suites (desktop and mobile) and a mock API
examples/           demo workspace and GitHub Actions workflows
```

</details>

A few decisions worth knowing about:

- **One request engine.** `src/api` and the variable, scripting and contract code run unchanged in the browser and in Node. The CLI is bundled from the same sources with esbuild, so a test that passes in the app passes in CI.
- **A plain file format.** The `smartreq/1` format writes one JSON file per request, folder, environment and flow, with sorted keys and slugged file names. It's meant to be readable in a pull request.
- **No invented numbers.** Timing, size and contract results show what was actually measured, and say so when something isn't available.

Stack: React 19, TypeScript (strict), Vite 7, Tailwind CSS 4, shadcn/ui (Radix) animated with Animate UI and Motion, Chart.js, Sonner, Vitest and Playwright. Fonts (IBM Plex Sans and Mono) are self-hosted.

## Development

```bash
npm run dev         # dev server on http://localhost:5173
npm run typecheck
npm test            # unit tests (Vitest)
npm run e2e         # Playwright: builds, serves, starts a mock API, runs desktop and mobile
npm run build       # production bundle in dist/
npm run build:cli   # bundle the CLI to cli/dist/smartreq.mjs
```

The README screenshots come from `node scripts/readme-screenshots.mjs`, and the demo video in `docs/media/` is composed from captures of the real app. It starts a small demo API and an agent, seeds a workspace, and drives the real app, so run it against `npx vite preview --port 4173` after `npm run build` and `npm run build:cli` whenever the UI changes.

CI runs type checking, unit tests, a production build, the e2e suite and the CLI against the mock API on every push. Playwright traces are off by default; rerun a failing test with `npx playwright test <file> --trace on`.

<details>
<summary><b>Working on the UI components</b></summary>

`src/components/shadcn/` holds shadcn/ui components as published upstream, with only import paths adapted and two marked fixes. To update one, copy it again from upstream and reapply the import paths. App-specific behaviour belongs in `src/components/ui/`.

The shadcn components run on Animate UI's Radix primitives (`@animate-ui/react/primitives/radix-ui`), applied with `npx @animate-ui/cli animate <component>`: after copying a component again from upstream, run that on it. Icons come from `src/components/ui/icons.tsx`, which maps Lucide names onto the animated icons in `src/components/animate-ui/icons/` and falls back to `lucide-react` for the rest. An animated icon inside `Button` or `IconButton` plays when the button is hovered, and reduced motion keeps every icon still.

</details>

## Roadmap

Being considered next, in no promised order:

- OAuth 2.0 authorization code with PKCE, completed in a popup instead of pasting the token
- Exporting to Postman, Insomnia and Bruno, so moving back out is as easy as moving in
- Sending flows, discovery and OAuth token requests through the SmartReq agent too
- Reading vault secrets in the CLI from environment variables or the OS keychain (today you pass them with `--var vault.name=…`)

gRPC is not planned for the browser app, since browsers can't speak native gRPC.

## Contributing

Issues and pull requests are welcome. For anything larger than a small fix, open an issue first so we can agree on the approach.

Before you open a pull request, make sure `npm run typecheck`, `npm test` and `npm run e2e` pass, and add tests for behaviour you change. Keep UI changes consistent with the existing components in `src/components/ui/`.

## License

[MIT](LICENSE)
