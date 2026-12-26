# 0. Foundations

Six pieces of shared work. F1 and F2 are bugs today and should ship on their own, before any feature.

## F1. Loading a folder deletes request files it can't parse

**Bug.** `loadFolder` (`src/context/FolderSyncContext.tsx:99`) parses the folder, serializes the result, then deletes every file that isn't in the serialized set. A request file with Git conflict markers fails to parse, so it isn't in that set.

Checked against the demo workspace by adding `<<<<<<< HEAD` to `get-user.request.json`: the parser warned, and the file appeared in the `remove` list that goes to `applyToFolder`. Any unknown `.json` under `collections/`, `environments/` or `flows/` gets the same treatment.

**Fix.** `filesToWorkspace` returns the paths it couldn't read or didn't recognise. `loadFolder` and `writeLocal` never write or delete those paths. The sync status shows "1 file couldn't be read" with its name until it's fixed.

**Done when:** a conflicted file and an unknown file both survive a load, an edit and a save, and a request deleted in the app is still deleted from the folder.

## F2. JSON reports contain secrets

**Bug.** `--json` writes the request as sent. Running the demo with `--var apiKey=SENTINEL-SECRET-123` put that value in the report under `request.headers`. The CLI README tells people to commit that file as a baseline, and the example workflow uploads it as an artifact.

**Fix.** Add `src/utils/redact.ts`:

- `collectSecrets(variables, auth)` returns the resolved values of secret-named variables and auth credentials.
- `redact(value, secrets)` replaces those values anywhere in a URL, header, body or message, including their URL-encoded and Base64 forms, and blanks fields with secret names.
- Values shorter than 6 characters are only matched by field name. Otherwise a secret of `1` would blank half the report.

Redaction is on by default for JSON, JUnit and notifications. `--no-redact` turns it off.

**Limit to document:** a token the server creates during the run is only caught if its field has a secret-looking name.

**Existing baselines:** `caseKey` and shape comparison don't use the redacted values, except data rows with secret-named columns. Redact both sides before matching those. The changelog should tell users to rotate any key they've committed in a baseline.

## F3. One definition of "secret"

There are two `isSecretName` functions, and they disagree:

| Name | Share links (`shareLink.ts`) | Workspace files (`fileFormat.ts`) |
| --- | --- | --- |
| `cookie`, `sessionId`, `pwd` | secret | **not secret, so written to Git** |
| `privateKey` | **not secret, so left in links** | secret |
| `authorId` | not secret | secret (false alarm) |

Merge them into `src/utils/secrets.ts`, matching on word parts so `authorId` stops matching. Add an optional `secret?: boolean` to variables so users can override the guess.

When a value moves from the public file to `*.secret.json`, tell the user it's still in Git history.

## F4. Descriptions

Requests, folders and collections have no `description`, and the OpenAPI importer drops the ones it reads. MCP tools and docs both need them.

- Add `description?: string` (Markdown) to `RequestItem`, `Folder` and `Collection` in `src/types.ts`.
- Write it in `requestOut` and `nodeMetaOut`, and read it back.
- Import it from OpenAPI and Postman.
- UI: a Description field in collection and folder settings, and a Docs tab on the request.

**Risk:** the reader drops unknown keys, so an app tab still running the old version will remove descriptions when it saves to the folder. Have the reader keep unknown keys from this release onward so it can't happen with the next field.

## F5. Treat outside values as untrusted

`interpolateString` inserts values as they are. That's right for values the user typed, and wrong for values from a model or a fuzzer:

- URL `/users/{{id}}` with `../admin?x=1` becomes `/users/../admin?x=1`
- JSON body `{"n":"{{n}}"}` with `a","role":"admin` becomes `{"n":"a","role":"admin"}`

Add an `untrusted` set of variable names to `BuildOptions` in `src/api/index.ts`. Those values are percent-encoded in the path, JSON-escaped inside a JSON string, and rejected in a header if they contain a line break. A path value of `.` or `..` is refused, because URL parsing normalises it even when it's encoded. In an unquoted JSON position the value must parse as a number, boolean, null, object or array.

Default behaviour doesn't change.

## F6. Move the runner out of the CLI

`sendOne`, `judge` and `compareShapes` are in `cli/src/` but the app needs them. Move the pure parts to `src/engine/` and leave thin wrappers behind. The existing CLI tests should pass with only their import paths changed.

## Order

F1 and F2 as separate patch releases, then F3 with F4, then F5 and F6.
