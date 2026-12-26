# 2. Environment compare and snapshots

Two features on one comparison engine:

- **Compare:** send the same request to two environments and see what differs.
- **Snapshots:** save an approved response and get told when it changes.

## Problem

"It works on staging" is checked by eye. `--baseline` helps in CI, but it has gaps:

- It compares fields and types only. A price going from `100` to `0` passes.
- The baseline is a full report with whole bodies, so it's noisy in Git and can hold customer data.
- It has no way to ignore fields that always change.
- The app has no UI for it.

## Shared engine

`src/engine/compare.ts`, built from `compareShapes` in `cli/src/baseline.ts`:

```ts
interface Change {
  path: string;                       // $.items[2].price
  kind: 'removed' | 'type' | 'added' | 'value';
  before?: unknown; after?: unknown;
}
interface CompareRules {
  mode: 'shape' | 'values';
  ignore: string[];                   // $.meta.requestId, $.items[*].updatedAt
  matchBy?: Record<string, string>;   // { "$.items": "id" } for lists without a fixed order
}
```

In `shape` mode, removed fields and changed types fail, and new fields are notes, the same as `--baseline` today. In `values` mode, changed values fail too.

### Finding noisy fields

Ignore lists are why most people give up on snapshots. **Find changing fields** sends the request twice to the same environment and offers whatever differed as ignore rules. The user confirms them. It's only available for GET and HEAD, because repeating a POST has side effects.

Two samples miss fields that change slowly, such as a daily counter, so any reported change also has an "Ignore this field" action.

## Compare

```sh
smartreq compare ./api "Users" -e staging --with production
smartreq compare ./api -e staging --with production --values --ignore '$.meta.*'
```

- Only GET, HEAD and OPTIONS are sent. There's no override in v1, because sending one write to two environments is rarely intended.
- `--var` applies to both sides. `--with-var` sets a value for the second one only, since the two usually need different keys.
- Each environment's own base URL is replaced with `{{baseUrl}}` in bodies first, so links don't show as changes.
- Response times are shown but never judged. One sample each proves nothing.
- Different IDs across environments are normal, so `shape` is the default.

**App:** "Compare with…" in the response toolbar opens `ResponseDiffModal` with an environment picker and a new Changes view above the text diff. From a folder it opens a table: same, changed, failed on one side.

## Snapshots

### Storage

```
snapshots/<environment>/<request-id>.json
```

Not next to the request. Loading a folder deletes unknown files under `collections/` (see F1), and older app versions would keep doing that. They ignore a top-level `snapshots/` folder.

```json
{
  "request": "get-user",
  "name": "Users / Get user",
  "status": 200,
  "contentType": "application/json",
  "mode": "shape",
  "ignore": ["$.meta.requestId"],
  "shape": { "$.id": "number", "$.email": "string" }
}
```

- Shape is the default because these files get committed. Values are opt-in per request, redacted (F2), and the app shows the exact file before saving.
- Keys are sorted, so a small API change gives a small Git diff.
- Request IDs come from files, so make them filename-safe and add a short hash.
- Values are capped at 256 KB. Larger responses are stored as shape.
- One snapshot per request and environment. Data rows aren't covered in v1; `--baseline` still handles those.

### CLI

```sh
smartreq run ./api -e staging --update-snapshots          # write
smartreq run ./api -e staging --snapshots                 # compare
smartreq run ./api -e staging --snapshots --require-snapshots
```

A request without a snapshot is reported as new and passes. `--require-snapshots` makes it fail. `--snapshots` never writes, so CI can't approve its own changes. `--update-snapshots` skips any request that failed its tests, so a broken response can't become the approved one.

### App

- "Save snapshot" next to "Save example". After that each response shows **Matches snapshot** or **3 changes**.
- The changes view has two actions: **Accept** and **Ignore this field**.
- Snapshots live in IndexedDB and sync to the folder when one is connected.

## Relationship to `--baseline`

Keep it. It also compares pass/fail and timing against a whole run. Its shape comparison moves to the shared engine, and the docs should point new users to snapshots.

## Phases

1. Engine, `smartreq compare`, and Compare in the app.
2. Snapshot files, the CLI flags, and the app's save and accept.
3. Finding noisy fields, and `matchBy`.

## Tests

- Engine: each kind of change, wildcards, reordered lists with and without `matchBy`, empty arrays, `null` against missing, non-JSON bodies.
- Two mock servers with a known difference give exactly that difference.
- POST is never sent by `compare`.
- Snapshots survive folder load and save, and a rename of the request.
- The existing `--baseline` tests pass unchanged.

**Done when:** on the demo workspace, changing one field's type in the mock server fails `--snapshots` with that path named, and an untouched server passes 20 runs in a row.
