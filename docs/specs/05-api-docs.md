# 5. Published API docs

`smartreq docs ./api -o site` turns collections into a static documentation site.

## Problem

Docs drift because they're written separately from the requests people run. [Bruno already generates a standalone HTML file from a collection](https://docs.usebruno.com/html-docs/generate), so a plain static export is just catching up.

What would make these worth choosing is **docs that are checked**. SmartReq can run the requests, validate them against the contract, and say on the page when that last passed.

## Scope

**In:** a static site to host anywhere, search, code samples, checked examples, Markdown and `llms.txt` for AI tools, AI-drafted descriptions.
**Out:** hosting (there's no backend), custom domains, comments, access control, a page builder.

## What it produces

```
site/
  index.html                 overview, auth, environments
  users/get-user/index.html  one page per request
  users/get-user.md          the same content as Markdown
  llms.txt                   index for AI tools
  openapi.json               if one is attached
  assets/
```

One page per request, so links work, search engines can index them, and pages read fine without JavaScript.

### On a request page

- Name, method, URL, description.
- Parameters, body and response fields as nested tables from the spec. Without a spec they're inferred from the saved request and labelled as inferred.
- Example responses by status.
- Code samples: curl, JavaScript, Python.
- **Checked 26 Dec 2026, matches the contract**, when a report is given with `--results report.json`. Failing requests say so. With no report, nothing is claimed.
- "Open in SmartReq", using the existing share link. It's left out when the link would pass the 64 KB cap.

### Design

Reuse SmartReq's tokens and IBM Plex, light and dark. Two columns on desktop with samples pinned beside the text, one on phones. Search opens with `/` or `Cmd K`. Budget: under 100 KB of JavaScript, and a page is readable before any of it loads.

## Not leaking anything

Publishing is the one feature here where a mistake is public and permanent. So it works from an **allowlist**: a field is only published if this table says so.

| Item | Published |
| --- | --- |
| Names, descriptions, methods, URL paths | yes |
| Base URL | only from the environment given with `--env` |
| Variables | name only, never the value |
| Headers and parameters | name, and the value only if it's a plain literal without a secret name |
| Auth | type only, such as "Bearer token" |
| Saved examples | only with `--include-examples`, because they may hold real customer data |
| Scripts, history, flows, other environments | never |

By default, examples are generated from the schema. With `--include-examples`, each one goes through secret stripping and is listed in the output for review. Stripping catches secrets; it can't recognise a real person's name.

Before writing, the command prints a summary: pages, base URL, and any saved examples included. Items can be left out with `docs: false` on a request or folder.

### Untrusted text

Descriptions can come from someone else's imported spec. Render Markdown with `markdown-it` and `html: false`, which escapes raw HTML and refuses `javascript:` links. Everything else is escaped as text. The site ships with a content security policy that allows no inline scripts.

## Try it (phase 2)

Off by default, turned on with `--try-it`. It works only if the API allows the docs site's origin through CORS, and many don't. The page must say that when a call is blocked rather than show a vague network error. Keys stay in memory, are never stored, and are only sent to the published base URL.

## AI drafts (phase 3, needs PR #29)

In the app, **Draft description** on a request, folder or whole collection.

- Sends names, the URL template, field names and types. Never values.
- The draft is shown as a diff and saved to `description` only when the user accepts. The published docs contain only text a person approved.
- `smartreq docs` never calls a model, so builds are repeatable and need no key.

## Implementation

- `src/engine/docs/`: `model.ts` (workspace to an allowlisted docs model), `html.ts`, `markdown.ts`, `search.ts`. The renderer only ever receives the docs model, so it has no access to a secret to leak.
- The app's Code dialog uses `httpsnippet`, about 330 KB. For three languages, a small generator is better than adding that to the CLI.
- App: **Publish docs** in the collection menu shows a preview and the leak summary, then saves to a chosen folder where the browser supports it, or gives the CLI command.

## Phases

1. Site, search, code samples, allowlist, Markdown and `llms.txt`.
2. Checked badges, Try it, app preview.
3. AI drafts, and a "what changed" page built on the compare engine.

## Tests

- Put a different sentinel in every secret, script, history entry, unused environment and saved example of a test workspace, then search every output file. None may appear.
- Script tags, `javascript:` links and broken HTML in every text field don't execute, checked in Playwright.
- Pages work with JavaScript off, pass an automated accessibility check, and fit at 360 px wide.
- Two builds of the same workspace are byte-identical.
- A 500-request workspace builds in under 10 seconds.

**Done when:** the demo workspace's docs can go on GitHub Pages without edits, and the sentinel test is part of CI.
