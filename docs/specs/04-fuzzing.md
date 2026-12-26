# 4. Fuzzing

`smartreq fuzz ./api "Users" -e local` sends valid and deliberately invalid variations of saved requests and reports where the API crashes, breaks its contract or accepts bad input.

## Problem

SmartReq checks the inputs you thought of. Bulk runs and the body builder combine values you typed. Nothing tries the empty string, the negative page number or the missing required field, and those are where the 500s are.

[Schemathesis](https://schemathesis.readthedocs.io/) already does schema-based fuzzing well. If you have a Python toolchain and a clean spec, it goes deeper than this will. Our reason to exist is that a saved request already has working auth, scripts, variables and real IDs, which are the painful parts to set up in a separate tool.

## Scope

**In:** JSON bodies, query, path and header parameters, from an attached OpenAPI document or inferred from the saved request.
**Out:** security scanning. No SQL injection or XSS payload lists. We'd find the shallow cases and people would believe they were covered. Also out for v1: multi-step sequences, GraphQL, form data.

## How it works

### 1. Start from a request that works

Send the saved request once. If it fails, stop and say so. Fuzzing a request with expired auth gives 200 useless 401s.

### 2. Generate cases

- **Valid:** boundary values the schema allows. Minimum and maximum, shortest and longest string, each enum value, optional fields left out, Unicode, empty arrays.
- **Invalid:** exactly one broken rule per case. Missing required field, wrong type, just out of range, too long, not in the enum, `null` where it isn't allowed.

One broken rule per case means each finding says which rule the server missed.

Every case is checked with `validateSchema` (`src/utils/contract.ts`) before it's used. That validator is lenient on purpose: it ignores unknown formats and passes `oneOf` if any branch matches. So a case only counts as invalid if the validator reports an error, and is dropped otherwise.

Query and path values are always text, so "number instead of string" isn't a real violation there and isn't generated. Path IDs keep their saved value in valid cases, because a random ID just gives a 404.

Without a spec, types are inferred from the saved body and only the crash, timeout and auth checks run.

### 3. Judge the response

| Finding | When | Default |
| --- | --- | --- |
| Server error | any 5xx | fail |
| Contract broken | response doesn't match the spec | fail |
| Works without auth | credentials removed, still 2xx, and the spec requires auth | fail |
| Timeout | no answer within the limit, twice | fail |
| Accepts invalid input | invalid case gets 2xx | warn |
| Rejects valid input | valid case gets 400 or 422 | warn |

The last two are warnings because specs are often looser or stricter than the business rules. `--strict` makes them fail.

The auth check needs the spec's `security` section, which nothing in `src/utils` reads today.

### 4. Reduce the noise

- **Group** by operation, finding type and broken rule. 40 crashes from one missing null check should read as one finding with 40 cases.
- **Shrink** by putting original values back one at a time while the failure still happens, up to 20 extra requests per finding.

## CLI

```sh
smartreq fuzz ./api "Users" -e local
smartreq fuzz ./api -e local --max-cases 500 --seed 42
smartreq fuzz ./api -e local --include-writes
smartreq fuzz ./api -e local --replay 42:users-create:17
```

```
✗ POST /users crashes when "age" is null                500, 12 cases
    replay: --replay 42:users-create:17
! GET /users accepts limit=-1                           200, 3 cases
```

The seed is printed on every run, and the same seed and workspace give the same cases. It can't promise the same responses, since the server's data may have changed.

Defaults: 100 cases per request, 5 at once. On a 429 it slows down, and it stops after ten in a row.

## Safety

This sends junk to a server on purpose, so the defaults are strict.

- GET, HEAD and OPTIONS only. Writes need `--include-writes`.
- **Writes are never fuzzed on a protected environment**, even with `--allow-protected`. Reads there need `--allow-protected`.
- Only the saved request's own origin is contacted. Cross-origin redirects aren't followed.
- The app shows the host, the number of requests and "This will create junk data" before a run with writes.
- Reports are redacted (F2).

## App

**Fuzz** in the request's menu opens a setup sheet, then a grouped list of findings. Each one opens the exact request in a tab. "Save as test" stores it in a "Fuzz findings" folder with a test, so a fixed bug stays fixed.

**Browser limit:** a 500 without CORS headers looks like a network failure, because the browser hides the status. In the browser, report those as "blocked or failed", not as a server crash, and suggest the local agent, which sees the real status.

## Implementation

- `src/engine/fuzz/`: `random.ts` (seeded), `generate.ts`, `judge.ts`, `shrink.ts`, `run.ts`.
- `exampleFromSchema` is a starting point for valid values, but it makes one example and has no notion of boundaries.
- The bulk runner can't be reused as is. Its rows are `Record<string, string>`, and fuzzing needs typed values and missing keys. Cases are whole request bodies, inserted as JSON and never through `{{variable}}` text.

## Phases

1. CLI, GET parameters, 5xx, contract and timeout findings, seed and replay.
2. JSON bodies, `--include-writes`, auth check, shrinking.
3. App UI and "Save as test".

## Tests

- Add a deliberately buggy set of routes to `e2e/mock-server.mjs`: one crash on null, one missing range check, one unprotected route, one contract break. All are found, and the clean routes give zero failures.
- Same seed gives byte-identical cases.
- Every invalid case breaks exactly one rule, checked across several real-world specs.
- Recursive schemas and huge `maxLength` values don't hang or run out of memory.
- No write is sent without the flag, and never to a protected environment.

**Done when:** all planted bugs are found within 100 cases per request, with no false failures on the clean routes over 20 different seeds.
