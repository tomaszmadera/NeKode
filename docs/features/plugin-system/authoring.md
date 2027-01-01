# Writing a NeKode plugin

This guide is for plugin authors. The behavioral contract is [spec.md](spec.md); when this guide and the spec differ, the spec wins. A complete working plugin is in [`plugins/example`](../../../plugins/example) (plain Node.js, no build step). It is not shipped with NeKode.

App settings > Plugins groups plugins with the `usage` capability under Usage adapters. The Usage Quota module switch pauses usage requests across all adapters and leaves the plugin host in control of their processes. Disabling a plugin there affects all its capabilities. See [Usage configuration](../usage-quota/usage.md).

## What a plugin is

A plugin is a folder with a `plugin.json` manifest and a program. NeKode starts the program as its own long-lived process and talks to it with JSON-RPC 2.0 over stdin and stdout. The plugin publishes data (a view); NeKode renders it with its own components. A plugin cannot add React components, HTML, CSS or scripts to the NeKode window.

User plugins are trusted code. They run with your user permissions, without a sandbox.

## Try the example

1. Open App settings > `Plugins`.
2. Choose `Install plugin…` and select the `plugins/example` folder of a NeKode checkout.
3. Confirm the trust dialog. NeKode copies the folder to `<userData>/plugins/example` and lists `Example` as `Disabled`.
4. Turn on `Enable Example`. The title bar shows `Example 0`, and the center tab area offers `Open Example`.
5. Change `Display in`, the settings, or the project settings (Project settings > `Plugins`) and watch the views follow.
6. Choose `Ask AI` in the `AI` section. It needs an AI profile with headless mode: select one in the plugin's `AI profile` setting or set the Default AI profile in App settings > `AI profiles`.

`<userData>` is the NeKode user data folder (`~/.config/nekode` on Linux, `%APPDATA%\nekode` on Windows).

The example runs with `node` from `PATH`. Only bundled plugins run on the NeKode executable itself.

## Development loop

- Edit the files in `<userData>/plugins/<id>` directly, then choose `Restart` on the plugin (a running process keeps the old code until it restarts).
- After you add, delete or rename a folder in `<userData>/plugins` by hand, or edit `plugin.json`, choose `Reload plugins`. It rescans the bundled and user plugin folders, stops plugins that disappeared or changed, and starts newly found enabled ones.
- `Install plugin…` again with the same id asks to replace the installed copy. The replaced plugin is stopped first, and the new copy starts disabled. Its global settings (`Display in` and configuration) are kept; its project overrides are deleted in every project.
- Everything the plugin writes to stderr appears under `Plugin output` in the plugin's settings panel (last 8 KiB). Errors appear under `Last error`.
- NeKode records the source folder chosen with `Install plugin…`. The Plugins page compares only the installed `plugin.json` `version` with the version in that folder; `Check for updates` refreshes the result, and `Update` replaces the code after a trust confirmation while keeping the plugin's settings, project overrides and enabled state. Bump `version` on every code change: a changed file with the same version stays `Up to date`.
- `Remove` (user plugins only) stops the plugin and deletes its folder, its settings and its project overrides.

## Manifest

```json
{
  "id": "example",
  "name": "Example",
  "version": "1.0.0",
  "apiVersion": 5,
  "description": "Optional, at most 500 characters.",
  "invocation": { "command": "node", "args": ["index.cjs"] },
  "slots": ["titleBar", "rightPanel", "leftNavigation", "tab"],
  "defaultSlots": ["titleBar"],
  "projectScoped": true,
  "configSchema": []
}
```

| Field | Rule |
|---|---|
| `id` | `[a-z][a-z0-9-]{0,63}`. A user plugin with a bundled plugin's id replaces it (`Overrides bundled`). Two user plugins with one id are both `Duplicate` and never start. |
| `name` | 1-80 characters. |
| `version` | Semantic version, for example `1.2.0`. |
| `apiVersion` | Integer. NeKode supports `1` to `5`. Another value lists the plugin as `Incompatible`. API 4 has everything API 3 has plus [`notification/show`](#notifications-api-4). API 5 has everything API 4 has plus the `aiProfile` config field and [`ai/run`](#ai-runs-api-5). |
| `invocation` | `command` is `node` or a path. `args` are strings; a relative path that exists in the plugin folder resolves against it. No shell is used. |
| `slots` | Subset of `titleBar`, `rightPanel`, `leftNavigation`, `tab`. Must be non-empty in API 1 and 2; in API 3 it may be omitted or empty when `capabilities` is non-empty. |
| `defaultSlots` | Subset of `slots`; the initial `Display in` choice. May be omitted in API 3 when `capabilities` is non-empty. |
| `capabilities` | Optional (API 3 and later). Subset of `usage`, `kanban`, `task-progress` for domain/headless plugins. |
| `configSchema` | Up to 50 fields (below). |
| `projectScoped` | Optional, default `false`. Enables per-project overrides. |
| `taskProgress` | Optional (API 3 and later, requires capability `task-progress`). Per-project form of the task-progress domain: `{environments?, configSchema?}`. See [Task progress plugins](#task-progress-plugins). |

Unknown fields are rejected, and the plugin is listed as `Invalid` with a message that names the field.

### Config fields

Every field has `key` (`[a-zA-Z][a-zA-Z0-9_]{0,63}`), `label`, `type`, and optional `description`, `default`, `required` and `projectOverridable` (only in a `projectScoped` manifest).

| `type` | Extra properties | Value sent to the plugin |
|---|---|---|
| `text` | `maxLength` (optional) | string |
| `secret` | none, no `default` | string, decrypted; stored encrypted and never shown in NeKode |
| `boolean` | none | `true` or `false` |
| `number` | `min`, `max`, optional `step` | number |
| `choice` | `choices`: 1-100 unique strings | one of `choices` |
| `environment` | none | `local` or `wsl:<distribution>`; use it as `host/exec` `environment` |
| `file` | none (API 3 and later) | string file path (at most 4096 characters, no NUL bytes); rendered with a `Browse…` file picker |
| `aiProfile` | none (API 5), no `default`, no `required`, at most one per manifest | the selected AI profile id, absent for `Use default`; rendered as a select of AI profiles with headless mode. Use it only through [`ai/run`](#ai-runs-api-5) |

The plugin receives the effective configuration: saved values over manifest defaults, merged with the active project's overrides. A field without a saved value or default is absent.

### Project overrides

In a `projectScoped` plugin, Project settings > `Plugins` offers per project:

- `Enabled in this project`: `Inherit`, `On` or `Off`. `Off` hides the plugin's views while that project is selected; the process keeps running. `On` runs a globally disabled plugin while that project is selected.
- An override for every field with `projectOverridable: true`. A cleared override inherits the App settings value.

When the selected project changes and the effective configuration changes, the plugin gets `config/changed`.

## Protocol

One JSON-RPC 2.0 message per line, UTF-8. A line longer than 1 MiB (or 10 MiB for API 3 and later plugins declaring domain `capabilities`), invalid JSON or a message that is not JSON-RPC is a protocol error: NeKode kills the plugin and restarts it with backoff (1, 2, 4, 8 s). The 5th crash within 5 minutes stops it as `Crashed` until you choose `Restart`. stdout is protocol only; write logs to stderr.

### Start and stop

1. NeKode sends request `initialize` with `{apiVersion, host: {name, version, platform}, config, visible}`.
2. The plugin answers with the same `{apiVersion}` within 10 s.
3. NeKode sends notification `initialized`. Only now may the plugin send messages; anything earlier is a protocol error.
4. To stop, NeKode sends request `shutdown` (2 s deadline), then notification `exit`, and kills the process tree 2 s later if it is still running.

### Messages from NeKode

| Method | Kind | Params | Plugin answer |
|---|---|---|---|
| `initialize` | request | see above | `{apiVersion}` |
| `initialized` | notification | none | |
| `config/changed` | notification | `{config}` | |
| `visibility/changed` | notification | `{visible}`; pause polling while hidden | |
| `action/invoke` | request | `{actionId, targetId}`; 60 s deadline | `{}` or a JSON-RPC error whose `message` (at most 200 characters) NeKode shows next to the item |
| `$/cancelRequest` | notification | `{id}` (API 3 and later): host canceled an in-flight request; abort work without exiting | |
| `shutdown` | request | none | `{}` |
| `exit` | notification | none; exit the process | |

### Messages to NeKode

| Method | Kind | Params | Result |
|---|---|---|---|
| `view/update` | notification | `{view}`; replaces the whole view | |
| `status/error` | notification | `{message}` to show an error in plugin status, `{message: null}` to clear | |
| `host/exec` | request | `{environment, command, args, timeoutMs}` | `{exitCode, stdout, stderr}` or error `exec_failed` / `timeout` |
| `notification/show` | notification | `{kind, message}` (API 4 and later); shows an in-app toast, see [Notifications](#notifications-api-4) | |
| `ai/run` | request | `{prompt}` (API 5 with an `aiProfile` field); see [AI runs](#ai-runs-api-5) | `{text}` or an error with `data.code` |
| `$/cancelRequest` | notification | `{id}` (API 5): cancels your own `ai/run` with that request id | |

`host/exec` runs `command` without a shell. `environment` is `local` or `wsl:<distribution>` (Windows only; runs `wsl.exe --distribution <d> --exec <command> <args...>`). `timeoutMs` is 1000-60000. stdout is capped at 1 MiB and stderr at 64 KiB; an overflow fails the call. At most 4 calls run at once per plugin; more wait in order.

### Notifications (API 4)

An API 4 plugin can show an in-app toast that also goes to the notification center behind the bell at the end of the status-bar icon row:

```json
{"jsonrpc":"2.0","method":"notification/show","params":{"kind":"success","message":"Deploy finished."}}
```

- `kind` is `info`, `success` or `error`. `info` and `success` toasts close after 5 s; `error` toasts stay until the user closes them.
- The title is always your manifest `name`; you cannot set it. `message` is plain text, trimmed, and cut to 299 characters plus `…` when longer than 300.
- Unknown fields, a wrong type, another `kind` or an empty message is a protocol error, and so is `notification/show` from an API 1, 2 or 3 plugin.
- Send at most 5 notifications in any 10 s. NeKode drops the rest and shows one notice that notifications from your plugin were hidden.
- Exact copies of your `secret` config values (4 characters or more, including values NeKode sent your process before a settings or project change) are replaced with `***`, but do not rely on it: never put secrets in a message. If NeKode cannot read your secret settings, it drops the notification and logs it; this is not a protocol error.
- UI and headless plugins can send notifications, also while the plugin is turned `Off` for the selected project. Notifications stay in the center after your plugin stops.

The example plugin sends one when you choose `Reset`. The contract is [notifications](../notifications/spec.md), rules 14-18 and 20.

### AI runs (API 5)

An API 5 plugin with an `aiProfile` config field can ask an AI profile one prompt and get plain text back. The user configures AI profiles in App settings > `AI profiles`; NeKode runs the profile's CLI without a terminal (see [AI profiles](../ai-profiles/spec.md)). The plugin never sees the CLI, its arguments or its credentials.

```json
{"jsonrpc":"2.0","id":7,"method":"ai/run","params":{"prompt":"Summarize the failing tests."}}
{"jsonrpc":"2.0","id":7,"result":{"text":"Two tests fail because ...\n"}}
```

- Declare exactly one field `{"key": "aiProfile", "label": "AI profile", "type": "aiProfile"}`; add `projectOverridable: true` in a `projectScoped` manifest to let each project pick its own profile. Its empty value, `Use default`, uses the project's Default AI profile, then the app Default AI profile.
- NeKode resolves the profile when the request arrives: your field value for the selected project, then the defaults. The run uses the selected project's environment (Local, WSL or SSH) and directory, or your home directory locally when no project is selected. Changing the selected project does not move a running request.
- `prompt` is non-empty text without NUL. `text` is the CLI's whole stdout, unchanged; you parse it. A run takes at most 60 s; NeKode, not your plugin, enforces the limit.
- One `ai/run` per plugin at a time. A second one while the first runs fails at once with `data.code` `AI_PLUGIN_BUSY`; NeKode never queues it. A cancelled run keeps the slot until its CLI is gone, so right after your plugin restarts an `ai/run` may still get `AI_PLUGIN_BUSY` for a few seconds.
- Send notification `$/cancelRequest` with `{id}` of your `ai/run` to cancel it; the request then fails with `AI_HEADLESS_CANCELLED`. Your plugin's exit, `Restart`, disabling it and quitting NeKode cancel it too and kill the CLI.
- A failed run answers JSON-RPC error code `-32002` with the reason in `message` and `data.code`: `AI_NO_EFFECTIVE_PROFILE` (nothing selected), `AI_PROFILE_NOT_FOUND`, `AI_PROJECT_NOT_FOUND`, `AI_SELECTION_INVALID`, `AI_HEADLESS_NOT_CONFIGURED`, `AI_HEADLESS_EXECUTABLE_NOT_FOUND`, `AI_HEADLESS_SPAWN_FAILED`, `AI_HEADLESS_EXIT` (with `data.exitCode` and an optional `data.stderrTail`, see below), `AI_HEADLESS_TIMEOUT`, `AI_HEADLESS_OUTPUT_OVERFLOW`, `AI_HEADLESS_PROMPT_TOO_LONG`, `AI_HEADLESS_BATCH_UNSUPPORTED`, `AI_HEADLESS_CANCELLED`, `AI_PLUGIN_BUSY`, or another NeKode error code such as `network` or `auth` (SSH) or `config` (unreadable plugin settings).
- `data` has only these fields: `code` (string, always); `exitCode` (JSON number such as `3`, only with `AI_HEADLESS_EXIT` when the CLI exited with a non-zero code, absent when a signal stopped it; `message` names the signal); `stderrTail` (string, the last at most 2048 bytes of the CLI's stderr, only with `AI_HEADLESS_EXIT` and only when not blank). Example: `{"code":-32002,"message":"The AI profile command exited with code 3.","data":{"code":"AI_HEADLESS_EXIT","exitCode":3,"stderrTail":"..."}}`.
- From an API 1-4 plugin, or an API 5 plugin without an `aiProfile` field, `ai/run` is answered with `-32601` (method not found). Bad params are answered with `-32602`. Neither restarts the plugin.

The example plugin asks a fixed question with `Ask AI` in its `AI` section and offers `Cancel` while the run is in flight. The contract is [AI profiles](../ai-profiles/spec.md), rules 19-21.

## View

API 2 plugins with the `titleBar` slot can include an `editor` field in `view/update`. For example, `{"id":"note","label":"Note","saveActionId":"save","text":"","revision":0}` declares an empty multiline editor. See the [API 2 contract](spec.md#host-api-version-2) for the action payload, limits and readback after an unconfirmed save. Ordinary item and section actions still use the same payload as API 1.

The host-owned [Quick notes collection](spec.md#bundled-quick-notes) is available exclusively to the bundled plugin. A user plugin with the same id uses the declarative API described here.

```json
{
  "summary": { "text": "Example 3", "tone": "ok", "tooltip": "optional" },
  "notice": { "text": "Shown above the sections", "tone": "neutral" },
  "sections": [
    {
      "id": "counter",
      "title": "Counter",
      "actions": [{ "id": "reset", "label": "Reset", "icon": "restart" }],
      "items": [
        {
          "id": "value",
          "title": "Count: 3",
          "subtitle": "optional",
          "status": { "label": "odd", "tone": "ok" },
          "badges": [{ "label": "example.com", "href": "https://example.com" }],
          "actions": [{ "id": "increment", "label": "Add one", "icon": "play" }],
          "busy": false
        }
      ]
    }
  ],
  "emptyText": "Shown when there are no items"
}
```

Limits: `summary.text` 40 characters, `notice.text` 200, section `title` 80, item `title` 120, `subtitle` 200; at most 50 sections and 500 items per view, 10 badges and 6 actions per item. Tones: `neutral`, `ok`, `warning`, `error`. Action icons: `play`, `stop`, `restart`, `open`. Ids match `[A-Za-z0-9._:-]{1,128}` and are unique within their parent. A badge `href` must be `http:` or `https:`.

NeKode validates every `view/update`. An invalid view is rejected whole: the last valid view stays, and the plugin status shows `Invalid view: <reason>`. All text renders as plain text.

An action on an item is invoked with that item's id as `targetId`; a section action with the section's id. NeKode invokes only actions present in the current view, shows the control as busy while the call runs, and ignores repeated activation of the same action and target.

### Slots

| Slot | Rendering |
|---|---|
| `titleBar` | A button with `summary` (or the plugin name) next to the usage toolbar; it opens a popover with `notice` and `sections`. |
| `rightPanel` | A collapsible section in the right panel, expanded at first. |
| `leftNavigation` | A collapsible section above the left panel footer; collapsed it shows the name and `summary`. |
| `tab` | An `Open <name>` entry in the selected project's tab strip; one tab per plugin. |

## Kanban plugins

A plugin with the `kanban` capability is a Kanban source for Project Settings > Tasks. It answers `kanban/test`, `kanban/listStates`, `kanban/listItems`, `kanban/getItem`, `kanban/createItem`, `kanban/updateItem` and `kanban/listComments` with params `{ config, project: { root }, params }`, reports failures in `error.data.code` (`auth`, `network`, `notFound`, `config`, `internal`), answers concurrent requests, and handles `$/cancelRequest`. Its per-project fields go in a `kanban` manifest section (`configSchema`, `agentSkill`, `requiresProjectDirectory`, `subtasks`), not in the plugin `configSchema`. `subtasks: true` declares parent and child items: the plugin returns `parentId` on items and accepts it in `createItem` and `updateItem` (`null` clears it); see [Subtasks amendment](../kanban-adapter-interface/spec.md#subtasks-amendment-nekode-212). NeKode never starts it on demand: the user enables it in App settings > `Plugins`. The bundled [Plane (CE) plugin](../../../plugins/plane/README.md) is the reference implementation; the behavior contract is [Kanban adapters as plugins](../kanban-adapter-interface/spec.md#kanban-adapters-as-plugins-nekode-210).

## Task progress plugins

A plugin with the `task-progress` capability is a step progress adapter for Project Settings > `Step progress`. It answers `taskProgress/test` and `taskProgress/snapshot`, reports failures in `error.data.code`, handles `$/cancelRequest`, and may declare a `taskProgress` manifest section. NeKode never starts it on demand: the user enables it in App settings > `Plugins`. The runnable example and the full protocol are in [`plugins/task-progress-example/README.md`](../../../plugins/task-progress-example/README.md); the behavior contract is [task-progress-adapters](../task-progress-adapters/spec.md).

## Migrating legacy adapters

NeKode's older one-shot adapters (`usage-adapter.json` under `<userData>/usage-adapters`, or `adapter.json` under `<userData>/kanban-adapters` and `<userData>/task-progress-adapters`) use a process-per-request stdin/stdout protocol and are not executed by the plugin host. If a legacy adapter folder is placed in `<userData>/plugins` or chosen in `Install plugin…`, NeKode flags it with a migration message. Kanban adapters in `<userData>/kanban-adapters` no longer run either; a project bound to one gets a `not_found` error with the migration notice, and the Plane adapter is now the bundled `plane` plugin. Task progress adapters in `<userData>/task-progress-adapters` no longer run at all; the `Step progress` tab shows a migration notice for each, and the [task-progress example README](../../../plugins/task-progress-example/README.md#migrating-a-one-shot-adapterjson-adapter) lists the steps.

To migrate a legacy adapter to a NeKode plugin (API 3):

1. Replace `usage-adapter.json` or `adapter.json` with `plugin.json` using `"apiVersion": 3`, `"capabilities": ["usage" | "kanban" | "task-progress"]`, and `"slots": []` (for a headless plugin).
2. Convert the adapter process from one-shot stdin-to-EOF execution to a long-lived JSON-RPC 2.0 loop over stdin and stdout handling `initialize`, `initialized`, domain requests, `$/cancelRequest`, `shutdown`, and `exit`.
3. Install the folder through App settings > `Plugins` > `Install plugin…`.

## Packaging your plugin

NeKode has no plugin marketplace or updater. Share the plugin folder (for example as a Git repository or an archive); users install it with `Install plugin…`. Ship built JavaScript, not sources that need a build step. A plugin written in another language sets `invocation.command` to its executable.
