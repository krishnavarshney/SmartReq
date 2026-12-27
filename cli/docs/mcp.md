# Connect an AI editor

`smartreq mcp` lets Claude Code, Cursor, VS Code and other MCP clients find, send and test the requests in a workspace. It runs on your computer and talks to the editor over stdin and stdout.

```sh
smartreq mcp ./api -e staging                 # GET, HEAD and OPTIONS only
smartreq mcp ./api "Users" -e staging         # expose one folder
smartreq mcp ./api -e staging --var apiKey    # read a secret from the shell
smartreq mcp ./api -e staging --allow-writes  # adds POST, PUT, PATCH and DELETE
```

The app writes the config for you in **Settings › Agent › Connect to an AI editor**.

## Config

**Claude Code**: `.mcp.json` in your project.

```json
{
  "mcpServers": {
    "smartreq": {
      "command": "npx",
      "args": ["-y", "smartreq", "mcp", "./api", "-e", "staging", "--var", "apiKey"],
      "env": { "apiKey": "${apiKey}" }
    }
  }
}
```

**VS Code**: the same file, with `"type": "stdio"` and `"tools": ["*"]` added to the server. If the server isn't found, turn on the setting `chat.mcp.workspaceRootConfig.enabled`.

**Cursor**: `.cursor/mcp.json`, with `"type": "stdio"`, `"${workspaceFolder}/api"` as the folder and `"${env:apiKey}"` as the value.

Set the secrets where the editor starts, such as your shell profile. A secret that is saved in the workspace's `.secret.json` files doesn't need `--var`. If the editor doesn't fill a value in, the server still starts, uses the saved value if there is one, and tells the assistant what's missing.

## Tools

| Tool | What it does |
| --- | --- |
| `list_requests` | Finds requests and flows by name, URL or folder |
| `describe_request` | Shows the variables a request takes, its body, tests and response fields |
| `send_request` | Sends one request and runs its tests and contract check |
| `run_tests` | Runs a collection or folder and reports what failed |
| `run_flow` | Runs a flow and reports each step |
| `save_request` | Adds a request. Only with `--allow-save` |

## Options

| Option | |
| --- | --- |
| `--allow-writes` | Allow requests that change data |
| `--allow-write <selector>` | Allow them for one request or folder, such as a search that uses POST. Repeatable |
| `--allow-protected` | Also allow them on a protected environment. Needs one of the two above |
| `--allow-save` | Let the assistant add request files |
| `--expose <selector>` | Give a request its own tool with named inputs. Repeatable, up to 20 requests |
| `--rate-limit <n>` | Most requests sent in a minute. The default is 60 |

`--env`, `--var`, `--timeout` and `--no-contract` work as they do in `smartreq run`.

Edits to the workspace are picked up on the next call. Restart the server after changing a request you passed to `--expose`.

## What the assistant can't do

An assistant can be misled by text it reads in an API response, so the server doesn't trust the values it sends.

- **Change data**, unless you allow it. The check uses the method after the pre-request script has run, and counts method override headers.
- **Choose the host.** Variables that decide it can't be set. The finished request is also compared with the one that would be sent without the assistant's values, so a script can't be used to get around this.
- **Set or see credentials.** Secret variables can't be set, and their values are removed from every result.
- **Be redirected to another host.** The redirect is reported and not followed.
- **Break out of a value.** Values are escaped for the path, query, header or JSON they go in, or refused.
- **Send many requests quickly.** Redirects count too.

The same rules apply to every flow step, including values passed between steps.

`save_request` only adds files. It can't change or delete one, add a script, use a new host, or send a host a credential it doesn't already get. With `--allow-write`, it can't add a request that changes data to a folder you allowed.

## What this doesn't cover

- A response can still try to instruct the assistant. Staying read-only limits the damage. Prefer an environment where a wrong call does no harm.
- An assistant that can edit files can edit the workspace, including its URLs and scripts, and the editor config itself. Review those changes like any others.
- Secrets shorter than 6 characters, secrets written inside a script, and tokens the server creates under an ordinary field name are not removed from results.
- When an assistant gives values, the pre-request script runs up to four times: once for the request and the rest to compare. It should not have side effects.
- WebSocket and Server-Sent Events requests can't be sent.
