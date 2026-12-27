# Compare environments and check snapshots

Two ways to see what changed in an API:

- `smartreq compare` sends the same requests to two environments and shows what differs.
- `smartreq run --snapshots` checks each response against one you approved earlier.

Both are in the app too, in the toolbar above a response. Comparing a whole folder is in the folder's menu.

## Compare two environments

```sh
smartreq compare ./api-tests -e staging --with production
smartreq compare ./api-tests "Users" -e staging --with production --values --ignore '$.meta.*'
```

- Only GET, HEAD and OPTIONS requests are sent. The method is checked again after the pre-request script, so a script can't turn one into a POST. Other requests are listed as skipped.
- Removed fields, changed types and a different status or content type fail. New fields are only mentioned.
- `--values` compares values too. IDs and dates usually differ between environments, so it's off by default.
- Each environment's own address is ignored, so links to itself don't show up as changes.
- Both response times are shown but never judged.
- An empty list or a null on one side has nothing inside to compare. It's mentioned and doesn't fail.

| Option | What it does |
| --- | --- |
| `-e <name>`, `--with <name>` | The two environments. Both are required |
| `--var NAME=value` | Set a variable for both |
| `--with-var NAME=value` | Set a variable for the second one only, such as its own API key. `--with-var NAME` reads `$NAME` from the shell |
| `--values` | Compare values, not only fields and types |
| `--ignore <path>` | Leave a field out. Repeatable |
| `--match-by <list=field>` | With `--values`, pair list items by a field, such as `'$.items=id'`, for lists without a fixed order |
| `--junit`, `--json`, `--bail`, `--timeout`, `--delay`, `-q` | The same as for `smartreq run` |

It exits with 1 when something differs or a side doesn't answer.

### Paths

`$.meta.requestId` is one field. `[*]` is any list item and `.*` is any field: `$.items[*].updatedAt`, `$.meta.*`. Everything inside an ignored field is ignored too. Quote paths so the shell leaves `$` and `*` alone.

## Snapshots

```sh
smartreq run ./api-tests -e staging --update-snapshots                 # save the approved responses
smartreq run ./api-tests -e staging --snapshots                        # check against them
smartreq run ./api-tests -e staging --snapshots --require-snapshots    # also fail requests without one
```

Commit the `snapshots/` folder. In CI, use `--snapshots`: it never writes, so a build can't approve its own changes.

- The check is a test called `Matches the snapshot`, so it's in JUnit and JSON reports and decides the exit code like any other test.
- A request without a snapshot is mentioned and passes, unless you add `--require-snapshots`.
- `--update-snapshots` only saves responses that passed. A failing request leaves its snapshot as it was.
- A request has one snapshot per environment. Snapshots can't be used with `--data`. Use `--baseline` for data rows.

### The files

`snapshots/<environment>/<request-id>.json`, with a short code added to the request's id. Requests run without an environment use `snapshots/_no-environment/`, in the app and here.

```json
{
  "request": "get-user",
  "name": "Users / Get user",
  "status": 200,
  "contentType": "application/json",
  "mode": "shape",
  "ignore": ["$.meta.requestId"],
  "shape": { "$": "object", "$.email": "string", "$.id": "number" }
}
```

By default a snapshot holds fields and types, not values. To check values for a request, choose **Values too** in the app, or set `"mode": "values"` in its file and run `--update-snapshots`. Add paths to `ignore` for fields that always change. In the app, **Find changing fields** sends a GET or HEAD request twice and ignores whatever differed.

Values of secrets are saved as `[redacted]`, even with `--no-redact`. Values over 256 KB are saved as fields and types only. Still look at a values snapshot before you commit it, since it can hold personal data your API returns.

If a snapshot file can't be read, for example after a merge conflict, the check fails and the file is left alone. Fix or delete it, then run again.

### Limits

- A change inside a redacted value isn't reported, because the value isn't kept.
- WebSocket and Server-Sent Events requests aren't compared.

## Snapshots or `--baseline`

Use snapshots to notice a changed response. They're small, can be committed, and can ignore fields. `--baseline` compares a whole run with an earlier report, including which tests passed and how long requests took, and it handles data rows.
