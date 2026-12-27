# API docs

`smartreq docs` writes a workspace's API docs as a static website: one page per request, with fields, example responses and code samples in curl, JavaScript and Python. There is nothing to run on a server. Put the folder on any host, or open `index.html` from your disk.

```sh
smartreq docs ./api -o site -e production
```

In the app, open a collection's menu and choose **Publish docs…**. You get the same site, a preview, and a list of what will be public before anything is saved.

## Options

| Option | What it does |
| --- | --- |
| `-o, --output <dir>` | Folder to write to. It must be empty, or hold an earlier build. |
| `--dry-run` | Show what would be public, and write nothing. |
| `--title <text>` | Site title. The workspace or collection name otherwise. |
| `-e, --env <name>` | Publish this environment's address. |
| `--results <file>` | Show when each request was last checked. |
| `--changes-from <src>` | Add a "What changed" page. |
| `--include-examples` | Publish saved responses and the examples written in the spec. |
| `--try-it` | Let readers send requests from the page. |
| `--allow-protected` | Offer Try it for requests that change data on a protected environment. |

Name collections, folders or requests after the workspace to publish only those: `smartreq docs ./api "Users/Admin" -o site`.

Exit codes: 0 when the site was written, 2 when it couldn't be. Nothing is written in that case.

## What is public

Published:

- names and descriptions of collections, folders and requests
- methods, URL paths, parameter names, field names, types and limits
- values of parameters and headers written directly in a request, such as `limit=20`, unless they look private
- the parts of an attached OpenAPI document that belong to a published request
- how to authorize, but not with what: "Bearer token", never the token

Never published:

- variable values, except the address from the environment you choose with `--env`
- secrets, tokens, scripts, response history, flows and other environments
- request body values. Samples use made-up ones
- hosts typed into a request's URL that aren't in the chosen environment. The page shows `{{host}}`
- servers, `x-` fields, and unused schemas from the OpenAPI document

A value is treated as private when its name or its shape says so: tokens, IDs, email addresses, internal host names and anything with a web address in it. Known secret values are also removed from descriptions, in case someone pasted one.

This can't recognize everything. A description that says "ask Maria about the outage" is published as written, so read the list the command prints. Use `--dry-run` to see it first.

Saved responses are off by default because they are real data. With `--include-examples`, one per status is published and known secrets are removed, but names and addresses of real people are not.

### Leaving things out

Turn off **Publish in docs** beside the description of a request, folder or collection. In the files it is `"docs": false`. In an OpenAPI document, `"x-internal": true` on an operation or a field does the same.

## Checked requests

```sh
smartreq run ./api -e staging --json report.json
smartreq docs ./api -o site -e production --results report.json
```

Each page then says, for example, "Checked 26 Dec 2026, matches the contract", or that the check failed. The contract part needs an OpenAPI document attached to the collection. Requests that weren't in the report, or changed since, say nothing.

## What changed

`--changes-from` compares with an earlier build and lists what was added, removed or changed. Changes that can break a client are marked. Give it the folder of the earlier build, or the address where it is published:

```sh
smartreq docs ./api -o site -e production --changes-from https://acme.github.io/api/
```

It reads `docs.json` there. Only earlier SmartReq builds are accepted: comparing with a private document would print the names of its private endpoints.

## Try it

With `--try-it`, pages with a known address have a form that sends the request from the reader's browser.

- A key typed there stays in that tab. It isn't stored, and leaving the page forgets it.
- The page's content policy lets the browser call the published address and nothing else.
- The API has to allow calls from the docs' address (CORS). When it doesn't, the page says so and points to the curl sample.

## AI tools

Every page is also written as Markdown (`users/get-user.md`), and `llms.txt` lists them all. `openapi.json` holds the cleaned document when one is attached. With several documents, each is in its collection's folder.

**Draft with AI** beside a description in the app writes a first version from names, URL templates and field types. Values are never sent. You see the difference and decide whether to keep it.

## Good to know

- The same workspace always gives the same files, so a deploy only shows real changes. The only date is the one in the report.
- Rebuilding replaces and removes only files the last build wrote, listed in `.smartreq-docs.json`. A `CNAME` or anything else you add stays.
- Pages read fine without JavaScript. Search, copy buttons and Try it need it.
- No request goes to another server: fonts are included, and pictures from other servers are shown as links. Pictures embedded as `data:` are shown.
- Fonts are IBM Plex under the SIL Open Font License, included in `assets/fonts-license.txt`.

## Publish with GitHub Actions

```yaml
name: API docs
on:
  push:
    branches: [main]
permissions:
  contents: read
  pages: write
  id-token: write
jobs:
  docs:
    runs-on: ubuntu-latest
    environment: github-pages
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: 22 }
      # Keep going when a check fails: the page says which one.
      - run: npx smartreq run ./api -e staging --var apiToken --json report.json || true
        env:
          apiToken: ${{ secrets.STAGING_API_TOKEN }}
      - run: npx smartreq docs ./api -o site -e production --results report.json
      - uses: actions/upload-pages-artifact@v3
        with: { path: site }
      - uses: actions/deploy-pages@v4
```

In the repository's settings, set Pages to deploy from GitHub Actions. Don't upload `report.json`: it holds full responses. After the first deploy, add `--changes-from` with your site's address.
