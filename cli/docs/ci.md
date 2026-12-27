# Run a workspace in CI

`smartreq ci` writes a GitHub Actions or GitLab CI file for your workspace and lists the secrets it needs.

```sh
smartreq ci ./api -e staging                       # every collection, on every push
smartreq ci ./api -e staging Users "Orders/Admin"  # only these
smartreq ci ./api -e staging --flow Checkout       # a flow
smartreq ci ./api -e production --monitor --every 30m
smartreq ci ./api -e staging --print               # print it, write nothing
```

In the app, use **Add to CI** at the top of Collections. It shows the same file to copy or download.

## What you get

| | GitHub Actions | GitLab CI |
| --- | --- | --- |
| Tests | `.github/workflows/api-tests.yml` | `.gitlab-ci.yml` |
| Monitor | `.github/workflows/api-monitor.yml` | `.gitlab-ci.yml` |

- The CLI version is pinned, so a new release can't break your pipeline.
- Reports are uploaded as JUnit XML. GitHub also gets a summary on the run's page.
- `--snapshots` is added if the workspace folder has saved snapshots, and `--baseline` if it has a `baseline.json`.
- An existing file is never replaced without `--force`. You see the difference instead, and the exit code is `2`.
- If you already have a `.gitlab-ci.yml`, SmartReq writes `.gitlab/smartreq-tests.yml` (or `smartreq-monitor.yml`) and prints the `include` lines to add. The job uses the `test` stage. If your pipeline defines its own stages without one, add it.

## Secrets

Values of variables with names like `apiKey` or `sessionToken` aren't committed, so CI needs its own copy. The command lists each one the selected requests use, and where:

```
Add these repository secrets before the first run:
  API_KEY         used by {{apiKey}} in Users / Get user
  WEBHOOK_SECRET  used by {{webhookSecret}} in Webhooks / Send test event
```

- `--secret-prefix STAGING` turns `API_KEY` into `STAGING_API_KEY`. Use it when two environments need different values.
- `{{vault.name}}` works, but CI can't open the vault on your computer. Copy the value into the CI secret yourself.
- A credential typed straight into a collection's auth settings isn't committed and can't be passed in. Put it in a variable.
- A variable name that isn't valid in a shell, such as `api-key`, is passed as an argument. Other processes on the same runner can see it while the command runs.

### Pull requests from forks

GitHub and GitLab don't give your secrets to pull requests from forks. When the pipeline needs secrets, the job is skipped for them, and for Dependabot. A skipped job counts as passed in GitHub's required checks.

## Protected environments

Requests that can change data are left out when the environment is protected, and the command says which. To run them, add them and `--allow-protected` to the file yourself.

## Monitors

`--monitor` runs on a schedule and sends failures to a chat webhook, stored in the `ALERT_WEBHOOK_URL` secret. `--every` accepts intervals that divide an hour or a day evenly, from `5m` to `1d`. The start minute depends on the workspace, so not every monitor runs at the top of the hour.

GitLab keeps schedules in its settings. The command prints the cron line to add under **Build > Pipeline schedules**.

## Summary and pull request comment

These work with `run`, `bulk` and `flow`:

- `--summary <file>` writes a Markdown summary: totals, failures and changed responses. It stays under GitHub's 1 MiB limit.
- `--comment` keeps one comment on the pull request up to date. It only works in GitHub Actions, and needs `pull-requests: write` and `GITHUB_TOKEN: ${{ github.token }}`. `smartreq ci --comment` adds both. If the comment can't be posted, the run's result doesn't change.

Secrets are redacted in both.

## All options

| Option | |
| --- | --- |
| `--provider <github\|gitlab>` | Default: worked out from the repository |
| `--monitor` | Run on a schedule and send alerts |
| `--every <time>` | How often a monitor runs (default `30m`) |
| `--flow <name>` | Run this flow; repeatable. Without a selector, only flows run |
| `--comment` | Keep a pull request comment up to date (GitHub) |
| `--secret-prefix <x>` | Start every secret name with this |
| `--output <file>` | Write somewhere else in the repository |
| `--print` | Print the file and write nothing |
| `--force` | Replace an existing file |
