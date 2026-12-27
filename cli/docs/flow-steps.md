# Flow steps: inputs, checks and cleanup

A flow is a `*.flow.json` file that runs saved requests in order. This page covers the optional fields of a step. They work the same in the app and in `smartreq run <folder> --flow <name>`.

```json
{
  "id": "order",
  "name": "Order a product",
  "nodes": [
    {
      "id": "s1",
      "requestId": "register-user",
      "name": "Register user",
      "extractions": [{ "id": "e1", "name": "newUser", "source": "BODY_JSON", "path": "id" }],
      "checks": [{ "type": "status", "equals": 201 }]
    },
    {
      "id": "s2",
      "requestId": "delete-user",
      "name": "Delete user",
      "extractions": [],
      "inputs": { "userId": "{{newUser}}" },
      "cleanup": true
    }
  ]
}
```

## Inputs

`inputs` gives a variable of the request a value for this step only. Above, the saved request uses `{{userId}}`, and the step fills it with the id that step 1 saved as `newUser`. The saved request isn't changed.

The value can be a fixed text, a variable such as `{{newUser}}`, or a field of an earlier response such as `{{steps.1.body.id}}`. Step numbers count every step, including skipped ones.

## Checks

A check looks at the response. If one fails, the step fails. Checks are data, not scripts, so nothing in them is run as code.

| Check | Example |
| --- | --- |
| The status is a number | `{ "type": "status", "equals": 201 }` |
| A field is there | `{ "type": "exists", "path": "data.id" }` |
| A field has a type | `{ "type": "type", "path": "total", "is": "number" }` |
| A field has a value | `{ "type": "equals", "path": "status", "value": "paid" }` |

`is` can be `string`, `number`, `integer`, `boolean`, `object`, `array` or `null`. `value` can be a text, a number, `true`, `false` or `null`. It's compared by type too, so `1` isn't `"1"`.

A step with a status check can expect an error: `{ "type": "status", "equals": 404 }` passes on a 404. Without one, any status of 400 or more fails the step.

Tests written in the request's own script still run as well.

## Cleanup

Steps with `"cleanup": true` also run after an earlier step failed, including with `--bail`. Use them to delete what the flow created, and put them last.

A cleanup step is skipped, with the reason, when a value it needs was never saved. It's never sent with an empty id or a literal `{{userId}}` in it. In the app, cleanup doesn't run after you press Stop.

## Describe a flow in the app

**Describe a flow** turns a sentence into a draft made of your saved requests. It uses the provider and key from Settings › AI.

- The model gets your description and the names, methods, URL paths, variable names and response field names of up to 60 requests. It doesn't get variable values, hosts, headers, credentials, scripts or response contents. The dialog shows everything that is sent.
- The answer can only pick saved requests, save fields and use the four checks above. SmartReq checks it, connects the steps where it can, and marks what it couldn't confirm.
- Nothing is sent to your API until you press Run. The draft marks each step that changes data, and isn't saved until you press **Save flow**.

After a failed run, **Suggest a fix** shows what would be sent, with known secrets replaced, and lets you leave the response body out. You see each change before you apply it, and the flow doesn't run again by itself.

Read the response body before you send it. Secrets are found by their names and known values, and personal data isn't recognized.
