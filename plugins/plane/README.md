# Plane (CE) plugin for NeKode

Bundled NeKode plugin for **Plane Community Edition**. It is a Kanban source:
NeKode reads and changes work items of a Plane CE project through the
project board, the review, Start, Resume and New task.

- Language/runtime: **Python 3.11+**, standard library only (`urllib`, `json`,
  `html`, `re`, `threading`). No third-party packages.
- Process model: one long-lived process per running plugin, speaking JSON-RPC
  2.0 over stdin and stdout, one UTF-8 message per line (plugin host API 3).
  Each `kanban/<action>` request runs on its own thread, so concurrent
  requests are answered by id. Diagnostics go to stderr, which NeKode shows as
  plugin output and never parses.
- Behavior contract: [Kanban adapters as plugins](../../docs/features/kanban-adapter-interface/spec.md#kanban-adapters-as-plugins-nekode-210)
  and the [plugin system](../../docs/features/plugin-system/spec.md).

The files in this directory:

| File | Purpose |
| --- | --- |
| `plugin.json` | Plugin manifest: id `plane`, name `Plane (CE)`, `apiVersion` 3, capability `kanban`, invocation `python plane_adapter.py`, and the per-project fields below in its `kanban.configSchema`. It declares `kanban.subtasks: true` (parent and child work items). |
| `plane_adapter.py` | The plugin process. |
| `test_*.py` | Python unit tests, run by `pnpm run test:adapters`. |

## Prerequisite

A `python` executable (Python 3.11 or newer) must be on `PATH`. It is needed
only while the plugin is enabled. If NeKode cannot start it, App settings >
`Plugins` shows the plugin as failed with the start error, and Kanban requests
fail with the "not running" error.

## Enabling the plugin

NeKode ships this plugin; there is nothing to copy. Like every domain plugin it
is disabled by default:

1. Open **App settings > Plugins**.
2. Enable **Plane (CE)**. NeKode starts `python plane_adapter.py` with this
   directory as the working directory.

While the plugin is disabled, Project Settings > Tasks lists it as
`Plane (CE) · plane (disabled)` with the hint `Enable it in Settings > Plugins.`, and
the board and Test connection show
`Kanban plugin "Plane (CE)" is disabled. Enable it in Settings > Plugins.`
Projects bound to `plane` before NeKode ran Kanban sources as plugins keep
their binding and settings; they need only this enable step.

A user plugin with id `plane` in `<userData>/plugins` overrides the bundled
one. The old one-shot adapter in `<userData>/kanban-adapters/plane` no longer
runs and can be deleted.

## Configuration fields

The `kanban.configSchema` section declares four per-project fields. NeKode
renders them in Project Settings > Tasks and sends their values in the
`config` object of every `kanban/<action>` request.

| Key | Type | Required | Meaning |
| --- | --- | --- | --- |
| `PLANE_API_KEY` | secret | yes | Plane Personal Access Token used as the `X-API-Key` header. Masked in the UI; never shown again after saving. |
| `PLANE_WORKSPACE_SLUG` | string | yes | Workspace slug of the Plane workspace that owns the project. |
| `PLANE_BASE_URL` | string | no | Base URL of the Plane instance (scheme, host and optional port, for example `https://plane.example.com`), with no `/api/v1` suffix; the plugin appends `/api/v1`. Defaults to `http://localhost` when left empty. |
| `PLANE_PROJECT_ID` | string | yes | Plane project UUID, **or** a full Plane project web URL from which the plugin extracts the project id. Pasting a full project URL also supplies the base URL (and the workspace slug if `PLANE_WORKSPACE_SLUG` is still empty). The plugin does **not** resolve a project *identifier* (for example `NEKODE`); use the UUID or a project URL. |

### Secret handling

All field values, including `PLANE_API_KEY`, reach the plugin **only inside
the `config` object of a JSON-RPC request on stdin**. They are never placed on
the command line, in environment variables, or in the manifest. The plugin
reads no configuration from argv or the environment.

## Binding a project to Plane

1. Enable the plugin (see above).
2. Open **Project Settings > Tasks**.
3. In the source selector, choose **`Plane (CE)`**.
4. Fill in the four fields. For a self-hosted instance set `PLANE_BASE_URL`
   and `PLANE_WORKSPACE_SLUG`; for a project, paste its UUID (or a full Plane
   project URL) into `PLANE_PROJECT_ID`.
5. Click **Save**. NeKode stores the source id and the field values for the
   project. Re-saving without re-typing a stored secret keeps the old value.
6. Click **Test connection**. This sends `kanban/test` with the values in the
   form; success and failure are shown inline.
7. Open the project's **Kanban** tile or its top **Kanban** tab. See the
   [application contract](../../docs/features/kanban-adapter-interface/spec.md)
   for loading, refresh, and error behavior.

## Descriptions

The plugin converts Plane's `description_html` into readable text before
returning a work item to NeKode. Paragraphs, line breaks, list markers, and link
destinations are preserved; HTML entities are decoded. The Kanban review and
agent prompts receive this text. If HTML is absent, the plugin uses
`description_stripped`, then `description`, without changing plain text.
An empty description returns `null`.

On create and update, plain text is still converted to HTML for Plane storage.
The harness CLI's `get` command performs the same read conversion; `get --json`
returns the original API response.

The converter is mirrored in the independently distributed harness CLI.
Run their shared regression tests from the repository root with
`python -m unittest discover -s plugins/plane -p test_description_text.py`.

## State groups and aliases

NeKode's normalized state group enum is
`backlog | unstarted | started | completed | cancelled`. The plugin maps Plane's
`group` values to that enum:

- Plane groups are passed through when they already match the enum:
  `backlog`, `unstarted`, `started`, `completed`, `cancelled`.
- Plane's extra **`triage`** group is **folded into `backlog`**.
- Any other unrecognized group is also folded into `backlog`, and a warning is
  written to stderr. A response never carries a group outside the enum.

Where a state is referred to by name (for example when creating or updating an
item via `stateRef`), the plugin accepts the state id, the concrete state
name (case-insensitive) or one of these group aliases:

| Alias | Group |
| --- | --- |
| `backlog` | `backlog` |
| `todo`, `unstarted` | `unstarted` |
| `in progress`, `in_progress`, `started` | `started` |
| `done`, `complete`, `completed` | `completed` |
| `cancelled`, `canceled` | `cancelled` |

## Protocol

NeKode starts the process and sends `initialize` with `apiVersion: 3`; the
plugin answers `{ "apiVersion": 3 }`. The notifications `initialized`,
`config/changed` and `visibility/changed` need no action. A
`$/cancelRequest` notification removes the action's queued Plane requests
and prevents it from sending further requests. A Plane request already in
flight may finish. The plugin answers `shutdown` with `{}` and exits on
`exit` or the end of stdin.

Each Kanban request has the method `kanban/<action>` and the params
`{ "config": {...}, "project": { "root": "..." }, "params": {...} }`. The
result is the action's data:

- `kanban/test`: connection and credentials check; returns the connected user,
  workspace, project id and state count.
- `kanban/listStates`: the project's concrete states, normalized to
  `{ id, name, group, order }` and ordered by Plane `sequence`.
- `kanban/listItems`: work items, normalized to the `WorkItem` shape (Plane
  `parent` becomes `parentId`, absent without a parent), optionally
  filtered by `stateId` or `stateGroup`.
- `kanban/getItem`: one work item by reference (a `PREFIX-<n>` ref or a UUID).
- `kanban/getLaunchItem`: current task identity, title, description and URL in
  one Plane request. The manifest declares `kanban.launchItem: true`.
- `kanban/createItem`: create a work item. A `parentId` param is sent as the
  Plane `parent`.
- `kanban/updateItem`: patch an existing work item; only provided fields change.
  A present JSON `null` for `priority` clears it to Plane `none`. An omitted
  `priority` stays unchanged. A string `parentId` sets the Plane `parent`, a
  present `null` clears it, and an omitted one leaves it unchanged. Plugin extension: `"dryRun": true` in `params`
  returns the computed `{ "dryRun": true, "method": "PATCH", "path": ..., "payload": ... }`
  without calling Plane.
- `kanban/listComments`: the work item's comments as plain text.

Plane data fetched during one request (states, project identifier, members) is
cached for that request only.

## Error codes

A failed action is a JSON-RPC error with code `-32000`, the message, and
`data.code`, one of:

| Code | Meaning |
| --- | --- |
| `auth` | Plane rejected the API key (HTTP 401) or denied access (HTTP 403). Check `PLANE_API_KEY` and workspace/project membership. |
| `network` | The Plane instance could not be reached: connection refused, DNS failure, or a request timeout. Check `PLANE_BASE_URL` and that the server is running. |
| `notFound` | Plane returned 404, or the named work item or state does not exist (including a malformed reference). Check `PLANE_WORKSPACE_SLUG`, `PLANE_PROJECT_ID`, and the reference. |
| `config` | A required config field is missing, or an argument is invalid (for example an unknown priority or state group, or a missing title or ref). |
| `rate_limited` | Plane returned HTTP 429 or the credential has an active cooldown. `data.retryAt` is the reset time in Unix seconds when known. |
| `internal` | Unexpected plugin error, an unreadable or JSON-invalid Plane response, or an unmapped Plane API status. |

An unknown method gets `-32601`, which NeKode reports as a `protocol` error.

See the [launch and rate-limit contract](../../docs/features/kanban-adapter-interface/spec.md#plane-rate-limits-during-task-launch) for request priority and retry behavior.

## Smoke check

Run this from the repository root. It sends JSON-RPC lines to the plugin as
NeKode does and prints the raw responses. The pause before `shutdown` lets the
request threads answer.

```bash
cd plugins/plane
{
  printf '%s\n' \
    '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"apiVersion":3}}' \
    '{"jsonrpc":"2.0","id":2,"method":"kanban/test","params":{"config":{},"project":{"root":"."},"params":{}}}' \
    '{"jsonrpc":"2.0","id":3,"method":"kanban/test","params":{"config":{"PLANE_API_KEY":"dummy","PLANE_WORKSPACE_SLUG":"dummy","PLANE_BASE_URL":"http://127.0.0.1:9/","PLANE_PROJECT_ID":"00000000-0000-0000-0000-000000000000"},"project":{"root":"."},"params":{}}}'
  sleep 2
  printf '%s\n' '{"jsonrpc":"2.0","id":4,"method":"shutdown"}' '{"jsonrpc":"2.0","method":"exit"}'
} | python plane_adapter.py
echo "exit: $?"
cd ../..
```

Expected stdout (stderr lines omitted, ids 2 and 3 may swap):

```json
{"jsonrpc": "2.0", "id": 1, "result": {"apiVersion": 3}}
{"jsonrpc": "2.0", "id": 2, "error": {"code": -32000, "message": "missing required config: PLANE_API_KEY, PLANE_WORKSPACE_SLUG, PLANE_PROJECT_ID", "data": {"code": "config"}}}
{"jsonrpc": "2.0", "id": 3, "error": {"code": -32000, "message": "cannot reach Plane at http://127.0.0.1:9: ...", "data": {"code": "network"}}}
{"jsonrpc": "2.0", "id": 4, "result": {}}
```

The process exits `0`.
