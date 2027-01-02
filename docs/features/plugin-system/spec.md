# Plugin system

Status: Delivered (NEKODE-195: plugin host, bundled Docker plugin, management UI, user plugins and project overrides; Windows/WSL behavior covered by unit tests only).
Path: `docs/features/plugin-system/spec.md`.

## Goal

Let NeKode show and act on information from sources outside its core, through plugins that a user can enable, configure and monitor in one place. Bundled plugins ship with NeKode. Users can add their own plugins from disk. The first bundled plugin shows Docker containers in the title bar and controls them.

## Related requirements

- NEKODE-195 (Plane): plugin system with a configurable Docker plugin. Maintainer decisions from 2026-12-01 are recorded in the task record `.agents/tasks/nekode-195/task.md`, section `Decisions`, and summarized in this contract.
- NEKODE-201 (Plane): migration of the usage, kanban and task-progress adapters to this plugin system. Split into NEKODE-208 (foundation), NEKODE-209 (task-progress), NEKODE-210 (kanban) and NEKODE-211 (usage).
- NEKODE-207 adds host API 2 and the bundled [Quick notes](../quick-notes/spec.md) plugin.
- NEKODE-248 adds host API 4: plugin notifications through the [notifications](../notifications/spec.md) system.
- NEKODE-241 adds host API 5: the `aiProfile` config field and the `ai/run` request, owned by [AI profiles](../ai-profiles/spec.md) rules 18-21.
- NEKODE-282 (Plane): aligns the shared plugin view and bundled Docker plugin with the `designs` prototype `nekode` at commit `fec7bdbe5814cbf62767e76c3be7284a121bb0a8`, sections `plugin-view` (`plugin-view.item`, `plugin-view.running`, `plugin-view.error`, `plugin-view.shared`, `plugin-view.closed`, `plugin-view.focus`, `plugin-view.result`, `plugin-view.narrow`, `plugin-view.long-names`, `plugin-view.starting`, `plugin-view.crashed`) and `plugin-docker` (`plugin-docker.chip`, `plugin-docker.unhealthy`, `plugin-docker.window`, `plugin-docker.right-panel`, `plugin-docker.left-panel`, `plugin-docker.groups`, `plugin-docker.group-actions`, `plugin-docker.actions`, `plugin-docker.ports`, `plugin-docker.warning`, `plugin-docker.empty`, `plugin-docker.conflict`, `plugin-docker.filter`, `plugin-docker.unavailable`, `plugin-docker.stale`).
- NEKODE-283 (Plane): aligns App settings > `Plugins` and Project settings > `Plugins` with the `designs` prototype `nekode` at commit `fec7bdbe5814cbf62767e76c3be7284a121bb0a8`, sections `settings-plugins` (`settings-plugins.row`, `settings-plugins.enable`, `settings-plugins.restart`, `settings-plugins.display`, `settings-plugins.save`, `settings-plugins.secret`, `settings-plugins.output`, `settings-plugins.install`, `settings-plugins.update`, `settings-plugins.remove`, `settings-plugins.usage-adapter`, `settings-plugins.quick-notes-name`, `settings-plugins.quick-notes`, `settings-plugins.empty`) and `project-plugins` (`project-plugins.visible`, `project-plugins.off`, `project-plugins.on`, `project-plugins.override`, `project-plugins.invalid`, `project-plugins.removed`; `project-plugins.app-off` declined by maintainer decision 2026-12-29 to keep project `On` running a globally disabled plugin).
- NEKODE-208 adds host API 3 (domain/headless plugins, `file` config field, 10 MiB line limit for domain plugins, per-request cancellation, main-process domain invocation API), extracts shared process-tree termination (`src/main/services/process-tree.ts`), and adds explicit migration notices for legacy user adapters.
- [Product requirements](../../product/requirements.md): English UI.
- [UX/UI](../../UX-UI.md) and [design system](../../references/NeKode-Design-System.md).

## Architecture decision (2026-12-01)

Every plugin runs as its own long-lived child process. The process talks to NeKode main through JSON-RPC 2.0 over stdin and stdout (the LSP and MCP model).

Rejected alternatives:
- Process per request, as used by the existing usage, kanban and task-progress adapter hosts. It cannot push changes, and it would start a process on every poll.
- One shared Electron `utilityProcess` that loads plugin JavaScript. It runs JavaScript only, while `adapters/plane` is Python. One faulty plugin could also affect every other plugin.

Consequences:
- Plugins can be written in any language, and each plugin is isolated in its own process.
- A plugin can push state. Actions are ordinary requests.
- Requests run in both directions, so the host API can grow by `apiVersion`.
- NeKode owns process lifecycle, restart and limits.

Conventions kept from the existing adapter hosts: a JSON manifest; bundled plugins in the repository copied into packaged resources; user plugins in `<userData>`; a user plugin with a bundled id replaces the bundled one; a `node` command runs with the NeKode executable and `ELECTRON_RUN_AS_NODE=1` for bundled plugins only; process-tree kill on Windows and POSIX; bounded deadlines from [main-service-resilience](../main-service-resilience/spec.md).

This contract supersedes the "no plugin registry" deferral in [project-environment-adapters](../../architecture/project-environment-adapters.md) for plugins only. It introduces no generic environment adapter for other services.

## Scope

- Plugin discovery, manifest validation and `apiVersion` compatibility.
- Plugin host: process lifecycle, JSON-RPC transport, restart with backoff, shutdown.
- Host API version 1: initialize, configuration, visibility, view publication, actions, command execution in an environment, error reporting.
- Host API version 2: an optional multiline editor in the title-bar popover.
- Host API version 3: domain/headless plugins (`capabilities` without mandatory UI `slots`), `file` config field type, 10 MiB JSON-RPC line limit for domain plugins, per-request cancellation (`$/cancelRequest`), main-process domain invocation API, and explicit migration notices for legacy user adapters.
- Host API version 4: the plugin-to-host notification `notification/show` for in-app notifications.
- Host API version 5: the `aiProfile` config field type and the plugin-to-host request `ai/run` for headless AI runs.
- A view model that NeKode renders in four slots: title bar, right panel, left navigation bottom section, and center tab.
- Plugin management in App settings: list, status, enable/disable, restart, generated settings form, display places.
- Per-project override of enablement and of fields that a plugin declares as project-overridable, in Project settings.
- User plugins from `<userData>/plugins`: install from a folder, remove, reload, and local version checking plus trust-confirmed update from the recorded source folder.
- Bundled Docker plugin.
- Plugin author guide and an example plugin that is not shipped.

## Non-goals

- None of the legacy adapter domains remain: task-progress is migrated by NEKODE-209 (host API 3, rule 7 below), kanban by NEKODE-210 (rule 8 below) and usage by NEKODE-211 (rule 9 below).
- Plugin-provided React components, HTML, CSS or scripts in the renderer.
- Sandboxing or permission prompts. User plugins are trusted and run with the user's permissions.
- Marketplace, automatic download, remote or Git-based update checks, or plugin signing. Local version checking and update from the recorded install folder are in scope (rules 26a-26d).
- SSH environments in host API version 1.
- Docker container logs, `docker exec`, image, volume or network management, and `docker compose` file operations.
- macOS support beyond what NeKode already has.

## Behaviour

### Discovery and manifest

1. A plugin is a directory with a `plugin.json` manifest. Bundled plugins live in the repository under `plugins/<name>`. A packaged app copies them read-only into `<resources>/plugins/<name>`; an unpackaged app reads them from `plugins/<name>`. Only the bundled names listed in code are read.
2. User plugins live one level under `<userData>/plugins/<dir>/plugin.json`. Folders whose names start with a dot are ignored; install uses them for staging. A valid user plugin whose `id` equals a bundled id replaces that bundled plugin and is labelled `Overrides bundled`. An invalid user manifest never hides a bundled plugin. Two user plugins with one id both stay disabled as duplicates.
3. Manifest fields:
   - `id`: matches `[a-z][a-z0-9-]{0,63}`.
   - `name`: 1-80 characters.
   - `version`: semantic version string.
   - `apiVersion`: integer.
   - `description` (optional): at most 500 characters.
   - `invocation`: `{command, args}`. `command` is `node` or a path. `args` are strings; a relative path argument resolves against the plugin directory.
   - `slots`: non-empty subset of `titleBar`, `rightPanel`, `leftNavigation`, `tab`.
   - `defaultSlots`: subset of `slots`.
   - `configSchema`: array of fields (rule 5).
   - `projectScoped` (optional boolean, default `false`): allows the per-project overrides in rules 22-23.
4. A manifest with an `apiVersion` NeKode does not support is listed with status `Incompatible` and the message `Requires plugin API <n>; NeKode supports <list>`. It never starts. Any other invalid manifest is listed with status `Invalid` and a message that names the field. Unknown manifest fields are rejected.
5. Config field types:
   - `text`: optional `maxLength`.
   - `secret`: stored encrypted.
   - `boolean`.
   - `number`: `min`, `max`, optional `step`.
   - `choice`: fixed `choices`.
   - `environment`: options supplied by NeKode (rule 27).
   - `file` (API 3 and later) and `aiProfile` (API 5): see the host API sections below.

   Every field has `key` matching `[a-zA-Z][a-zA-Z0-9_]{0,63}`, `label`, optional `description`, optional `default`, optional `required`, and optional `projectOverridable` (only when the manifest is `projectScoped`).

### Lifecycle

6. NeKode starts the process of every enabled, valid plugin at app start and when it is enabled. Disabling a plugin stops its process and removes its views.
7. Start sequence:
   - Host request `initialize` with `{apiVersion, host: {name, version, platform}, config, visible}`.
   - The plugin answers with `{apiVersion}` within 10 s. A different `apiVersion` in the answer is a protocol error.
   - Host notification `initialized`.
   - The status becomes `Running`.
8. Stop sequence:
   - Host request `shutdown` with a 2 s deadline, then notification `exit`.
   - After a further 2 s grace, NeKode kills the process tree and settles even if the process never closes.
   - App quit runs this for all plugins in parallel, inside the existing shutdown hooks.
9. Unexpected exit, a protocol error, or a missed `initialize` deadline counts as a crash. NeKode restarts the plugin after 1, 2, 4, then 8 s for crashes 1 to 4. The 5th crash within 5 minutes sets the status to `Crashed`, and the plugin waits for `Restart` in settings. A run of 5 minutes without a crash resets the counter.
10. Window visibility changes send notification `visibility/changed` `{visible}`. Plugins should pause polling while hidden. NeKode does not stop the process for visibility.
11. Configuration changes send notification `config/changed` `{config}` with the effective configuration (rule 23). There is no restart.

### Transport

12. One JSON-RPC 2.0 message per line, UTF-8, on stdin and stdout. A line longer than 1 MiB, invalid JSON, or a message that is not valid JSON-RPC is a protocol error. stderr is not protocol: NeKode keeps its last 8 KiB per plugin for the status details.
13. Every host request has a deadline: `initialize` 10 s, `shutdown` 2 s, `action/invoke` 60 s. A missed deadline fails that request with `timeout`. Only a missed `initialize` deadline restarts the plugin.

### Host API version 1

14. Host to plugin:
    - `initialize` (request).
    - `initialized` (notification).
    - `config/changed` (notification).
    - `visibility/changed` (notification).
    - `action/invoke` (request) with `{actionId, targetId}`, returning `{}` or a JSON-RPC error.
    - `shutdown` (request).
    - `exit` (notification).
15. Plugin to host:
    - `view/update` (notification) with `{view}` (rule 17). It replaces the plugin's whole view.
    - `host/exec` (request) with `{environment, command, args, timeoutMs}`. It returns `{exitCode, stdout, stderr}` or error `exec_failed` / `timeout`.
    - `status/error` (notification) with `{message}` or `{message: null}` to clear.
16. `host/exec` rules:
    - `environment` is a value from rule 27.
    - `local` runs `command` directly, without a shell.
    - `wsl:<distribution>` runs it as `wsl.exe --distribution <distribution> --exec <command> <args...>`.
    - `timeoutMs` is from 1000 to 60000.
    - stdout is capped at 1 MiB and stderr at 64 KiB. An overflow kills the process tree and fails with `exec_failed`.
    - At most 4 concurrent `host/exec` calls per plugin; extra calls wait in order.
    - A WSL environment on a non-Windows host, or an unknown distribution, fails with `exec_failed`.

### View model

17. A view contains:
    - `summary` (optional): `{text, tone, tooltip?, short?}`. `text` and `short` each have at most 40 characters; `tone` is one of `neutral`, `ok`, `warning`, `error`. When `short` is present, slot headers (title-bar popover header and side-panel section headers) display it instead of repeating `summary.text` or showing a generic `Running` status (`plugin-docker.window`). When `tone` is `warning` and `tooltip` is present, title-bar triggers and panel section headers show a warning icon in place of the status dot and append `(<tooltip>)` to their accessible name (`plugin-docker.unhealthy`).
    - `notice` (optional): `{text, tone}` with at most 200 characters, shown above the sections. A notice with a tone other than `neutral`, an action error and a link error start with an alert icon.
    - `sections`: at most 50.
    - `emptyText` (optional): text shown when there are no items.

    A section contains:
    - `id`.
    - `title`: at most 80 characters. Long section titles wrap onto multiple lines without widening the panel (`plugin-view.long-names`).
    - `actions` (optional).
    - `items`: at most 500 per view in total.

    An item contains (`plugin-view.item`):
    - `id`.
    - `title`: at most 120 characters. Wraps without widening the panel (`plugin-view.long-names`).
    - `subtitle` (optional): at most 200 characters. Wraps without widening the panel (`plugin-view.long-names`).
    - `status` (optional): `{label, tone}`. Rendered as a colored dot followed by the status label (`plugin-view.item`).
    - `badges` (optional): up to 10 entries of `{label, href?}`.
    - `actions` (optional): up to 6 entries of `{id, label, icon?}`. `icon` comes from a fixed list: `play`, `stop`, `restart`, `open`.
    - `busy` (optional boolean).

    In narrow views up to 384 px (`24rem`, side panels and narrow windows), item actions and group actions sit below the item text and group title and wrap to additional rows when needed (`plugin-view.narrow`). While a plugin has no view yet and is starting, the view area shows `Starting…` (with an ellipsis) and headers show `Starting` (`plugin-view.starting`). When crashed, the view area shows the crash reason and headers show `Crashed` (`plugin-view.crashed`).

    Ids match `[A-Za-z0-9._:-]{1,128}` and are unique within their parent.
18. NeKode validates every `view/update`. An invalid view is rejected: the last valid view stays, and the plugin status shows `Invalid view: <reason>`. A `view/update` is never shown partially.
19. All text renders as plain text. A badge `href` must be an `http:` or `https:` URL. NeKode opens it in the default browser through main after validating it again. Any other scheme rejects the view.
20. Activating an action sends `action/invoke` for that action's id and its item or section id. While the call runs, the clicked button shows a spinning indicator and is disabled so repeated activation is ignored, and the other actions of the same item and its group also wait (`plugin-view.running`). In-flight state and action errors are shared across every mounted slot of the plugin (`plugin-view.shared`) and survive closing or collapsing a popover or panel so the running indicator or result is visible on reopen (`plugin-view.closed`). A JSON-RPC error shows the error's `message` (at most 200 characters, plain text) next to the item or group until the next successful action or 10 s pass (`plugin-view.error`). When an action completes, a polite live region (`role="status"`) in the slot where the user triggered it announces the result (`plugin-view.result`). When a focused action button disappears after an action updates the view, focus moves to the first action of the same item (for example from `Stop` to `Start`), or to the first action of its group if the item has no remaining actions (`plugin-view.focus`). The renderer can only invoke action ids present in the current view; main checks this again.

### Host API version 2

The host sends the manifest's version in `initialize` and requires the same version in the answer. API 2 inherits API 1 and adds `view.editor` for a plugin with the `titleBar` slot. API 1 continues to reject unknown view fields and sends ordinary action requests with exactly `{actionId, targetId}`.

The optional editor is `{id, label, saveActionId, text, revision}`. Its ids follow rule 17, the label is at most 80 characters, text fits in 16 KiB of UTF-8, and revision is a non-negative safe integer. The editor action pair must differ from section and item action pairs. NeKode renders the editor as plain text in the title-bar popover. The trigger keeps the plugin name.

An editor save sends `action/invoke` with `{actionId, targetId, editor: {kind: 'save', text, revision}}`. Main checks the current visible editor and running instance. The plugin checks the submitted revision against the committed revision at the write boundary, publishes the committed view and answers `{text, revision}` with a newer revision only after the commit. The host can request a read with the same action and target and `editor: {kind: 'read'}`. The plugin serializes that read with saves, publishes the current view and returns the committed snapshot. A read never writes. Both operations use the existing action deadline.

### Host API version 3

API 3 inherits API 2 and adds support for headless and hybrid domain plugins (NEKODE-208), preparing the host for `task-progress` (NEKODE-209), `kanban` (NEKODE-210) and `usage` (NEKODE-211). API 1 and API 2 manifests continue to require non-empty `slots`, reject `capabilities` and `type: "file"`, and use the 1 MiB JSON-RPC line limit.

1. **Domain capabilities and headless manifests**:
   - Optional manifest field `capabilities`: an array of unique values from `usage`, `kanban`, `task-progress`.
   - An API 3 manifest must declare at least one UI slot in `slots` or at least one domain capability in `capabilities`. When `capabilities` is non-empty, `slots` and `defaultSlots` may be omitted or empty (`[]`). A manifest with both empty `slots` and empty or omitted `capabilities` is `Invalid`.
   - A plugin with no UI slots (`slots: []`) cannot publish `view/update` (protocol error), shows no `Display in` section in App settings > `Plugins`, and exposes its `capabilities` in `PluginInfo`.
2. **`file` config field type**:
   - Available in API 3 (`type: "file"`). Supports the common field properties (`key`, `label`, `description`, `default`, `required`, `projectOverridable`) and no extra type-specific properties.
   - Values are UTF-8 strings without NUL bytes, at most 4096 characters.
   - Rendered in App settings > `Plugins` and Project settings > `Plugins` as a text input with a `Browse…` button backed by `plugins:pickFile` (native file picker in main, returning the selected path or `null` on cancel).
3. **Domain transport limits and per-request cancellation**:
   - A plugin declaring at least one domain capability gets a 10 MiB (`10 * 1024 * 1024` bytes) JSON-RPC stdout line limit; pure UI plugins keep the 1 MiB limit.
   - Host-to-plugin requests accept an optional `AbortSignal`. When aborted before or during a request, main removes the pending entry, rejects the caller with an `AbortError`, and sends JSON-RPC notification `$/cancelRequest` with `{id}` so the plugin can abort in-flight work without restarting the process. Late answers for a canceled request id are ignored.
4. **Main-process domain invocation API**:
   - `PluginService` exposes main-process methods for domain services: listing discovered plugins by capability (`listByCapability(capability)`) and invoking a JSON-RPC method on a plugin declaring that capability (`invokeDomain(pluginId, capability, method, params, options)` with optional `timeoutMs` and `signal`).
   - If the target plugin is currently initializing (`phase === 'starting'`), `invokeDomain` awaits initialization completion (bounded by `signal` and `timeoutMs`) before sending the request. If the plugin is not found, invalid, disabled, crashed, or lacks the requested capability, `invokeDomain` rejects with a typed error. Plugin JSON-RPC errors (`PluginRpcError` with `code`, `message`, `data`) are preserved for domain error mapping.
5. **Shared process-tree termination**:
   - Process-tree termination lives in a shared main-process module (`src/main/services/process-tree.ts`), used by `PluginConnection`, `HostExecRunner` and the resume-source command runner (the task-progress host is removed by NEKODE-209, the kanban host by NEKODE-210 and the usage host by NEKODE-211). On Windows, live trees are killed with `taskkill /PID <pid> /T /F` (`windowsHide: true`, error listener, `unref()`). On POSIX, the detached process group (`-pid`) is signaled with `SIGKILL` even after leader exit (treating `ESRCH` as gone and falling back to `child.kill('SIGKILL')` only while the leader is alive).
6. **Legacy user-adapter migration notices (decided 2026-12-07)**:
   - NeKode does not run a compatibility shim for one-shot legacy adapters (`usage-adapter.json`, `adapter.json`). Instead, it surfaces explicit migration notices:
   - In `<userData>/plugins/<dir>` (discovery) and during `Install plugin…`: a directory without `plugin.json` that contains `usage-adapter.json` or `adapter.json` is detected as a legacy adapter (`status: 'incompatible'` on discovery, validation error on install) with a message naming the legacy manifest file and explaining that NeKode plugins use `plugin.json` with JSON-RPC 2.0 over stdio (linking `docs/features/plugin-system/authoring.md`).
   - Across legacy user-adapter directories (`<userData>/usage-adapters`, `<userData>/kanban-adapters`, `<userData>/task-progress-adapters`): NeKode scans one level deep for user adapters containing `usage-adapter.json` or `adapter.json` and exposes structured migration notices through `plugins:legacyAdapters` so App settings > `Plugins` can inform the user which legacy adapters need migration. Legacy adapters of every domain no longer run: task-progress since NEKODE-209, kanban since NEKODE-210 and usage since NEKODE-211.

7. **Domain sections and the task-progress domain (NEKODE-209)**:
   - An API 3 manifest declaring capability `task-progress` may add a `taskProgress` section `{environments?, configSchema?}`. Its contract, the methods `taskProgress/test` and `taskProgress/snapshot`, the error mapping and the bundled `nekode-work-record` and `agent-harness` plugins belong to [task-progress-adapters](../task-progress-adapters/spec.md). The section without that capability, or in an API 1 or 2 manifest, is `Invalid`.
   - A domain section describes per-project configuration owned by the domain service. It is not rendered in App settings > `Plugins` and is not merged with plugin `configSchema` or project overrides.
   - Domain plugins follow rule 22: they are disabled by default and run only when the user enables them. A domain service never starts a plugin on demand.
   - Legacy task-progress adapters in `<userData>/task-progress-adapters` no longer run through a domain host; the migration notice of rule 6 stays.

8. **The kanban domain (NEKODE-210)**:
   - An API 3 manifest declaring capability `kanban` may add a `kanban` section `{configSchema?, agentSkill?, requiresProjectDirectory?}`. Its contract, the methods `kanban/<action>`, the error mapping and the bundled `plane` plugin belong to [kanban-adapter-interface](../kanban-adapter-interface/spec.md), section "Kanban adapters as plugins (NEKODE-210)". The section without that capability, or in an API 1 or 2 manifest, is `Invalid`. Like `taskProgress`, it is owned by the domain service and not rendered in App settings > `Plugins`.
   - The bundled `plane` plugin runs `python` from `PATH`. It is the first bundled plugin whose command is not `node`; the command is spawned as declared, without a shell.
   - Legacy kanban adapters in `<userData>/kanban-adapters` no longer run; the migration notice of rule 6 stays.

9. **The usage domain (NEKODE-211)**:
   - An API 3 manifest declaring capability `usage` must add a `usage` section `{sourceKind, capabilities, minimumRefreshSeconds, configSchema?, serviceId?, summary?, experimental?, refreshOptions?, errorActions?, errorReasons?}`. Its contract, the methods `usage/read` and `usage/refresh`, the error mapping and the bundled `usage-quota` plugin belong to [usage-quota](../usage-quota/spec.md), section "Usage adapters as plugins (NEKODE-211)". The section without the capability, the capability without the section, or the section in an API 1 or 2 manifest is `Invalid`. Like `taskProgress` and `kanban`, it is owned by the domain service and not rendered in App settings > `Plugins`.
   - Packaged builds remove `NEKODE_USAGE_TEST_BASE_URL` from every plugin process environment; unpackaged builds pass it unchanged.
   - Legacy usage adapters in `<userData>/usage-adapters` no longer run; the migration notice of rule 6 stays.

### Host API version 4

API 4 inherits API 3 unchanged (manifest fields, headless domain plugins, `file` fields, line limits and cancellation) and adds the plugin-to-host notification `notification/show` with `{kind, message}` (NEKODE-248). Its contract belongs to [notifications](../notifications/spec.md), rules 14-18 and 20:

- `kind` is `info`, `success` or `error`. The host titles the notification with the manifest `name`, trims `message`, and cuts a message over 300 characters to 299 characters plus `…`.
- From an API 1, 2 or 3 plugin, or before `initialize` completes, it is a protocol error like any unknown plugin message. Missing or wrongly typed fields, an unknown `kind`, unknown fields and a message that is empty after trimming are protocol errors.
- UI and headless plugins can send it, and a plugin turned `Off` for the active project still delivers notifications.
- At most 5 notifications per plugin in any 10 s window; the excess is dropped without a protocol error, and the first drop in a window adds one `info` notice.
- Every exact occurrence of the plugin's decrypted `secret` config values (global and active-project overrides, at least 4 characters) is replaced with `***` before the notification is stored.
- Notifications stay in the session history after the plugin is disabled, removed or crashes.

### Host API version 5

API 5 inherits API 4 unchanged and adds AI runs (NEKODE-241). Their contract belongs to [AI profiles](../ai-profiles/spec.md), rules 15-21:

- **`aiProfile` config field.** Only in an API 5 manifest; in API 1-4 it is `Invalid` like any unknown type. At most one per manifest. It takes the common properties except `default` and `required` (both `Invalid`) and no type-specific ones; `projectOverridable` follows rule 5. Its value is a profile id (a non-empty string of at most 200 characters without NUL) or absent, which means `Use default`. App settings > `Plugins` and Project settings > `Plugins` render it as a select of the AI profiles with headless mode, with `Use default (<name or none>)` naming the inherited profile: `Use default (project default, else <app Default AI profile>)` in App settings, because the active project's Default AI profile wins at run time; the global field value, then the project's and the app Default AI profile in Project settings. Saving a value that names a missing profile or one without headless mode is a validation error on the field (rule 24). The effective value is sent to the plugin like any field.
- **References.** Deleting an AI profile or removing its headless mode while a plugin's global value or a project override of an existing project selects it is refused, naming `Plugin "<name>"` and, for an override, the project (AI profiles rule 18). Removing a project deletes its `project.plugins:<id>`; an override still left there for a removed project is ignored without being read. Unreadable global plugin settings or an unreadable override of an existing project fail the check instead of allowing the change.
- **`ai/run` request** `{prompt}` → `{text}`. `prompt` is non-empty text without NUL; other fields are invalid params (`-32602`). Main resolves the profile when the request arrives: the plugin's effective `aiProfile` value for the active project (rule 23), else the project's Default AI profile, else the app Default AI profile (AI profiles rule 15 from step 3), else the error `AI_NO_EFFECTIVE_PROFILE`. It re-reads the profile and runs the headless runner in the active project's environment, or locally in the home directory without an active project. The project is fixed when the run starts. `text` is the whole stdout unchanged.
- **Errors.** A failed run answers JSON-RPC error `-32002` with the readable message and `data.code`: the `AI_*` code of the typed headless error, or the NeKode error code of an SSH, WSL or settings failure; `data` holds only these fields: `code` (string, always), `exitCode` (JSON number, only with `AI_HEADLESS_EXIT` when the CLI exited with a non-zero code; absent when a signal stopped it, which `message` names) and `stderrTail` (string, the last at most 2048 bytes of stderr, only with `AI_HEADLESS_EXIT` and only when not blank). From an API 1-4 plugin, or an API 5 plugin without an `aiProfile` field, `ai/run` is answered with a JSON-RPC method-not-found error (`-32601`) like any unknown request; the plugin keeps running.
- **Concurrency and cancellation.** At most one `ai/run` per plugin; a second one while it runs is answered at once with `AI_PLUGIN_BUSY` and never queued. A cancelled run keeps the plugin's slot until it settles (its CLI is gone), also across a restart of the plugin, so a restarted plugin may get `AI_PLUGIN_BUSY` for up to a few seconds. The plugin cancels its run with notification `$/cancelRequest` `{id}` naming its `ai/run` request id; an unknown or finished id is ignored, and the run answers `AI_HEADLESS_CANCELLED`. In API 1-4, `$/cancelRequest` from a plugin stays an unknown notification (protocol error). Plugin exit, crash, stop, disable, `Restart` and app quit cancel the run; cancelling kills the CLI's process tree. The host's 60 s headless timeout bounds the run; `ai/run` has no separate host request deadline.
- A plugin turned `Off` for the active project can still call `ai/run`; `Off` only hides views (rule 23).

### Bundled Quick notes

The host provides the [Quick notes collection](../quick-notes/spec.md) popover and grants collection access only while the bundled plugin is running and enabled for the title bar. Main checks the renderer sender, running instance and action before forwarding it as `quickNotes/invoke`. Main supplies the storage directory only to the bundled process. In the title bar, the Quick notes window button has accessible name `"Open Quick notes"` with the plugin status in its tooltip and accessible description, for example `"Plugin status: Running"` (`settings-plugins.quick-notes-name`). Disabling Quick notes hides both the microphone and window buttons from the title bar, closes any open popover and cancels an in-progress Quick notes dictation, while leaving saved notes intact (`settings-plugins.quick-notes`). API 1 and 2 plugins continue to publish declarative views and receive their existing action payloads. A user override of the `quick-notes` id uses that same declarative API.

### Slots and display places

21. Each enabled plugin is shown in the slots chosen in its settings (`Display in`). The initial choice is `defaultSlots`. `Display in` offers the manifest `slots`; each change is saved at once (`saveSlots`) and moves the plugin without a restart. Rendering per slot:
    - `titleBar`: a no-drag trigger next to the usage toolbar, showing `summary` (or the plugin name without a summary). Activating it opens a popover dialog below the trigger with `notice`, `sections`, and a header showing `summary.short` (or the plugin status when absent). Escape, the close button, and outside click close it and return focus to the trigger (`plugin-docker.window`).
    - `rightPanel`: a collapsible section per plugin in the right panel, below the project files and expanded at first, capped at 60% of the panel height (`plugin-docker.right-panel`). It needs the three-column layout with the right panel open.
    - `leftNavigation`: a collapsible section above the left panel footer, collapsed at first to the plugin name and summary (`summary.short` when present), and capped at 40% of the panel height when expanded (`plugin-docker.left-panel`).
    - `tab`: an `Open <plugin name>` entry in the center tab area. It opens one tab per plugin with the sections. Plugin tabs belong to the selected project's tab strip like file tabs, so the entry needs a selected project. Plugin tabs close per project: a plugin tab in project P closes only when the plugin cannot run in P (invalid, incompatible or duplicate, or globally disabled without an `On` override in P), when the plugin is removed, or when it leaves the `tab` slot. Switching the active project closes no tab. An `Off` override in P keeps the plugin's tabs in P but hides them (rule 23); when the active tab of P is such a hidden plugin tab, the active tab falls back as if that tab were closed (the previously active tab when it is still open, otherwise the terminal-chat tab).

### Configuration and management

22. App settings get a `Plugins` page that lists every discovered plugin (`settings-plugins.row`) with:
    - name, version and source (`Bundled`, `User`, `Overrides bundled`),
    - status (`Disabled`, `Starting`, `Running`, `Error`, `Crashed`, `Invalid`, `Incompatible`, `Duplicate`),
    - an enable switch (`settings-plugins.enable`) and `Restart` (`settings-plugins.restart`),
    - an expandable panel (at most one row expanded at a time) with description, settings generated from `configSchema`, `Display in` (`settings-plugins.display`), the last error, and the stderr tail (`settings-plugins.output`, showing `None` when absent).

    When no plugins are found, the page shows `"No plugins found. Use Install plugin… to add one."` (`settings-plugins.empty`). Bundled and user plugins are globally disabled by default. NeKode uses the user's saved enablement choice when present. Disabling or removing a `usage` adapter keeps its last limits until the next refresh reports an error, and re-enabling it refreshes errored sources automatically (`settings-plugins.usage-adapter`).
23. A `projectScoped` plugin gets a `Plugins` page in Project settings; without such a plugin the tab is absent (`project-plugins.visible`). For each plugin it offers enablement `Inherit`, `On` or `Off`, and overrides of `projectOverridable` fields (`project-plugins.override`). A cleared override inherits the global value. The active project is the project selected in the left navigation; the renderer reports it to main after its startup restore settles (success or failure), and main applies every report, `null` included. Until then main uses the stored selection. The effective configuration is the global configuration merged with the active project's overrides. A change of the active project sends `config/changed` when the effective configuration changes. Enablement `Off` for the active project hides the plugin's views while that project is active (`project-plugins.off`); `On` or `Inherit` shows them again (`project-plugins.on`). The process keeps running. Enablement `On` runs a globally disabled plugin while that project is active, and stops it again when another project without `On` becomes active (`project-plugins.app-off` declined by maintainer decision 2026-12-29). Saving invalid project overrides shows an error on every invalid field, moves focus to the first invalid field, and saves nothing (`project-plugins.invalid`).
24. Settings are saved only after validation against `configSchema` (`settings-plugins.save`, `project-plugins.invalid`). Every invalid field receives its own validation message on that field, focus moves to the first invalid field, and the previous values stay unchanged. On a valid save, the form shows `Saved` and applies the new settings. Fields that the manifest no longer declares are dropped on the next save. Secrets are encrypted with `safeStorage`, are never sent back to the renderer (only `set` or `not set` is shown, `settings-plugins.secret`), and are sent decrypted only to the plugin process.
25. `Install plugin…` opens a folder picker in main (`settings-plugins.install`):
    - The chosen folder must contain a valid `plugin.json` and lie outside `<userData>/plugins`. Validation errors are shown, and nothing is copied.
    - A trust confirmation names the plugin, says it runs with the user's permissions, and starts with focus on `Cancel`. If a user plugin with that id exists, the same dialog says that it replaces that plugin, and confirming it is the replace confirmation. If a bundled plugin has that id, the dialog says the new plugin overrides it.
    - After confirmation, main validates the folder again and copies it to `<userData>/plugins/<id>` through a staging directory, so a failed copy leaves no partial plugin. Symlinks inside the folder are copied as they are, so relative links stay relative. Replacing stops the old process first, moves the old folder aside and deletes it only after the new folder is in place; a failure restores the old folder. Replacing keeps the stored global settings (`Display in` and configuration).
    - The new plugin appears disabled: install and replace set its global enablement off and delete its project overrides in every project, so no project `On` starts the new code before the user enables it.
    - Install and replace save the global settings and clear the project overrides in one transaction. If the save fails, NeKode rolls back the transaction and the folder change, and shows the error. A restored plugin starts again when enabled.
    - Install and replace record the selected canonical source folder in the plugin's stored settings as its local update source.
26. `Remove` exists only for user plugins (`settings-plugins.remove`). Its confirmation starts with focus on `Cancel`. After confirmation, NeKode stops the process, moves the plugin directory aside to a dot folder in `<userData>/plugins` (never discovered), deletes its stored settings and project overrides in one transaction (`project-plugins.removed`), then deletes the moved folder; a failure to delete the moved folder is only logged. If the directory cannot be moved aside or the settings transaction fails, NeKode keeps the settings, restores the directory if moved, shows the error, and starts the plugin again when enabled. A removed user plugin that was overriding a bundled one makes the bundled plugin visible again with its own stored settings. `Reload plugins` rescans both directories, stops plugins that disappeared, and starts newly found enabled ones.
26a. Local update check applies to every valid non-bundled plugin with a recorded source folder. NeKode compares only the installed manifest `version` with the `version` in `<sourceDir>/plugin.json`; file contents are never compared. Higher numeric major.minor.patch means the source version is newer; a suffix does not make a version newer (the same ordering as the application updater). The local check reads only the recorded local folder: it makes no network request and never runs code from the source folder.
26b. The check reports one status per non-bundled plugin:
    - `not-recorded`: the plugin has no recorded source folder (for example a plugin installed before this field existed, or a hand-added folder).
    - `up-to-date`: the source manifest is valid, has the same plugin id, and its version equals the installed version.
    - `available`: the source manifest is valid, has the same plugin id, and its version is newer than the installed version.
    - `source-older`: the source manifest is valid, has the same plugin id, and its version is lower than the installed version.
    - `source-missing`: the recorded folder is absent or is not a directory.
    - `source-invalid`: `plugin.json` is missing or invalid in the recorded folder, or declares a different plugin id.

    The reported source fields are the recorded folder path, the source version when readable, and a readable error for `source-invalid`. A check failure never changes the installed plugin or its running process.
26c. The Plugins page shows `Update available` with the source version for an `available` plugin, and the expanded panel shows the update status, source folder and, for `available`, an `Update` action (`settings-plugins.update`). `Check for updates` re-evaluates the recorded source folders and pushes the refreshed plugin list. Selecting `Update` opens a trust confirmation starting with focus on `Cancel`, naming the installed version, source version, source folder and the fact that the new code runs with the user's permissions. On confirmation, main validates the source again (folder, plugin id and previewed version) and replaces the installed folder atomically using the same staging and backup path as `Install plugin…`. A source change after the preview rejects with a conflict and changes nothing. A confirmed update preserves the plugin's stored global settings, project overrides and enablement, including `Display in` and configuration secrets; a plugin that was enabled restarts with the new code. A failed copy or settings save restores the previous folder and settings and starts the previous plugin again when enabled. Manual `Install plugin…` replacement keeps rule 25 behavior (disabled, project overrides cleared).
26d. The renderer never supplies or edits a source folder path. Installation records the folder chosen through the native picker; updates use only that stored path. The local source folder is read-only provenance and is never executed in place.
27. `environment` field options:
    - On Linux: only `local` (label `This computer`).
    - On Windows: `local` (label `Windows`) plus `wsl:<distribution>` for each installed distribution (label `WSL: <distribution>`), listed asynchronously with a deadline.

    A stored distribution that no longer exists stays selected, is marked `Not installed`, and makes `host/exec` fail visibly.

### Bundled Docker plugin

28. `plugins/docker`, id `docker`, name `Docker`, `apiVersion` 1, slots: `titleBar`, `rightPanel` and `leftNavigation` (no `tab`), `defaultSlots: ["titleBar"]`, not `projectScoped`. Source is TypeScript compiled to one `.cjs` file. `invocation` is `node` with that file.
29. Settings:
    - `source`: `environment`, default `local`.
    - `refreshSeconds`: `number`, 2-300, default 5.
    - `filter`: `text`, optional, at most 200 characters.
    - `context`: `text`, optional, a Docker context name.
    - `host`: `text`, optional, a Docker host URL.

    Setting both `context` and `host` is a configuration error shown in plugin status (`Error`): the plugin publishes summary `Docker unavailable` (`short: "Unavailable"`, `tone: "error"`), notice `"Set either Docker context or Docker host, not both."` (`tone: "error"`), no sections, and `emptyText: "Change it in App Settings, Plugins."`. In App settings > `Plugins`, saving settings while the plugin reports `Error` shows `Saved.` followed by the plugin's error text next to `Save settings` (`plugin-docker.conflict`). No containers are read until the user fixes it.
30. Reading:
    - Every `refreshSeconds` while visible, the plugin runs through `host/exec` in `source`: `docker [--context X | --host Y] ps --all --no-trunc --format <template>`. The template writes one JSON object per container with its ID, names, image, state, status, ports and the `com.docker.compose.project` label as its own field (`{{json (.Label "com.docker.compose.project")}}`), because the `Labels` string joins labels with commas and label values can contain commas.
    - It does not start a new read while one is running.
    - When hidden, it stops reading. When visible again, it reads at once.
31. Display:
    - Containers are grouped by the label `com.docker.compose.project`. Containers without it go to a section titled `Standalone`, listed last. Groups sort by name (`plugin-docker.groups`).
    - Each item shows:
      - title: the container name,
      - subtitle: the image and the Docker status text,
      - status: the state label, with tone `ok` for running and healthy, `warning` for restarting, paused or unhealthy (`plugin-docker.warning`), and `neutral` otherwise,
      - badges: published host ports (`plugin-docker.ports`).
    - Each published TCP port gets a badge `<port>` linking to `http://localhost:<port>`. Duplicate IPv4 and IPv6 bindings show once.
    - `filter` keeps containers whose name, image or compose project contains the text, ignoring case; when none match, `emptyText` is `No containers match the filter.` (`plugin-docker.filter`).
    - `summary` is `Docker <running>/<total>` over the filtered containers (`short: "<running>/<total> running"`), with tone `warning` and `tooltip: "<unhealthy> unhealthy"` when at least one container is unhealthy (`plugin-docker.unhealthy`), otherwise `tone: "ok"` when all are running and `neutral` otherwise (`plugin-docker.chip`). With no containers it is `Docker 0` (`short: "0 containers"`, `emptyText: "No containers."`, `plugin-docker.empty`).
32. Actions:
    - Items get `Start` when not running, and `Stop` and `Restart` when running (`plugin-docker.actions`).
    - A compose section gets `Start all`, `Stop all` and `Restart all`, applied to the section's filtered containers with `docker start|stop|restart <ids...>`; `Standalone` has no group actions (`plugin-docker.group-actions`).
    - No confirmation.
    - A successful action triggers an immediate read.
    - A failed action returns the Docker error text, shortened to 200 characters.
33. Unavailable states:
    - When the Docker CLI is not found, the daemon is not reachable, or access is denied, the plugin publishes summary `Docker unavailable` (`short: "Unavailable"`, `tone: "neutral"`), a `notice` with the reason (`Docker CLI not found`, `Docker daemon is not running`, or `Permission denied for the Docker socket`), no sections, and `emptyText` with an actionable sentence on what to do (`Install Docker or add it to PATH. The list loads by itself.`, `Start Docker. The list loads by itself.`, or `Add your user to the docker group and sign in again.`) (`plugin-docker.unavailable`).
    - Any other failure keeps the last list and shows a `warning` notice `Last refresh failed: <reason>` (`plugin-docker.stale`).

## Business rules

- The plugin host never runs a plugin whose manifest is invalid, incompatible or duplicated.
- Protocol, view and configuration validation happens in main. The renderer receives only validated views and validated status.
- An action reaches a plugin only if its id and target exist in the plugin's current view.
- A timeout is a failure, never a success and never an implicit retry. In-flight state is cleared after success, failure, timeout or plugin exit.
- A plugin exit fails all of its pending requests and `host/exec` calls and kills their process trees.

## Authorization

The renderer reaches plugin features only through typed IPC with the existing trusted-sender validation. User plugins are trusted code, installed by explicit user action with a trust confirmation. NeKode adds no further authorization.

## Data / API

- Persistence in `app_state`:
  - `plugins.state`: JSON `{[key]: {enabled, slots, config, sourceDir?}}` with encrypted secret values. An API 5 `aiProfile` value is stored as the profile id string; `Use default` is the absent key. The key is the plugin id for a bundled plugin and `user:<pluginId>` for a user plugin, so a user plugin that overrides a bundled one keeps its settings apart (rule 26). `sourceDir` is the canonical local folder recorded by install or update for rules 26a-26d.
  - `project.plugins:<projectId>`: JSON `{[key]: {enabled: "inherit"|"on"|"off", config}}` with encrypted secret values, keyed like `plugins.state` (plugin id for a bundled plugin, `user:<pluginId>` for a user plugin). An entry that inherits enablement and has no overrides is deleted, and so is an empty project key.
  - Both keys are blocked from the generic state IPC, like the existing secret keys.
- IPC domain `plugins`:
  - `list`.
  - `setEnabled`, `restart`, `saveConfig`, `saveSlots`.
  - `setActiveProject` (the selected project id or null), `projectOverrides` (read one project's overrides), `saveProjectOverrides`.
  - `invokeAction`, `openLink`, `pickFile`, `legacyAdapters`.
  - `install` (folder picker and validation in main; returns a preview with a one-time token, never takes a path from the renderer), `confirmInstall` (token), `remove`, `reload`.
  - `checkUpdates`, `prepareUpdate` (plugin id; validates the recorded source and returns a one-time update token preview) and `confirmUpdate` (token). `PluginInfo.update` carries the local update status of rules 26a-26d.
  - `environmentOptions`.
  - Push event `plugins:changed` with plugin status, views and each `projectScoped` plugin's per-project `On` and `Off` overrides (for rule 21 tab closing), broadcast to trusted windows like `taskProgressChanged`.
- Main-process API for host API 5: `PluginService` takes `ai` (`profileProblem`, `defaultProfileId`, `run`) and `projectName`, and exposes `aiProfileReferences(profileId, channel)`, which `AiSelectionService.addReferenceSource` registers for AI profiles rule 18. Constants `PLUGIN_AI_RUN_METHOD` and `PLUGIN_AI_RUN_ERROR_CODE` live in `src/shared/contracts/plugins-contract.ts`; `AI_HEADLESS_ERROR.pluginBusy` names the busy error.
- Packaging: `electron-builder.yml` copies each bundled plugin directory (only its manifest and built file) to `plugins/<name>`, kept in sync with the bundled list in code. The RunAsNode fuse stays enabled.
- The protocol and view schema are documented for authors in `docs/features/plugin-system/authoring.md`. An unshipped example plugin under `plugins/example` (API 5) exercises every field type, every slot, `projectScoped` overrides, actions, `host/exec`, `notification/show`, and an `ai/run` with cancellation from its `Ask AI` action.

## Edge cases

- A plugin writes non-JSON to stdout: protocol error, crash handling.
- A plugin never answers `shutdown`: killed after the grace period. App quit does not wait longer than the shutdown budget.
- A plugin sends `view/update` before `initialize` completes: protocol error.
- The plugin directory is deleted while the plugin runs: the process keeps running until stop, and `Reload plugins` removes the plugin.
- A WSL distribution starts cold: `host/exec` deadlines include WSL start time. The Docker plugin shows `Last refresh failed: timeout` and tries again on the next interval.
- Docker reports a container without ports or names: the item has no badges, and the title falls back to the short container id.
- Both a user and a bundled `docker` exist: NeKode lists the user plugin and hides the bundled one.

## Errors

Every failure appears in plugin status or next to the affected control, with a readable message. There are no silent fallbacks. Main logs process, protocol and validation failures with the plugin id. Plugin stderr goes to status details as plugin output, never into IPC error messages.

## Acceptance criteria

1. The bundled Docker plugin starts disabled. After enabling it with Docker running locally on Linux, the title bar shows `Docker <running>/<total>`. The popover lists containers grouped by compose project, with state and port links. A port link opens the browser.
2. `Stop`, `Start` and `Restart` on a container, and `Stop all` on a compose group, change the container state without a confirmation, and the list updates within one refresh interval.
3. With the Docker daemon stopped, the title bar shows `Docker unavailable` with the reason, and NeKode stays responsive. Starting the daemon restores the list without restarting NeKode.
4. On Windows, `source` lists `Windows` and each installed WSL distribution. Choosing a distribution with Docker shows its containers.
5. Disabling Docker in `Plugins` stops its process (verified by process listing) and removes its title-bar item. Enabling it brings it back.
6. Changing `Display in` moves the Docker plugin between title bar, right panel and left navigation without restart.
7. A plugin that crashes on start is restarted with backoff. After 5 crashes it shows `Crashed`, and `Restart` starts it again.
8. A manifest with an unsupported `apiVersion` 6 shows `Incompatible` with the required version and never starts.
9. Installing the example plugin from a folder copies it to `<userData>/plugins/example`, shows it disabled, and after enabling it shows its views. Removing it deletes the directory and its settings.
10. Project override `Off` for a `projectScoped` plugin hides its views while that project is active.
11. App quit stops every plugin process, and no plugin process remains afterwards.
12. An API 3 headless domain plugin (`capabilities: ["task-progress"]`, `slots: []`) is discovered, starts, answers domain JSON-RPC requests up to 10 MiB, honors `AbortSignal` cancellation via `$/cancelRequest`, hides `Display in` in settings, and rejects `view/update` as a protocol error, without regressing API 1 (`docker`) or API 2 (`quick-notes`) plugins.
13. An API 3 `file` config field validates paths, saves and restores values, and renders a path input with `Browse…` in App and Project settings.
14. A legacy user adapter (`usage-adapter.json` or `adapter.json`) placed in `<userData>/plugins/<dir>`, selected in `Install plugin…`, or present in `<userData>/{usage,kanban,task-progress}-adapters` surfaces an explicit migration notice naming the legacy manifest and pointing to the plugin migration path.
15. Installing a user plugin records its source folder; bumping only the source `plugin.json` `version` makes `Check for updates` and the next Plugins list show `Update available` with the source version. A changed source file without a version bump stays `Up to date`. Confirming `Update` replaces the code while keeping stored settings, project overrides and enabled state, and a stale preview or failed copy leaves the previous plugin intact.

## Required tests

- Manifest parser: every field and type (including API 3 `capabilities`, headless empty `slots`, and `file` config field; API 1/2 rejection of API 3 fields; API 4 accepted with the API 3 fields; API 5 `aiProfile` accepted once, rejected in API 1-4, twice, with `default` or `required`), `apiVersion` handling, unknown fields, duplicates, user-over-bundled replacement, legacy adapter detection in `<userData>/plugins` and `<userData>/{usage,kanban,task-progress}-adapters`.
- Shared process-tree kill (`src/main/services/process-tree.test.ts`): Windows `taskkill` spawn/error/unref and exited-child guard, POSIX post-exit group kill, `ESRCH`, and `EPERM` fallback.
- Plugin host with fake child processes and virtual timers: initialize deadline, request deadlines, protocol errors, 1 MiB UI vs 10 MiB domain line limit, per-request `AbortSignal` cancellation and `$/cancelRequest` notification, `invokeDomain` (including awaiting in-flight initialize and preserving `PluginRpcError`), headless `view/update` rejection, API 4 `notification/show` (delivery, protocol errors for API 1-3 and bad payloads, secret redaction, rate limit), API 5 `ai/run` (resolution order with project override and defaults, project fixed at start, typed error mapping, `-32601` for API 1-4 and without the field, invalid params, busy, `$/cancelRequest`, cancellation on exit, disable and quit), `aiProfile` save validation and rule 18 references, crash backoff and `Crashed` threshold, counter reset, shutdown grace and kill, pending-request failure on exit.
- `host/exec`: local and WSL argv construction, caps, timeout kill, concurrency limit, unsupported environment.
- View validation: limits, ids, tones, href schemes, rejection keeps the last view.
- Action routing: unknown action or target rejected in main, busy state cleared on success, error, timeout and exit.
- Settings: validation, secret encryption and masking, dropped fields, project override merge, `config/changed` on project switch.
- Install, remove and reload with temporary directories, including replacement and override of a bundled plugin.
- Local update checks and update flow with temporary source folders: recorded `sourceDir`, version-only comparison (changed files without a version bump remain up to date), all update statuses, `checkUpdates`, preview/confirm update preserving settings/overrides/enablement, stale preview conflict, source id mismatch and failure rollback.
- Renderer: each slot renders a view and invokes actions; the Plugins settings page shows statuses, update status/source path, the Check for updates action and the trust-confirmed update flow, the generated form and its validation errors, and the API 5 `aiProfile` select with `Use default (...)` in App and Project settings.
- Docker plugin: `docker ps` JSON parsing, grouping, port parsing and deduplication, filter, summary, unavailable reasons, actions, pause while hidden, configuration error for `context` with `host`.
- One real smoke run of NeKode with the bundled Docker plugin against a real Docker daemon on Linux, with evidence recorded in the task record.

## Relevant SDD / ADR

- Architecture decision above (2026-12-01).
- [main-service-resilience](../main-service-resilience/spec.md): deadlines, kill and settle rules.
- [project-environment-adapters](../../architecture/project-environment-adapters.md): WSL command conventions. Its plugin-registry deferral is superseded for plugins only.
- Existing adapter hosts reused as conventions: [usage-quota](../usage-quota/spec.md), [task-progress-adapters](../task-progress-adapters/spec.md), [kanban-adapter-interface](../kanban-adapter-interface/spec.md).
