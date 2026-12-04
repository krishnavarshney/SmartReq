# SmartReq

A browser-based API client for debugging single requests, running a request template against a dataset, chaining requests into flows, and discovering endpoints.

Everything runs in the browser. Workspaces, history and settings are stored in `localStorage`; nothing is sent anywhere except the APIs you call (and Google's Gemini API, only if you add a key for the AI features).

## Modes

### Request
- Method, URL and Send in one bar. `{{variables}}` are highlighted by source (environment, data row, built-in) with their resolved value on hover; type `{{` for suggestions. Paste a `curl` command into the URL field to import it.
- Params (kept in sync with the URL), path variables (`:id`), auth (Bearer, Basic, API key, JWT, OAuth 2.0 client-credentials/password), headers (with the auto-generated ones listed), body (JSON, form-data, urlencoded, raw text/XML/HTML/CSV, GraphQL), pre-request scripts, tests, per-request timeout and redirect settings.
- Response viewer: status/time/size with breakdowns, pretty/raw/table views with search (`Ctrl/Cmd+F`), headers, tests, real resource timing (when the server sends `Timing-Allow-Origin`), charts, compare with earlier responses, export to CSV/XLS.
- Cancel an in-flight request; network, CORS, timeout and script errors are reported with likely causes.

### Bulk
- Load data by upload (CSV/JSON), paste, or editing the grid directly. Every `{{column}}` the template uses is checked against your columns and globals before the run.
- Run with 1–50 concurrent requests and an optional delay. Pause, resume, stop (in-flight requests are aborted), and retry only failed rows.
- Live progress with rate and ETA, a filterable results grid, per-row request/response detail, a summary with p50/p95 latency and status distribution, and a flattened CSV export.

### Flow
- Chain saved or flow-only requests and run them in order.
- Pass data between steps with extraction rules (`{{token}}` from a body path or header) or direct references such as `{{steps.1.body.id}}`.
- Per-step status, timing, request, response and tests; optional stop on failure; sequence diagram view.

### Discovery
- Give it a base URL and it crawls same-host GET endpoints (up to 40 requests), using Gemini to suggest further paths from each response, then drafts an OpenAPI spec. Results can be opened in the Request tab or saved as a collection. Requires a Gemini API key (Settings → AI).

## Workspace
- Collections and folders with drag and drop, inline rename, duplicate and keyboard navigation.
- Environments plus globals; secret-looking values are masked.
- History grouped by day; clicking an entry restores the request or bulk run.
- Import OpenAPI 3 / Swagger (JSON or YAML), Postman collections (v2.0/v2.1) and cURL. Export/import the whole workspace as JSON from Settings.
- Command palette (`Ctrl/Cmd+K`), light/dark/system themes, mobile layout.

| Shortcut | Action |
| --- | --- |
| `Ctrl/Cmd+K` | Command palette |
| `Ctrl/Cmd+Enter` | Send request |
| `Ctrl/Cmd+S` | Save request |
| `Ctrl/Cmd+B` | Toggle sidebar |

## Git and CI
- **Save to a folder.** In Chromium browsers, Collections › *Save to a folder (Git)* keeps the workspace in a local folder, such as your project's repository: one readable JSON file per request, folder, environment and flow, with stable key order so diffs stay small. Secret variable values go to `*.secret.json`, which the folder's `.gitignore` excludes. Edits made outside SmartReq (`git pull`, an editor) load when you return to the tab; if both sides changed, you pick which to keep. Response history stays in the browser.
- **Run it in CI.** The [`smartreq` CLI](cli/README.md) runs that folder's collections, data-driven bulk runs and flows headless with the app's request engine, and writes JUnit or JSON reports:

  ```bash
  npm run build:cli
  node cli/dist/smartreq.mjs run ./api -e staging --var apiToken --junit reports/api.xml
  ```

- **Contract testing.** Attach an OpenAPI spec to a collection (automatic on OpenAPI import, or *Settings… › Contract*) and every response is checked against it: documented status, content type and body schema, with each problem reported by JSON path in the Tests tab.
- **Load tests, baselines and monitors** run from the CLI: `smartreq load` (arrival rate, ramp, p50–p99, thresholds), `--baseline` (fail on regressions and breaking response changes against an earlier run) and `--notify` on a schedule. See [`examples/github-actions`](examples/github-actions).
- Workspace data (collections, history, bulk data) lives in IndexedDB, not localStorage, so large histories and datasets fit.

## Browser limits
SmartReq makes requests with `fetch` from the page, so the browser's rules apply:
- The API must allow your origin via CORS.
- `Set-Cookie` and some headers are hidden from JavaScript; certain request headers (e.g. `Host`, `Cookie`) can't be set.
- TLS verification can't be turned off.
- Detailed timing is only available when the server sends `Timing-Allow-Origin`.

## Development

```bash
npm ci
npm run dev        # http://localhost:5173
npm run typecheck
npm test
npm run build      # production bundle in dist/
npm run e2e        # Playwright end-to-end suite (builds, serves, starts a mock API)
npm run build:cli  # bundle the CLI to cli/dist/smartreq.mjs
```

The e2e suite runs desktop and mobile projects against the production build and a local mock API (`e2e/mock-server.mjs`). Traces are off by default; re-run a failing test with `npx playwright test <file> --trace on` to debug it.

SmartReq is an installable PWA: after the first visit the app shell works offline. New versions are offered with a "Reload" prompt rather than applied mid-session.

Stack: React 19, TypeScript (strict), Vite 7, Tailwind CSS 4, shadcn/ui (Radix), Sonner, Vitest. Fonts (IBM Plex Sans, IBM Plex Mono) are self-hosted.

UI components: `src/components/shadcn/` holds shadcn/ui sources as published upstream (only import paths adapted, plus two marked fixes). `src/components/ui/` holds the app's primitives built on them, with the app's density, tokens and APIs. To update a shadcn component, copy it again from the shadcn repo and re-apply the import paths.

## License

MIT
