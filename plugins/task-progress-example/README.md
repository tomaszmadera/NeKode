# Task progress example plugin

Example task-progress plugin for NeKode (plugin host API 3). It reads one JSON
file in the snapshot format from the project and returns it to NeKode. Use it
to try the `Step progress` tab and as a starting point for your own adapter.

A task progress adapter is a [NeKode plugin](../../docs/features/plugin-system/authoring.md)
with the `task-progress` capability. This folder is not shipped with NeKode.
NeKode ships two task-progress plugins, `NeKode work record` and
`Agent Harness`; like every plugin they stay disabled until you enable them.
The behavior contract is
[task-progress-adapters](../../docs/features/task-progress-adapters/spec.md).

| File | Purpose |
| --- | --- |
| `plugin.json` | Manifest: id `task-progress-example`, invocation `node index.cjs`. |
| `index.cjs` | The plugin (Node.js, standard library only, no build step). |
| `example-snapshot.json` | A snapshot file with one task, to copy into a project. |

## Requirements

A `node` executable (Node.js 20 or newer) on `PATH`. NeKode starts
`node index.cjs` with the working directory set to the plugin folder and keeps
the process running while the plugin is enabled.

## Install and enable

1. Open App settings > `Plugins` and choose `Install plugin…`.
2. Choose this folder (`plugins/task-progress-example`) and confirm that you
   trust the plugin. NeKode copies it to `<userData>/plugins/task-progress-example`.
3. Enable `Example: JSON snapshot file` in App settings > `Plugins`. NeKode never
   starts a task-progress plugin on demand: a project bound to a disabled
   plugin shows `plugin_disabled` with `Enable "<name>" in Settings > Plugins.`
   Enabling the plugin reads the bound, visible projects again without `Test`.

`Reload plugins` in App settings > `Plugins` picks up changes to an installed
plugin folder.

## Try it

1. Install and enable the plugin as above.
2. In a project, create `.nekode/task-progress.json` with the content of
   `example-snapshot.json`.
3. Open Project Settings > `Step progress`, choose `Example: JSON snapshot file`,
   keep the default path, and press `Test`. The tab shows
   `Found 1 task in .nekode/task-progress.json.`
4. Press `Save` to bind the adapter to the project.

You can also run the plugin by hand: `node index.cjs`, then type one JSON-RPC
message per line, starting with `initialize`.

## Manifest

```json
{
  "id": "task-progress-example",
  "name": "Example: JSON snapshot file",
  "version": "1.0.0",
  "apiVersion": 3,
  "invocation": { "command": "node", "args": ["index.cjs"] },
  "capabilities": ["task-progress"],
  "slots": [],
  "configSchema": [],
  "taskProgress": {
    "environments": ["local", "wsl"],
    "configSchema": [
      { "key": "path", "label": "Snapshot file (relative to the project root)", "type": "string", "required": true, "default": ".nekode/task-progress.json" }
    ]
  }
}
```

- `apiVersion` must be `3` and `capabilities` must contain `task-progress`.
  The common fields (`id`, `name`, `version`, `invocation`, `slots`,
  `configSchema`) follow the [plugin manifest rules](../../docs/features/plugin-system/authoring.md).
  A headless task-progress plugin has `slots: []`.
- `taskProgress` (optional) describes the per-project form in Project Settings >
  `Step progress`. It is not shown in App settings > `Plugins` and is not merged
  with the plugin `configSchema`.
  - `environments`: `"local"` and/or `"wsl"`; the default is `["local"]`.
  - `configSchema[]`: `{ key, label, type, required?, options?, default? }`.
    `key` is letters, digits, or `_`, unique in the list. `type` is `string`,
    `select` (needs a non-empty `options` list), or `boolean`. `default` has the
    field type (a `select` default must be one of the options). The default list
    is empty. There are no secret, file, or directory fields.
- `taskProgress` without the `task-progress` capability, an unknown field in the
  section or in a `configSchema` field, or a field breaking these rules makes the plugin `Invalid` with a
  message naming the field. The `Step progress` tab lists the message.

## Protocol

The plugin is one long-lived process speaking JSON-RPC 2.0, one message per
line on stdin and stdout, as every NeKode plugin does (`initialize`,
`initialized`, `shutdown`, `exit`; see the plugin author guide). Answer
`initialize` with `{ "apiVersion": 3 }`. stdout lines may be up to 10 MiB.
stderr is for diagnostics only; App settings > `Plugins` shows its tail in the
plugin status, never in the `Step progress` tab.

### Methods

Both methods get the same parameters:

```json
{
  "jsonrpc": "2.0",
  "id": 7,
  "method": "taskProgress/test",
  "params": {
    "config": { "path": ".nekode/task-progress.json" },
    "project": { "root": "D:\\code\\demo", "environment": "local" }
  }
}
```

- `config` holds the field values of the project as strings (`boolean` fields
  as `"true"` or `"false"`): the saved values for reads, the current form values
  (also unsaved) for `Test`. NeKode never passes them in argv or environment
  variables.
- `project.root` is the project path on the host. For a WSL project it is the
  UNC path (`\\wsl.localhost\<distribution>\...`), and `project` also carries
  `"environment": "wsl"`, `distribution`, and `linuxRoot` (the Linux path).
- The plugin always runs on the host. If it must run a command inside a WSL
  project, it starts it in that distribution itself, for example with
  `wsl.exe -d <distribution> --cd <linuxRoot> -- <command>`. NeKode refuses
  `Test` and reads for a WSL project when `taskProgress.environments` lacks
  `"wsl"` (`environment_unsupported`) and sends no request.
- One process serves every project. Requests for different projects can run in
  parallel; answer each with its own `id`.

`taskProgress/test` checks the configuration against the project and returns
`{ "summary": "..." }`, a short text of at most 500 characters:

```json
{ "jsonrpc": "2.0", "id": 7, "result": { "summary": "Found 1 task in .nekode/task-progress.json." } }
```

`taskProgress/snapshot` returns the snapshot described below.

### Errors

A failed method answers with a JSON-RPC error whose `data.code` is one of the
codes below and whose `message` explains the problem:

```json
{
  "jsonrpc": "2.0",
  "id": 7,
  "error": { "code": -32000, "message": "Snapshot file not found: .nekode/missing.json", "data": { "code": "config" } }
}
```

| `data.code` | Meaning |
| --- | --- |
| `config` | The configuration does not fit the project (for example a missing file). |
| `runtime` | A program, interpreter, or source command is missing. |
| `unsupported_source` | The source format or version is not supported by the adapter. |
| `transient` | A short-lived state, for example a record being moved to the archive; NeKode retries. |
| `protocol` | The source produced malformed data (for example invalid JSON or duplicate records); NeKode retries. |
| `internal` | Any other plugin failure. |

An error without a valid `data.code`, a result that is not a JSON object, an
unknown method (`-32601`), or a process that exits during a request is a
`protocol` error. NeKode adds its own codes: `adapter_missing` (no plugin with
the bound id), `plugin_disabled` (the plugin is disabled in App settings >
`Plugins`), `plugin_unavailable` (enabled but not running: `Error`, `Crashed`,
or a failed start), `environment_unsupported`, `timeout`, and `protocol`.

### Deadline and cancellation

Each request has 15 s. While the plugin is starting, NeKode waits for
`initialize` within that deadline. When the deadline passes, or the read is no
longer needed (binding changed, project hidden or removed, plugin disabled, app
quit), NeKode sends the notification:

```json
{ "jsonrpc": "2.0", "method": "$/cancelRequest", "params": { "id": 7 } }
```

Stop the work of that request (for example kill the child process it started)
and keep the plugin process running. NeKode ignores a late answer to a
cancelled request; this example sends none.

## Snapshot (`schemaVersion: 1`)

```json
{
  "schemaVersion": 1,
  "generatedAt": "2026-10-23T09:27:37Z",
  "watch": [{ "path": ".agents/tasks", "recursive": true }],
  "tasks": [
    {
      "id": "nekode-101-palette-tokens",
      "ref": "NEKODE-101",
      "title": "NEKODE-101: Palette tokens",
      "state": "completed",
      "location": "archived",
      "recordState": "valid",
      "errors": [],
      "activity": "idle",
      "phases": [
        { "name": "Intake", "steps": [{ "id": "Phase 0.1", "label": "Inspect the repository", "done": true }] }
      ],
      "currentStepId": null,
      "currentLabel": null,
      "corrections": 0,
      "reviews": 0,
      "nextAction": null,
      "blockers": null,
      "createdAt": "2026-10-23T09:14:09Z",
      "updatedAt": "2026-10-23T09:27:37Z",
      "completedAt": "2026-10-23T09:27:37Z",
      "checkpoints": [{ "stepId": "Phase 0.1", "completedAt": "2026-10-23T09:14:57Z" }],
      "timing": {
        "entries": [
          {
            "element": "implement",
            "kind": "work",
            "startedAt": "2026-10-23T09:14:57Z",
            "endedAt": "2026-10-23T09:22:47Z",
            "durationSeconds": 470
          }
        ],
        "workSeconds": 470,
        "waitSeconds": null,
        "elapsedSeconds": 808
      },
      "path": ".agents/tasks/archive/nekode-101-palette-tokens/task.md"
    }
  ]
}
```

- Required per task: `id` (1-120 characters, unique in the snapshot), `state`
  (`active | blocked | completed`), `location` (`live | archived`),
  `recordState` (`valid | invalid | unsupported`), and `phases` (may be empty
  only when `recordState` is not `valid`). Each step has a non-empty `id`
  (unique within the task), a `label`, and `done`.
- Optional: `ref`, `title`, `errors` (list of texts), `activity`
  (`working | waiting | idle`), `currentStepId` (must name an existing step),
  `currentLabel` (up to 40 characters), `corrections` and `reviews`
  (non-negative numbers), `nextAction`, `blockers` (`null` means none), ISO 8601
  UTC timestamps, `checkpoints`, `timing` (`{ entries, workSeconds, waitSeconds,
  elapsedSeconds } | null`, defaults to `null`; each entry has non-empty
  `element`, `kind` of `"work" | "wait"`, ISO 8601 UTC `startedAt` and `endedAt`
  or `null`, and non-negative integer `durationSeconds` or `null`), and `path`
  (relative, informational).
- `archived` with `state: "active"` or `"blocked"` means a record archived while
  closing, not a finished task. Only `state: "completed"` is finished.
- `watch[]`: at most 8 directories relative to `project.root`, without `..` or
  absolute paths. NeKode watches them and asks for a new snapshot after a change.
- Unknown fields are ignored. A missing required field, a wrong type, a
  duplicate `id`, or a `currentStepId` without its step makes the whole snapshot
  a protocol error. An empty `tasks` list means no tasks.

This example returns the file content as the snapshot. Without a `watch` entry
in the file it watches the directory that holds the file.

## When NeKode reads

- Only projects with a saved adapter that are selected or expanded in the left
  navigation are read. A project leaving that set stops at once: NeKode sends
  `$/cancelRequest` for a running request and discards its result.
- The first read runs when observation starts. A change in a `watch` directory
  triggers a read after 300 ms of quiet; a burst of changes gives one read.
- Fallback polling runs every 60 s while watching works and every 10 s when it
  does not (missing directory, watch error, empty `watch`, or a WSL project,
  which is never watched). Reads start at least 2 s apart, and one project has
  at most one read running; changes during a read give one follow-up read.
- A hidden or minimized window pauses reads; showing it runs one overdue read.
- `transient`, `protocol`, and `timeout` failures are retried after 1, 2, and
  4 s, subject to the 2 s minimum between read starts. The last snapshot stays
  current while the tab shows the retry error; then it is marked out of date.
- `config`, `runtime`, `unsupported_source`, `environment_unsupported`,
  `adapter_missing`, `plugin_disabled`, and `plugin_unavailable` mark the
  snapshot out of date at once and stop automatic reads until the binding is
  saved, `Test` runs, a watched directory changes, or the plugin changes state
  (enabled, disabled, started, reloaded, installed, or removed). `internal`
  marks it out of date and polling continues.
- A task missing from a snapshot stays until a confirming read, scheduled 1 s
  later and subject to the same 2 s minimum, also lacks it. This covers a record
  being moved to the archive.

## Migrating a one-shot `adapter.json` adapter

NeKode no longer runs one-shot adapters from `<userData>/task-progress-adapters`.
Each such folder shows a migration notice in the `Step progress` tab, and a
project bound to its id shows `adapter_missing` with that notice. Saved
bindings and field values stay; once a plugin with the same `id` is installed
and enabled, the binding works again.

1. Rename `adapter.json` to `plugin.json` and change it:
   - remove `kind` and `protocolVersion`;
   - add `"version": "1.0.0"`, `"apiVersion": 3`, `"capabilities": ["task-progress"]`,
     `"slots": []`, and `"configSchema": []`;
   - move `environments` and `configSchema` into a `taskProgress` section;
   - keep `id`, `name`, and `invocation` (add `"args": []` when it had none).
2. Replace the one-request-per-process loop (one JSON object on stdin, one on
   stdout, exit code `0` or `1`) with the JSON-RPC loop of `index.cjs`:
   answer `initialize` and `shutdown`, handle `taskProgress/test` and
   `taskProgress/snapshot` with the former `test` and `snapshot` actions
   (`params` is the former request without `protocolVersion` and `action`),
   return the former `data` as `result`, and return the former
   `{ ok: false, error: { code, message } }` as a JSON-RPC error with
   `data: { code }`. Handle `$/cancelRequest` and `exit`.
3. Install the folder with `Install plugin…`, enable it, and delete the old
   folder from `<userData>/task-progress-adapters`.
