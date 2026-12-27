# Fuzzing

`smartreq fuzz` sends variations of requests you've already saved: values the API should accept, and values that break one rule each. It reports crashes, responses that don't match the spec, endpoints that work without credentials, and bad input that gets accepted.

```sh
smartreq fuzz ./api "Users" -e local
smartreq fuzz ./api -e local --max-cases 500 --seed 42
smartreq fuzz ./api -e local --include-writes
smartreq fuzz ./api -e local --replay 42:users-create:17
```

It tests how your own API handles odd input. It isn't a security scanner: there are no attack payloads in it, and a clean run says nothing about injection or access control beyond the one check without credentials.

## What it needs

- A saved request that works. It's sent once first. If it doesn't pass, nothing else is sent for it.
- An OpenAPI or Swagger document, attached to the collection in the app or passed with `--contract`. Without one, types are guessed from the saved request and only crashes, dropped connections and timeouts are looked for.

Requests that are saved to fail, such as "returns 404", are skipped.

## What it reports

| Finding | When | Result |
| --- | --- | --- |
| Crashes | any 5xx | fails |
| Breaks the contract | the response doesn't match the spec | fails |
| Works without auth | the spec asks for credentials, and the request gets a 2xx without any | fails |
| Doesn't answer | no answer within the timeout, twice | fails |
| Drops the connection | twice | fails |
| Accepts invalid input | a value that breaks a rule gets a 2xx | warns |
| Rejects valid input | a value the spec allows gets 400 or 422 | warns |
| Undocumented status | a 3xx or 4xx the spec doesn't list | warns |

`--strict` makes "accepts invalid input" and "rejects valid input" fail too.

Cases with the same cause are one finding. When several values were changed at once, saved values are put back one at a time while the problem stays, with up to 20 extra requests per finding.

The exit code is 0 when nothing failed, 1 when something did or a saved request didn't pass, and 2 for wrong arguments.

## What it's allowed to send

- GET, HEAD and OPTIONS only. `--include-writes` adds the rest. **This creates junk data.**
- On a protected environment, nothing without `--allow-protected`, and then only GET, HEAD and OPTIONS. Writes are never fuzzed there, whatever you pass.
- Only to the saved request's own origin. Redirects to another one aren't followed.

These are checked on each request as it's about to be sent, after its pre-request script, and they apply to shrinking and `--replay` too.

## Repeating a run

The seed is printed on every run. The same seed, workspace and spec give the same cases, whatever `--concurrency` is. The responses can still differ, because the server's data changes.

`--replay <id>` sends one case again. The id is enough to find the request, so leave out the selector, and keep `-e` and `--var` as they were. An id such as `42:users-create:17.1.3` means only the first and third change of case 17. Replaying a request that changes data also needs `--include-writes`.

## Options

| Option | |
| --- | --- |
| `--max-cases <n>` | Cases per request. Default 100 |
| `--seed <n>` | Default: random |
| `--include-writes` | Also POST, PUT, PATCH and DELETE |
| `--allow-protected` | Allow reads on a protected environment |
| `--strict` | Fail on the two input warnings |
| `--replay <id>` | Send one case again |
| `--contract <spec>` | Use this document first |
| `-c, --concurrency <n>` | Requests at once. Default 4 |
| `--delay <ms>`, `--timeout <ms>` | Pause after each request, and how long to wait for an answer |
| `--json <file>`, `--junit <file>` | Reports, with secrets removed unless you pass `--no-redact` |

## Limits

- **Signed requests.** Values go in after the pre-request script has run, so they can never be read as `{{variables}}`. If the script mentions `body`, it's run again on the changed body, so a body signature is right. A script that signs the URL or its parameters signs the saved ones, and those cases get 401 or 403. The report says when that happens.
- **Bodies.** Only JSON bodies are changed. Forms, GraphQL and files are sent as saved or skipped.
- **Path IDs** keep their saved value in valid cases, because a made-up ID only gets a 404.
- **Credentials.** If the spec asks for them but it isn't clear which header carries them, the check without credentials is left out and the report says so.
- **Rules that can't be checked**, such as `not`, `if` or a very complex `pattern`, aren't guessed at. Neither are limits too big to send. The report lists what wasn't tried.
- **If the saved request breaks its own spec**, broken and allowed input can't be told apart, so only crashes, timeouts and bad responses are reported.

## In the app

Open a request's menu and choose **Fuzz…**. The rules above are the same. "Open in a tab" puts the exact request in a new tab, and "Save as test" adds it to a "Fuzz findings" folder next to the original, with a test that passes once the bug is fixed.

A browser hides the status of a response that has no CORS headers, and many servers leave them off their 500s. Those are listed as "blocked or failed", not as crashes, and redirects can't be followed at all. Run `smartreq agent` and turn it on in Settings to see the real answers.
