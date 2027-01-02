# Kanban adapter interface: plugin discovery, project binding, normalized board data

Status: Delivered (adapter-backed board with Start, Resume via reusable Resume templates [NEKODE-142], New task, and item review); drag-and-drop and the UX-UI 26-30 visual design remain later work.
NEKODE-142 amendment below: specification and three-stage plan approved by the user on 2026-10-29; Stage 3 completed. Legacy handoff directory setting and old handoff matcher decommissioned.
Path: `docs/features/kanban-adapter-interface/spec.md`.

This file is the behavioral contract for a feature. Agents implement from it. Do not put execution progress, file checklists, or architecture history here.

## Rodzaj manifestu i stały katalog adapterów (NEKODE-132, decyzja użytkownika 2026-10-24)

Adapter zadań ma `adapter.json` bez pola `kind`. Manifest z polem `kind` (na przykład `"kind": "task-progress"`) należy do innej rodziny adapterów: wykrywanie adapterów zadań pomija go z ostrzeżeniem w logu main i nie pokazuje go na liście `Adapter`. Pozostałe poprawne adaptery zadań są nadal wykrywane.

Adaptery zadań są wykrywane tylko w stałym katalogu `<userData>/kanban-adapters`. Nie ma ustawienia ani nadpisania katalogu: klucz app_state `kanban.adaptersDir` nie jest czytany ani zapisywany, a sekcja `Tasks` w Project Settings nie pokazuje katalogu ani przycisku `Browse...`. Pusty stan listy podaje folder instalacji (`kanban-adapters` w katalogu danych aplikacji NeKode). Ta poprawka zastępuje wcześniejsze zachowanie nadpisania z Behaviour 1, 12 i AC13.

## Kanban adapters as plugins (NEKODE-210)

Maintainer decisions of 2026-12-08. This section replaces the one-process-per-request host: Behaviour 1-3, 5 and 12, the manifest-kind and fixed-directory section above (NEKODE-132), the non-goals "Long-lived adapter daemons" and "Bundling adapters with the app", the Authorization sentence about the adapters directory, and the adapter-host and manifest items of Required tests. Behaviour 4 (actions and params), 6-11, 13-14, the Business rules (except protocol version and spawning), the normalized shapes, the storage keys, the IPC channels and every amendment below stay in force.

### Goal and scope

Kanban sources run on the [plugin system](../plugin-system/spec.md) (host API 3, rule 8), like the task-progress domain (NEKODE-209). The Plane adapter becomes the bundled `plane` plugin, the first bundled plugin written in Python. The built-in `local-file` source does not change. The board, the review, Start, Resume, New task, the settings form, secret handling and the stored binding keep their behaviour.

### Behaviour

1. A Kanban source is a plugin whose `plugin.json` has `apiVersion: 3` and `capabilities` containing `kanban`, with an optional section `kanban: { configSchema?, agentSkill?, requiresProjectDirectory? }`. `configSchema` fields follow Behaviour 2 (`key`, `label`, `type` from `string | secret | select | boolean`, `required?`, `options?` only for `select`, `default?` of the field's type, unique keys). `agentSkill` and `requiresProjectDirectory` keep the rules of Behaviour 2 (NEKODE-169, NEKODE-198), with the path relative to the plugin directory. `configSchema` defaults to `[]`. A `kanban` section without the capability, an unknown key in the section or in a field, or an invalid field gives the plugin status `Invalid` with a message naming the field. The section is per-project configuration owned by the Kanban service: it is not rendered in App settings > `Plugins` and is not merged with plugin `configSchema` or project overrides.
2. `kanban:adaptersList` returns, on every call, `local-file` first, then the plugins with status `ok` in plugin discovery that declare `kanban` (`PluginService.listByCapability("kanban")`), bundled before user, each group by name. A plugin with id `local-file` is skipped with a main-log warning. Each entry adds `enabled` and `running` from the plugin system and `bundled: true` for a bundled plugin. Invalid or incompatible plugins that declare `kanban` and legacy adapters in `<userData>/kanban-adapters` are logged in main; the legacy notices stay visible in App settings > `Plugins` (plugin-system rule 6).
3. The Tasks section lists a disabled plugin with the suffix ` (disabled)` and the hint `Enable it in Settings > Plugins.` under the select while it is selected. It can be selected and saved.
4. Invocation: NeKode sends one JSON-RPC request to the running plugin through `invokeDomain`, method `kanban/<action>` for each action of Behaviour 4 (`kanban/test`, `kanban/listStates`, `kanban/listItems`, `kanban/getItem`, `kanban/createItem`, `kanban/updateItem`, `kanban/listComments`). Params are `{ config, project: { root }, params }` with the values of Behaviour 3 and 6: `config` carries all stored values, secrets decrypted, or the unsaved values of Test connection. The result is the former `data` and goes through the same normalization (Business rules). Config values never go to argv or environment variables.
5. The plugin must be enabled and running. A disabled plugin fails with `validation` and the message `Kanban plugin "<name>" is disabled. Enable it in Settings > Plugins.`, without a request. An enabled plugin that is not running (`Error`, `Crashed`, failed start) fails with `conflict` naming the plugin and its status. A starting plugin is awaited inside the request deadline. The Kanban service never starts a plugin.
6. The request deadline is 30 s. A missed deadline fails with `timeout` naming the plugin id and the action, and sends `$/cancelRequest`. The plugin process keeps running. A plugin must answer concurrent requests: `listBoard` sends `kanban/listStates` and `kanban/listItems` at the same time.
7. Errors: a JSON-RPC error whose `data.code` is `auth | network | notFound | config | internal | rate_limited` surfaces with that code and the error `message`. See [Plane rate limits during task launch](#plane-rate-limits-during-task-launch) for the optional reset timestamp. Any other error object with a `message` surfaces as `internal`. Method not found (`-32601`), a result that fails normalization, or a process that exits or breaks the protocol during the request gives `protocol`. Every message names the plugin id and the action. stderr is plugin output in the plugin status, never part of an error message.
8. A binding whose id names no discovered `kanban` plugin fails with `not_found` and the message `Kanban plugin "<id>" is not installed.`. When `<userData>/kanban-adapters` holds a legacy adapter with that id, the message adds the migration notice. The settings section still marks the stored adapter `(missing)` (Edge cases).
9. Legacy one-shot adapters in `<userData>/kanban-adapters` no longer run. NeKode never executes their `invocation`.
10. An SSH project bound to a plugin whose `kanban` section declares `requiresProjectDirectory: true` fails with `unsupported` before any request (NEKODE-198 text unchanged).

### Bundled Plane plugin

11. `plugins/plane`: id `plane` and name `Plane (CE)` (the legacy id and name, so stored bindings and values resolve without migration), `apiVersion` 3, `capabilities: ["kanban"]`, `slots: []`, empty plugin `configSchema`, not `projectScoped`. `invocation` is `{ "command": "python", "args": ["plane_adapter.py"] }`. The `kanban.configSchema` keeps the four `PLANE_*` fields of the current manifest with their labels, types, `required` flags and the `PLANE_BASE_URL` default.
12. Like every domain plugin it is disabled by default. Enabling it starts `python` from `PATH`. Python 3.11 or newer is needed only then. A missing interpreter is a failed start shown in the plugin status, and Kanban requests get the error of rule 5.
13. The adapter is one long-lived process speaking JSON-RPC 2.0, one message per line, UTF-8 on stdin and stdout. It answers `initialize` with `apiVersion: 3`, handles `initialized`, `config/changed`, `visibility/changed`, `shutdown` and `exit`, runs Kanban requests concurrently, and ignores or honours `$/cancelRequest` without exiting. Plane REST behaviour (state groups, alias resolution, priority mapping, `html_to_plain_text`, `text_to_html`, comments, error codes) does not change.
14. A user plugin with id `plane` overrides the bundled one (plugin-system rule 2).
15. Packaging copies `plugins/plane/plugin.json` and `plugins/plane/plane_adapter.py` to `<resources>/plugins/plane`; the bundled list in code names `plane`. `adapters/plane` is removed from the repository; its README and Python tests move to `plugins/plane`.

### Contracts that must not change

- IPC channel names and payloads of the `kanban` domain, except the added `enabled`, `running` and `bundled` fields of `KanbanAdapterInfo`.
- `app_state` keys `project.kanbanAdapter:<projectId>` and `project.kanbanConfig:<projectId>`, secret encryption and masking, keep-secret and clear-on-empty rules.
- Normalized `KanbanState`, `WorkItem` and `KanbanComment` shapes and their protocol violations.
- The `local-file` source, its revision rules, and `kanban:bindLocalFile`.
- `Teach agents` preview and skill text, sourced from the plugin's `kanban.agentSkill`.

### Acceptance criteria

1. With the bundled `Plane (CE)` plugin enabled and Python on `PATH`, a project bound to `plane` before the update shows its board, saves Status, Priority, title and description, creates an item and shows comments, without re-entering settings.
2. With the plugin disabled, the board and Test connection show `Kanban plugin "Plane (CE)" is disabled. Enable it in Settings > Plugins.` and no Python process runs.
3. The Tasks section lists `Plane (CE) · plane (disabled)` while the plugin is disabled and shows the hint under the select.
4. A fixture plugin that returns an item outside the `stateGroup` enum gives `protocol`; one that answers past 30 s gives `timeout` and receives `$/cancelRequest`; one that returns `data.code: "auth"` gives `auth` with its message.
5. A legacy adapter in `<userData>/kanban-adapters` is not executed, and a binding to its id fails with `not_found` carrying the migration notice.
6. The packaged app contains `plugins/plane/plugin.json` and `plane_adapter.py`, and no `adapters/plane`.

### Required verification

- Manifest parser: the `kanban` section, its field rules, `agentSkill` and `requiresProjectDirectory`, rejection without the capability and in API 1 and 2.
- Kanban plugin client with a fake plugin host: method names and params, disabled, not running, starting, timeout with cancellation, error mapping, normalization failures, missing plugin with and without a legacy notice.
- `KanbanService`: list order and fields, reserved `local-file` id, SSH `requiresProjectDirectory`, Test with unsaved values, skill preview from the plugin directory; existing service tests keep passing on the plugin client.
- One real-process test that starts `plugins/plane/plane_adapter.py` through the plugin host and checks `initialize`, a concurrent pair of requests answered by id, an error with `data.code`, and `shutdown`, without network.
- Python unit tests under `plugins/plane` (moved), run by `test:adapters`.
- Renderer: the ` (disabled)` suffix and hint in `KanbanSettings`.
- Manual check against the maintainer's Plane instance in the running app, recorded in the task record.

## Filtrowanie tytułów (NEKODE-117, decyzja użytkownika 2026-10-23)

Pole `Search titles` filtruje lokalnie wszystkie pozycje już pobrane dla aktywnego projektu, także poza obszarem przewijania i w zwiniętych grupach. Wyniki zmieniają się od pierwszego znaku, bez Entera, debounce ani dodatkowych wywołań IPC/API. Dopasowanie sprawdza dosłowny fragment tytułu bez rozróżniania wielkości liter, po usunięciu skrajnych spacji zapytania. Ref i opis nie uczestniczą w dopasowaniu.

Filtr zawsze korzysta z pełnego aktualnego zbioru. Zachowuje sortowanie i kolejność grup statusów. Niepuste zapytanie ukrywa grupy bez dopasowań; grupy z wynikami są rozwinięte i mają licznik pasujących pozycji. Podczas filtrowania ich zwijanie jest nieaktywne. Wyczyszczenie przywraca poprzednie zwinięcia i wszystkie pozycje, bez zmiany zapisanych preferencji. Zapytanie złożone wyłącznie ze spacji działa jak puste.

Brak dopasowań pokazuje `No matching tasks. Clear the search to see all tasks.`, niezależnie od stanu pustej tablicy. Przycisk `Clear search` czyści tekst i przenosi fokus do pola; Escape w polu także czyści zapytanie. Podczas podglądu zadania pole w pasku aplikacji jest nieaktywne.

Zapytanie pozostaje w pamięci sesji Kanban projektu podczas odświeżenia, podglądu zadania i zmiany aktywnego widoku. Projekty mają niezależne zapytania; aplikacja nie zapisuje ich trwale. Odświeżenie, utworzenie i aktualizacja zadania stosują filtr do nowych danych.

Weryfikacja obejmuje pierwszy znak, fragment tytułu i wielkość liter, pominięcie refu i opisu, czyszczenie, brak wyników, sortowanie, przywracanie zwinięć, podgląd i zmiany danych, izolację sesji projektów oraz zbiór kilkuset pozycji bez dodatkowych żądań.

## Goal

Let NeKode read and change work items from an external Kanban backend (Plane today, others later) through user-provided adapter plugins, without building any backend knowledge into the application. The user drops adapters into one directory, binds one adapter per project in Project Settings, fills the adapter's declared config fields, and the application talks to that backend only through a versioned process protocol. This feature also ships the first real Kanban surface, reached from a `Kanban` tile under the project's name in the left navigation and a `Kanban` tab in the top tab strip. The tab is unstyled beyond the basics: a grouped list, separate slug and title columns, a hover underline on the slug, the title, enabled Start, and shown Resume as the only click targets, the priority, Start and Resume, a New task form, an item review with Status and Priority plus the full title and description, and a refresh icon on the header's right side. In the review, Status and Priority save, Edit changes the title and description as plain text ("Kanban title and description edit amendment (NEKODE-196)"), and the ref, title, and description can be selected and copied. The editing rules are in "Kanban item editing amendment (user decision 2026-10-11)" and "Kanban row and review amendment (user decision 2026-10-12)". Drag-and-drop and the visual design in UX-UI §26-30 remain later work.

## Related requirements

- UX-UI §26–30 (Kanban as a primary product surface, post-MVP) — this spec is its data layer.
- requirements.md §3 keeps functional Kanban out of MVP; this feature is the post-MVP integration groundwork (user decision 2026-10-04).
- First adapter target: Plane CE REST API. State groups and aliases are defined explicitly in Behaviour and Business rules below.

## Scope

- Shared: typed IPC contract additions (`kanban` namespace), normalized domain types (`KanbanState`, `WorkItem`, config-field types), `APP_STATE_KEY` entries and per-project key helpers.
- Main: adapter discovery (manifest scan), adapter host (spawn + stdio JSON protocol + timeout + kill), `KanbanService` facade behind IPC, per-project config persistence and cleanup on `projects:remove`.
- Renderer: Project Settings "Kanban" section — adapter select, dynamic config form driven by the adapter manifest (secret masking), Test connection. The adapters directory is fixed and not shown (NEKODE-132).
- Board surface: a `Kanban` tile in the left navigation directly under the name of a project that has a stored Kanban binding, plus a `Kanban` tab in the top tab strip beside the chat and file tabs, both opening the board in that project's center surface. `kanban:listBoard` renders as a grouped list under the state names. The refresh control is an icon on the header's right side, with an accessible name. Each item shows its slug and title in separate columns, plus its priority. Hover underlines the slug, the title, enabled Start, and shown Resume, and only those handle a click. Opening the slug or the title shows a review: Status and Priority save, Edit changes the title and description as plain text ("Kanban title and description edit amendment (NEKODE-196)"), and the ref, title, and description can be selected and copied. `New task` is in the header when the review is closed. The editing rules are in "Kanban item editing amendment (user decision 2026-10-11)" and "Kanban row and review amendment (user decision 2026-10-12)". No styling beyond minimal layout. No separate center-surface `Files | Kanban` view-switch strip is added.
- Reference adapter (Python, outside the app contract): a Plane adapter implementing protocol v1 against the Plane REST API, with the state groups, alias resolution, and `PLANE_*` configuration fields documented in the public adapter guide.

## Non-goals

- Drag-and-drop and the visual design in UX-UI §26-30. The review changes status and priority, and `New task` creates an item, as specified in the 2026-10-11 and 2026-10-12 editing amendments. Edit in the review changes the title and description, as specified in "Kanban title and description edit amendment (NEKODE-196)"; rich-text editing is out of scope.
- A separate center-surface `Files | Kanban` view-switch strip: the board is a `Kanban` tab in the existing top tab strip (beside the chat and file tabs) and a tile in the left navigation; no second, project-view tab pair is added.
- The full tabbed Project Settings rebuild: in this feature the Kanban settings render as their own tab/section inside the existing Project Settings dialog without reworking the dialog's other sections.
- Two-way automatic synchronization with a NeKode Task entity.
- Long-lived adapter daemons: every invocation is one process.
- Plugin signing, marketplace, or sandboxing beyond directory discovery and manifest validation.
- Bundling adapters with the app; adapters are always user-installed files.
- More than one bound adapter per project.
- Reading or writing the harness `.agents/.env` or project profile in NeKode core: NeKode stores per-project config for sources that declare fields. The Agent Harness Kanban amendment below is the explicit exception at the plugin boundary: that external plugin, not NeKode core, reads those project files.

## Behaviour

1. Discovery: main scans the fixed adapters directory `<userData>/kanban-adapters` (no override, NEKODE-132) one level deep. A subdirectory containing a valid `adapter.json` without a `kind` field is an adapter; a manifest with `kind` belongs to another adapter family and is skipped with a logged warning; discovery happens on every `kanban:adaptersList` call, so adapters added while the app runs appear at the next settings open without restart. Invalid or missing manifests are skipped with a logged warning naming the path; remaining valid adapters are still listed. Duplicate adapter ids: the first in lexicographic directory-name order wins, later duplicates are skipped with a warning naming the skipped directory.
2. Manifest (`adapter.json`): `{ id, name, protocolVersion, invocation: { command, args? }, configSchema: [ { key, label, type, required?, options?, default? } ] }` where `type` is `string | secret | select | boolean`; `options` applies to `select`; `id` is kebab-case and unique. A manifest with `protocolVersion` other than `1` is rejected with a warning (no best-effort compatibility). Optional `agentSkill` (NEKODE-169) is a relative POSIX path to a UTF-8 Markdown file inside the adapter directory: non-empty, no leading `/`, no drive letter, no backslash, and no `.` or `..` segment; any other value rejects the manifest with a warning. The file is the body of the project skill that `Teach agents` writes for a project bound to this adapter (see the [project-home spec](../project-home/spec.md), Behaviour 11 and 13). NeKode adds its own front matter and copies the body unchanged; it is read only when the preview is built, never sent to the adapter process, and stays within the protocol: `protocolVersion` remains `1`. Adapters without the field get NeKode's default text. Optional `requiresProjectDirectory` (NEKODE-198) is a boolean; `true` declares that the adapter reads the project directory from `project.root`, any non-boolean value rejects the manifest with a warning, and an absent or `false` value means the adapter does not need the directory. For an SSH project, NeKode rejects every action of an adapter declaring `true` with the `unsupported` error before spawning it, because the adapter runs on the local machine and an `ssh://` path is not a local directory (see the [SSH projects spec](../ssh-projects/spec.md), Non-goals). Adapters without the flag run for SSH projects unchanged. The flag stays within the protocol: `protocolVersion` remains `1`.
3. Invocation protocol v1: one process per request. Main spawns `invocation.command` + `invocation.args` (argv array, no shell) with cwd = the adapter directory, writes exactly one JSON request object to stdin, closes stdin, reads stdout to EOF, and expects exactly one JSON response object. Request: `{ protocolVersion, action, project, config, params }`, where `project` is `{ root }` with the bound project's absolute directory as NeKode stores it (user decision 2026-11-12: the host supplies the project, so an adapter must not declare a config field for it). Response: `{ ok: true, data }` or `{ ok: false, error: { code, message } }`. Exit code 0 must accompany `ok: true` and 1 `ok: false`; any other exit code, invalid UTF-8/JSON, more than one JSON value, or stdout above 10 MB is a typed protocol error. stderr is captured for diagnostics only (never parsed).
4. Actions and params:
   - `test` `{}` — connection/credentials check.
   - `listStates` `{}` — the backend's concrete states.
   - `listItems` `{ stateId?, stateGroup? }` — items across all states when both omitted.
   - `getItem` `{ ref }`.
   - `createItem` `{ title, description?, stateRef?, priority? }`.
   - `updateItem` `{ ref, title?, description?, stateRef?, priority? }` — patch semantics: only provided fields change. `priority: null` clears the priority. An omitted `priority` leaves it unchanged.
   - `listComments` `{ ref }`: the item's comments as `{ id, author, text, createdAt }` objects (NEKODE-85); an adapter whose backend has no comments returns `[]`. NeKode calls it whenever the task preview opens, so every adapter must implement it.
   - `stateRef` accepts a concrete state id, a concrete state name (case-insensitive) or a group alias (`backlog`, `todo`/`unstarted`, `in progress`/`started`, `done`/`completed`, `cancelled`) and is resolved by the adapter against its own states.
5. Timeout: main enforces a per-invocation timeout (30 s default) and kills the adapter's process tree; expiry produces a typed `timeout` error naming the adapter and action.
6. Config delivery: the request `config` object carries all stored field values, secrets included. No config values are placed on the command line (argv is world-readable on Windows) and no secrets go into environment variables or the manifest.
7. Project binding: the Project Settings Kanban section lists discovered adapters (name, id). Selecting one renders its `configSchema` as a form: `secret` inputs are masked and never rendered back after save, `select` renders a dropdown from `options`, `boolean` a checkbox, required fields are marked. Save stores the adapter id and field values; an empty non-secret field clears the stored value; a left-empty secret field keeps the stored secret. Deselecting (none) clears the binding but keeps stored field values. No selection = not configured.
8. Test connection: a button invokes the adapter's `test` action with the currently entered values (unsaved edits included, without persisting them). Success renders an inline confirmation; failure renders the typed error message inline in the section (not a toast).
   The Work items page follows section `project-work-items` of the designs prototype `nekode` at `33682c31cf81fc3751804ac32b328b0f5bd83167` (NEKODE-280):
   - `project-work-items.draft`: changed values survive a change of settings section, closing Project Settings and a project switch, separately for each project, until the application closes. `Unsaved changes` is shown while they differ from the saved ones. They stay in renderer memory only, a typed secret included.
   - `project-work-items.local`: with unsaved changes `Use a local task list` asks `Discard changes?` first. After it, focus is on Source.
   - `project-work-items.required`: Save shows an error under every empty required field, moves focus to the first one and sends nothing.
   - `project-work-items.test`: an edit, a source change or leaving the page ends the test on the page and a late answer is ignored. This differs from the prototype in one point: the request already sent to the plugin runs to its answer or timeout, because the IPC contract has no cancel for it.
   - `project-work-items.missing`: while the plugin of the source is not installed, Test connection and Teach agents are disabled and the page names the cause.
   - `project-work-items.plugin-off`: the page shows a hint for a disabled, a missing and a stopped plugin; the last one includes the plugin's error.
   - `project-work-items.ssh`: an SSH project has no Local file, `Use a local task list` or Teach agents, and the page says so. A binding that already names Local file stays listed as the current value.
9. Read path: `kanban:listBoard(projectId)` returns normalized `{ states, items }` via the adapter (`listStates` + `listItems`). Unconfigured project or missing adapter → typed validation error naming the project.
10. Write path: `kanban:createItem(projectId, input)` and `kanban:updateItem(projectId, ref, patch)` forward normalized inputs; the adapter's returned WorkItem is returned to the renderer unchanged.
11. `projects:remove` deletes the project's adapter and config keys (same rule as `project.handoffDir` cleanup).
12. The settings section offers no adapters directory choice; its empty state names the install folder (`kanban-adapters` in the NeKode application data directory). Replaced by NEKODE-132.
13. The Kanban settings render as their own tab (labeled `Tasks` since the [project home spec](../project-home/spec.md) Behaviour 6) inside the existing Project Settings dialog, separate from Configuration and Actions, without reworking those sections.
14. Board entry points (the tab and tile presence rule in this item is replaced by the [project home spec](../project-home/spec.md) Behaviour 1-5: every selected project has a non-closable home tab first in the strip, the project name opens it, and an unbound project shows a setup welcome there; the list, review, and editing rules below stay): a project with a stored Kanban binding shows a `Kanban` tile in the left navigation directly under the project's name and a `Kanban` tab in the top tab strip beside the chat and file tabs; a project without a binding shows neither, and no separate center-surface `Files | Kanban` view-switch strip exists. The `Kanban` tab is present for as long as the project is bound and is not closable (it is a project view beside the chat tab, not a document), placed immediately after the chat tab. Selecting either entry point activates the `Kanban` tab, which renders `kanban:listBoard` in the center surface. The tab's header carries a refresh icon on its right side, an icon button with the accessible name `Refresh`. The items are shown in the adapter's state `order`, grouped under the state names. Each item shows its `ref` (the Plane slug) and its title in separate columns, plus its priority (`Urgent`, `High`, `Medium`, `Low`, or `None` when priority is null). Hover underlines the slug, the title, enabled Start, and shown Resume. Only those handle a click. The row highlights on hover. The slug column is fixed and the title truncates. Choosing the slug or the title opens a two-column review in place of the list. The left column has the same ref, the title wrapped in full, and the description (or `No description.` when the description is null or blank). The right column is one quarter of the width and has Priority and Status. Status lists the board states and saves the selected name through `kanban:updateItem` with only `stateRef`. Priority saves through the same action with only `priority`, and None sends null. Edit changes the title and description ("Kanban title and description edit amendment (NEKODE-196)"). The ref, title, and description can be selected and copied. The card and the row have no status or priority control. When the board is ready and the review is closed, the header shows `New task`. The editing rules are in "Kanban item editing amendment (user decision 2026-10-11)" and "Kanban row and review amendment (user decision 2026-10-12)". Back returns to the current view. Choosing Board or List leaves the review for that view. The review uses the loaded board payload and does not call another action. Activating the tab triggers one lazy load; the refresh icon re-runs it. A refresh that drops the open item closes the review. Loading, typed-error, empty-board, and not-configured states are inline text (the not-configured state offers a button opening Project Settings on the Tasks section, mirroring the Resume picker's Configure affordance). Selecting the chat tab or a file tab shows that surface instead; a content-selection gesture always activates the tab that shows it.

## Business rules

- Protocol version is exact-match: main speaks only `protocolVersion: 1`; a manifest or response declaring another version is a typed protocol error.
- `stateGroup` enum: `backlog | unstarted | started | completed | cancelled` (Plane's normalized groups). An adapter response containing a state or item outside the enum is a protocol violation.
- WorkItem shape: `{ ref, id, title, description|null, stateId, stateName, stateGroup, priority|null, assignee|null, url|null, updatedAt|null }`. `ref` is the adapter's stable human-readable reference (e.g. `NEKODE-16`); `id` is the backend-native id, opaque to the UI. `priority` normalizes to `urgent | high | medium | low | null`; `updatedAt` is ISO 8601 UTC or null.
- KanbanState shape: `{ id, name, group, order }` with `group` from the enum and `order` an integer sort key from the adapter.
- Storage: `project.kanbanAdapter:<projectId>` holds the adapter id; `project.kanbanConfig:<projectId>` holds the JSON object of field values. Missing or empty adapter key = unconfigured.
- Secret fields are write-only through the UI: `kanban:getConfig` returns `null` for every secret value plus the list of keys that have a stored value, so the UI can show "stored" without echoing the secret.
- Secret values are stored in the local SQLite `app_state` store as plain JSON, without encryption at rest. Main passes them only to the bound adapter process via stdin; the adapter uses them to authenticate its backend requests. Secret values are never placed in argv or returned through the settings UI.
- All adapter invocations spawn the argv array directly (no shell), cwd = the adapter directory.

## Authorization

Renderer invokes stay behind the existing trusted-sender guard. `kanban:*` channels reject unknown project ids (`not_found`). Adapter processes run with the user's own privileges and receive only the bound project's stored config values. Main executes only the `invocation.command` declared by a manifest found in the configured adapters directory; nothing outside that directory is ever executed.

## Data / API

- IPC additions (names follow `IPC_CHANNEL`):
  - `kanban:adaptersList` → `KanbanAdapterInfo[]`
  - `kanban:getConfig(projectId)` → `{ adapterId: string | null, values: Record<string, string | null>, secretKeys: string[] }`
  - `kanban:setConfig(projectId, { adapterId: string | null, values: Record<string, string> })` → `void`
  - `kanban:test(projectId, values?)` → `void` (values optional: persist-first form uses stored config)
  - `kanban:listBoard(projectId)` → `{ states: KanbanState[], items: WorkItem[] }`
  - Every adapter request carries `project: { root }`; adding this field keeps `protocolVersion: 1`, because v1 adapters ignore unknown request fields.
  - `kanban:createItem(projectId, input: KanbanCreateInput)` → `WorkItem`
  - `kanban:updateItem(projectId, ref: string, patch: KanbanUpdatePatch)` → `WorkItem`
  - The built-in `local-file` source adds a board `revision`, an optional trailing write `revision` argument, and `kanban:bindLocalFile(projectId)`; the [project home spec](../project-home/spec.md) Data / API owns them. Process-adapter calls are unchanged.
- `KanbanAdapterInfo { id, name, configSchema: KanbanConfigField[] }`; `KanbanConfigField { key, label, type: 'string'|'secret'|'select'|'boolean', required: boolean, options?: string[], default?: string | boolean }`.
- `KanbanCreateInput { title, description?, stateRef?, priority? }`; `KanbanUpdatePatch { title?, description?, stateRef?, priority? }`. On the patch, `priority` may be null to clear it. Create does not accept null.
- `APP_STATE_KEY` has no adapters directory key (`kanban.adaptersDir` removed by NEKODE-132); helpers `projectKanbanAdapterKey(projectId)`, `projectKanbanConfigKey(projectId)`.
- No SQLite schema migration: all persistence uses the existing flat `app_state` key-value store.

## Edge cases

- Adapters directory missing or empty: the list is empty and the settings section shows an explanatory empty state (not an error).
- Adapter command not found (ENOENT): typed error naming the adapter and command.
- Adapter prints nothing, garbage, two JSON objects, or more than 10 MB: typed protocol error carrying a short main-process description plus captured stderr tail.
- Backend unreachable or auth rejected: the adapter's `ok:false` error (code `auth | network | notFound | config | internal`) is surfaced verbatim as a typed error; main adds no interpretation and no retry.
- Adapter bound to a project disappears from the directory: `kanban:getConfig` still returns the stored binding; every request through it fails with `not_found` naming the adapter id; the settings section marks the stored adapter "(missing)" and still allows clearing or re-binding.
- Project removed while a request is in flight: the in-flight response is dropped; nothing is persisted.
- Manifest with a `default` for a secret field: allowed on disk but main ignores it for secret masking decisions (a stored value is what counts).

## Errors

- Typed codes: `validation_error` (unconfigured project, empty required field on save, invalid patch), `not_found` (unknown project, missing adapter), `timeout`, `protocol` (contract violations), and the adapter's own `auth | network | notFound | config | internal` surfaced with the adapter's message.
- No silent fallbacks: a skipped manifest never hides the reason (warning names the path), and an adapter warning on stderr never turns a failed action into success.
- Settings save validates only manifest-declared shape (required non-empty); semantic correctness is the adapter's `test` job.

## Acceptance criteria

1. An adapter directory with a valid manifest dropped into the adapters dir appears in Project Settings at the next open of the section, without app restart.
2. A manifest that is invalid JSON, lacks `id`, or declares `protocolVersion: 2` is not listed; a warning naming the path is logged; valid sibling adapters are still listed.
3. Two directories declaring the same `id` yield exactly one entry; a warning names the skipped directory.
4. Selecting an adapter renders exactly its manifest fields with the correct widget per type; required fields block save when empty; a saved secret renders as "stored" and its value never appears in the DOM.
5. Saving the form without retyping a stored secret keeps the old value: the next adapter invocation receives the previously stored secret in `config` (asserted with a fixture adapter).
6. Test connection renders success inline and failure inline with the typed error message; neither uses a toast.
7. `kanban:listBoard` on a project bound to a fixture adapter returns the fixture's states/items normalized to the spec shapes; items or states outside the `stateGroup` enum produce a typed protocol error.
8. `kanban:updateItem(ref, { stateRef: 'done' })` sends `stateRef: 'done'` to the adapter unresolved; the adapter's returned WorkItem is returned unchanged.
9. `kanban:*` on an unconfigured project rejects with `validation_error` naming the project; on a bound-but-missing adapter with `not_found` naming the adapter id.
10. An adapter that sleeps past the timeout yields a typed `timeout` error and leaves no orphaned process (process tree killed; asserted in the fixture test).
11. The spawned process's command line never contains any config value: the fixture adapter writes its argv to stderr, and the test asserts none of the stored values appear.
12. `projects:remove` removes both `project.kanbanAdapter:*` and `project.kanbanConfig:*` rows from `app_state`.
13. Settings offer no adapters directory change; a manifest with a `kind` field (for example `task-progress-example`) is not listed as a task adapter (NEKODE-132).
14. (Presence rule replaced by the [project home spec](../project-home/spec.md) AC1-4; the list and review checks stay.) A project with a stored Kanban binding shows a `Kanban` tile directly under its name in the left navigation and a `Kanban` tab in the top tab strip beside the chat and file tabs; a project without one shows neither, and no separate `Files | Kanban` view-switch strip exists. Selecting the tile or the tab shows the board in the center surface on its default List view (the items grouped in state order; each item shows its slug and title in separate columns, plus its priority; hover underlines the slug, the title, enabled Start, and shown Resume, and only those handle a click), with a refresh icon on the header's right side. The item review is two columns, and the right column is one quarter of the width: the ref, full title, and description on the left, and Priority and Status on the right. Status and Priority save. Edit changes the title and description ("Kanban title and description edit amendment (NEKODE-196)"). The ref, title, and description can be selected and copied. `New task` is in the header when the review is closed. The editing rules are in "Kanban item editing amendment (user decision 2026-10-11)" and "Kanban row and review amendment (user decision 2026-10-12)". The refresh icon re-runs the load. Selecting the chat tab or a file tab returns to that surface. A bound-but-missing adapter surfaces the typed error inline; the not-configured inline state with a Configure button opening Project Settings on the Tasks section renders when the board is shown for a project whose binding no longer resolves.
15. The Kanban section of Project Settings is reachable as its own tab, labeled `Tasks` since the [project home spec](../project-home/spec.md) Behaviour 6, without changing the existing Configuration or Actions sections' behavior.

## Cached board rendering amendment (user decision 2026-10-06)

This amendment replaces the destructive loading behavior in Behaviour 14 and
extends AC14. It changes renderer presentation only; adapter protocol v1 and
`kanban:listBoard` continue to return a complete board snapshot.

- Cache the last successful board separately for each project for the lifetime
  of the current application session. Fetch lazily on its first activation.
  Returning from a chat, file, or another project shows the cached board
  immediately and starts one background refresh. Hidden boards do not poll.
- Manual Refresh uses the same background path. While a request is pending,
  keep the existing list and item review visible and usable. Show an
  accessible `Refreshing board...` status and disable duplicate refreshes.
  Without cached data, retain the initial loading state.
- Reconcile the returned snapshot by work-item `ref` and state `id`: add new
  entries, remove absent entries, and update changed fields and ordering.
  Preserve unchanged item identity and existing keyed DOM nodes where an item
  stays in the same group. Moving an item between states updates its group.
- Preserve scroll position and the open review across tab switches. Opening the
  project by its name shows the list instead (NEKODE-328, project-home
  Behaviour 4). A changed
  reviewed item updates in place; removing it returns to the list. No
  additional request is made for the review.
- Refresh failures retain the last successful board and show the typed error
  inline. The refresh status ends and retry remains available. A missing or
  cleared binding shows the established error or not-configured state without
  presenting another binding's cached data.
- A removed project or a saved adapter/configuration change invalidates that
  project's cache. Late responses from a disposed or superseded session must
  never repopulate it or overwrite another project's board. Deduplicate loads
  while a request for the same cache generation remains pending.
- Set all visible Kanban surface text to 12.6px (reduced by 30% from 18px per user decision
  2026-10-06) and headings to 14.7px (reduced by 30% from 21px). This includes List,
  Board, review, inline loading/error/empty states, and textual controls.
  Keep the established font family and colors, and adjust layout constraints
  where needed to keep priority labels readable.
- Required renderer coverage: instant cached return under a deferred request;
  visible refresh status with retained content; add/remove/edit/reorder and
  state movement; unchanged DOM identity; review update/removal; retained view
  and scroll; refresh failure and retry; project isolation; removed project
  and configuration invalidation; stale response exclusion; no duplicate load.

The same iteration fixes the existing welcome SVG accessibility lint error by
adding a non-empty title without changing the artwork.

## Required tests

- Manifest validation: happy path; each rejection rule (bad JSON, missing id, bad id format, unknown protocolVersion, bad config field type); duplicate-id resolution order; `agentSkill` accepted as a safe relative path and rejected when absolute, with a backslash, or with a `.` or `..` segment (NEKODE-169). `requiresProjectDirectory` accepted as a boolean and rejected otherwise; for an SSH project an adapter declaring `true` gets `unsupported` without being spawned, while an adapter without it and a local project still invoke the adapter (NEKODE-198).
- Adapter host: argv correctness and cwd; stdin request framing (single object, stdin closed); single-JSON stdout parsing; `ok:false` mapping; exit-code violations; protocol violations (no output, garbage, two objects, oversized stdout, non-UTF8); timeout kill with no orphan; ENOENT mapping; stderr captured but unparsed.
- Secret handling: `getConfig` masking plus `secretKeys`; setConfig keep-secret rule (empty secret field) and clear-on-empty rule (non-secret).
- Persistence: adapter+config key roundtrip; `projects:remove` cleanup.
- IPC contract: channel presence and typed payload roundtrips in the shared contract test style.
- Renderer (vitest): settings tab states — no adapters, adapter selected with dynamic fields, required validation, test in-progress/success/failure, "(missing)" adapter, no directory choice; board surface states — the grouped list, the Refresh icon on the header's right side, rows with ref, title, and priority, an item review in two columns with Priority and Status on the right, the full title and description, loading, error, empty, not-configured with Configure, refresh; the top-strip Kanban tab (present only for a bound project; the left-navigation tile was retired in favour of the project home surface, see AC14), and the return to the chat tab and a file tab. The link, copy menu, New task form, and review status change are covered by the 2026-10-11 editing amendment.
- Fixture adapters (node scripts) serve as protocol doubles in vitest; the Python reference Plane adapter is verified manually against the user's Plane instance (documented steps in the task), not in vitest.

## Relevant SDD / ADR

- `docs/architecture/sdd.md` §6, §44 (typed IPC pattern, main-process services).
- ADR: none. The language-agnostic process-protocol decision (protocol v1: JSON over stdio, one process per request, manifest-declared invocation) is recorded in this spec; promote to an ADR if the architecture doc grows that mechanism.

## Kanban task launch amendment (user decision 2026-10-07)

The [session label contract](../session-labels/spec.md) adds launch-time task ref
and agent display identity to the persisted chat returned by Start and Resume.
It owns left-navigation labels; stored names and launch/retry semantics below
remain unchanged.

This section is the NEKODE-28 contract, accepted by the user on
2026-10-07. The acceptance covers the specification. The section replaces the limit on card actions
in Goal and Non-goals and the way
details open from Behaviour 14 and AC14. The rest of the adapter contract,
including the cached board rendering amendment, stays in force.

### Goal and audience

The user starts work on a task from the Kanban list or columns in a new
chat of the chosen agent. The user can also resume work from a specific handoff
linked to that task. NeKode handles the configuration and the launch;
Harness stays an independent agent tool.

### Scope and exclusions

- List and columns: Start and Resume. The separate slug and title controls are replaced by the "Kanban item editing amendment" section.
- List: a row 50% taller. Columns: room for the buttons without forcing
  the card height to grow by 50%.
- Agent profiles in Project Settings, an agent choice modal and a launch
  in a new chat with an instruction about the chosen task.
- Finding handoffs in the configured project directory by a matching
  file name, and choosing the matched candidate in the Resume modal.
- Out of scope: drag-and-drop, a new local Task entity, automatic task status
  changes in the backend, worktrees, model APIs, installing agents,
  resuming the internal CLI session identifier, and Harness changes.
- The existing Resume on the action bar still works according to
  [handoff-resume-flow](../handoff-resume-flow/spec.md). The new task Resume
  has a separate flow that requires a linked file and creates a new chat.

### Navigation and appearance

1. Clicking the slug (`WorkItem.ref`) or the title opens the existing details
   view. Clicking the background, the priority or empty space does not open it.
   Hover highlights the whole row. Focus and underline point to the specific
   controls. Start and Resume do not open the details.
2. The slug and the title are separate controls reachable from the keyboard. Buttons must not
   be nested in a shared row button. The modal has a description,
   Escape handling, keeps focus inside and returns focus after cancelling.
   The "Kanban item editing amendment" section replaces the separate slug
   and title controls with one link. The sentences of this point about the modal stay.
3. The target minimum height of a single-line list row is 1.5 times its
   height before the change. The base height must be measured before the edit
   with the default theme and 100% scale; the tolerance is 1 px. Increasing
   the padding by 50% does not meet this condition by itself. Typography
   12.6px / 14.7px, colors, sorting, grouping and group collapsing stay.
4. Start is always visible in both layouts, also without an active chat.
   User decision 2026-10-11: when Resume is visible for a task,
   Start is inactive, does not take focus and does not open the modal.
   When Resume disappears, Start is active again.
   Resume visibility is defined in the "Resume availability and handoff producer
   contract" section below. At a small width, the actions do not cover the title or the priority;
   a separate row of buttons is allowed. The backend state alone does not block
   these actions. Interface labels and generated instructions are in English.

### Agent profiles

The user decision of 2026-10-14 replaces the per-project profile definitions
of 2026-10-07 with a global library and a per-project opt-in. The
configuration, form, assignments and migration are owned by
[global-agent-profiles](../global-agent-profiles/spec.md). This is an accepted
contract for implementation, not a statement of a finished implementation. Profiles are not
a list of all Actions and are not detected from button names.

- A profile has a stable local id, a name and a launch configuration:
  an executable and an argument array. In the arguments, exactly one element
  `{prompt}` stands for the whole initial instruction passed as one argument.
  A profile is meant for an interactive CLI that accepts such a prompt.
  A wrapper can handle a CLI with a different interface, but the app does not generate it.
- Definitions are managed in App Settings. Project Settings lets you select
  the available profiles and set a default profile among the selected ones. A new
  project has an empty selection (opt-in). Without selected profiles, the modal shows
  `This project has no AI profiles.` and `Choose AI profiles`, which opens AI profiles in Project
  Settings; Start and Resume stay disabled (`task-launch.no-profiles`). It creates no chat.
  Command validation and migration are defined by the global-agent-profiles contract.
- The working directory is the directory of the project the task comes from. Profiles
  do not change the global shell configuration or existing Actions.
- The list in the modal shows the profile names and marks the default. The user
  confirms with the Start or Resume button. No choice blocks confirmation.
  Deleting the default profile clears the default choice.

### Start

1. Start opens a modal with the task ref and title and the agent choice. Cancel
   and Escape do not create a chat or a process.
2. After confirmation, the app checks that the project exists, the current adapter
   binding, and that the task and the chosen profile are current. It fetches the current task
   description through the adapter, so it does not send a stale description from the cache.
3. Exactly one new chat of this project is created, visible in the navigation.
   The app activates the chat surface in the existing tab system.
   It does not rebuild the system into a separate top bar tab for every chat.
   The previous chat and the Kanban session keep their state.
4. The chosen agent starts in a new terminal session, with the initial
   instruction passed when the process starts. The app does not type
   the prompt into the shell before the agent starts or after a fixed delay.
5. The instruction starts with `Work on task <ref>: <title>.`, then contains
   the description (or a note that there is none) and the URL, if the adapter returns it.
   It also contains `Follow the project's instructions. Do not assume approval
   for actions that require it.` and information about the handoff directory, if
   one is configured. It recommends keeping the full ref in the name of the future
   local record and handoff, following the project's instructions.
   Superseded by NEKODE-187: this text is the default of the editable application-level
   Start instruction defined in the
   [handoff/resume contract](../handoff-resume-flow/spec.md#global-start-and-resume-instructions-nekode-187).
6. Confirmation means launching and passing the instruction, regardless of
   `handoffResume.autoSend`. That existing option applies to the action bar.
   A successful launch does not mean the agent has done the task.

### Linking a handoff to a task

This section and the following legacy Resume section describe historical behavior superseded by NEKODE-142 Stage 3. They are replaced by the task and file Resume sources amendment below. Start, profile launch, retry ownership and unrelated board contracts remain current.

The proposed bridge between the app and any agent tool is based
on files and the task ref. NeKode does not import Harness, does not run
`taskctl`, does not read `.agents/.env` and does not modify Harness templates or
records. A `task_id` alone means a local record and is not a Kanban ref.

1. The search scope is the configured `project.handoffDir:<projectId>`.
   A relative path resolves against the project directory; an absolute one
   may point outside the project. The scan is shallow: regular `.md` files,
   without `README.md`, directories, archives in subdirectories and links.
2. Automatic matching is based only on the file name.
   NeKode does not interpret `work_item_ref`, `work_item_id` or
   `work_item_adapter` in the handoff content. The producer does not have to write them.
3. The full ref must be the start of the name
   without the extension: `nekode-28` or `nekode-28-<description>`. The comparison ignores
   letter case. `nekode-2` does not match `nekode-20`, `nekode-28` or
   `old-nekode-2`. This is the only automatic matching;
   the modal does not distinguish kinds of matches and shows only the file name
   (user decision 2026-10-09).
4. NeKode does not offer manual handoff assignment. A Link handoff link
   does not appear in the task details or in the Resume modal. A change of
   directory needs a new check of the automatic candidates.
5. Automatic candidates are sorted by modification time, newest first,
   with ties broken by name. All matching files are visible; the newest
   may be selected, but the user confirms a specific file. A name
   and a `task_id` without a recognizable ref do not lead to guessing by the task
   title or by any mention in the handoff content.

### Resume

1. A visible Resume opens a modal for the task and starts a fresh read of its handoffs.
   Without a directory, it shows Configure handoffs. Without matches, it shows
   `No linked handoff`. It does not offer manual file assignment and does not switch automatically
   to Start or to a Resume instruction without a path.
2. The modal has a choice of a specific handoff and the same kind of agent profile
   as Start. Confirmation is possible only after the search has finished
   and an existing linked file and a profile are chosen.
3. Right before creating the chat, main checks the file, its link
   and the current configuration again. A file that was deleted, became unreadable, was replaced or changed
   after it was shown requires refreshing the choice. No chat is created then.
4. The Start flow then applies, but the default prompt has the form
   `Resume from <handoff file path>`. The approved NEKODE-83 change
   lets a local JSON template replace it, according to the
   [Resume template contract](../handoff-resume-flow/spec.md#resume-template-amendment-nekode-83),
   approved on 2026-10-17.
   User decision 2026-10-11: resume instructions belong to the
   handoff/resume skill. Without an override, Resume passes only the instruction and the file path.
   The Start prompt keeps the description and context.
   The path is relative to the project if the file lies inside it;
   otherwise absolute. It is prompt data, not shell code.
5. Resume starts a new session of the chosen agent with the file context.
   It does not require the same agent that wrote the handoff, or the old CLI session.

### Data, permissions and compatibility

- The renderer uses typed IPC. Main owns file reads,
  the project check, profiles, the task link and the process launch.
  It does not accept an arbitrary path from the renderer as a trusted handoff source.
- Profiles and the default choice are local settings per
  project in the existing `app_state`; deleting them is part of deleting
  the project. There is no new Task entity and no migration of the project or chat tables.
- The contract needs operations to list/save profiles, to find
  handoffs, and to launch a task with a profile and an optional
  handoff. The detailed IPC names and code split belong to a later plan.
- Task identity uses the existing WorkItem.id and WorkItem.ref; the title
  and description can change without changing the name matching rule.
- File reads require UTF-8 and a 1 MiB limit; matching does not parse frontmatter.
  A larger or invalid file has a visible rejection reason. The renderer does not
  receive the whole file content. Resume availability is checked by the batch scan
  described below; the modal repeats the search when Resume opens or on an
  explicit Refresh, without scanning the disk on hover and without constant polling.
- The task description, URL, ref and path are never interpolated as shell code.
  The executable and arguments come from the profile the user chose;
  the prompt goes in as a single process argument. It does not go into logs,
  diagnostic messages or instructions published on the Kanban board.
  Process arguments may be visible to local system tools.
- NeKode validates the link and readability. Whether the handoff matches
  the current repository state is checked by the agent according to the project's instructions;
  the app does not treat a detected file as approval of a plan.
- The existing handoffs:list and the action bar Resume keep their contract,
  including paste-only / auto-send. The new filtering applies only to the task
  Resume. The adapter's Protocol v1 needs no change.

### Errors and races

- A missing directory, wrong permissions, an adapter error and a missing executable
  have separate, visible messages in the matching modal or chat.
  There is no replacement of the agent with another profile and no silent skipping of an error.
- An unreadable file does not hide valid candidates;
  the modal shows a warning with the name of the rejected file. A failure to read
  the directory is not presented as no handoffs.
- While confirming, the controls are locked. A double click or Enter
  creates at most one chat and process for that confirmation. After it finishes,
  the user can explicitly start the next chat for the same task.
- Cancelling, closing the modal or deleting the project before confirmation
  invalidates pending responses. A late scan of another project or
  task must not change the choice or start a process.
- An error after the chat was created leaves that specific chat with a readable error
  and an explicit Retry. The message carries the classified reason when main can name
  one, and a generic text otherwise; the prompt never appears in it. Retry does not
  create an extra chat and does not blindly repeat a prompt that was already delivered.
  Reopening the app does not start the task automatically and does not replay the
  initial instruction.

### Acceptance criteria

1. In both views, only the title and the slug open the details. The background, the priority,
   Start and Resume do not open the details; the keyboard handles every action.
2. The list row height has a factor of 1.5 relative to the recorded base
   value, with a tolerance of 1 px. The buttons stay readable in both layouts.
3. An added profile is available after reopening the settings and after a restart;
   a profile of another project does not appear in the modal of the current project.
4. Cancelling the Start modal creates no session. Confirmation starts the chosen
   profile in a new chat of the right project with the ref, the title and the current description.
5. Without profiles or on a validation error, nothing starts. A prompt
   with spaces, quotes, new lines and shell characters is still
   a single argument and does not run extra commands.
6. Resume automatically detects matching names and tells NEKODE-2 apart from
   NEKODE-20. Identity metadata does not affect matching.
7. Several candidates require confirming a specific matched file.
   The details and the modal have no Link handoff and no manual assignment list.
8. No linked file, no configuration or a read error does not start
   Resume. A file changed or deleted after the scan blocks confirmation.
9. Resume creates a new chat of the chosen profile and passes the specific path
   and the task ref. A match result does not carry over to another adapter binding.
10. A double confirmation does not duplicate the chat; an error and Retry do not duplicate
    the process or the instruction. A late scan result does not carry over between
    projects. Existing chats and the Kanban cache behavior keep working.
11. The feature works without Harness. No flow writes Harness files,
    changes the task status or calls a model API.

The button availability criteria and the recommended handoff producer contract
are defined by the NEKODE-30 addition below.

### Required verification

- Service tests: saving and isolation of profiles; matching the full ref
  in names; no matching through metadata; invalidation of results;
  a missing directory, read refusal, bad UTF-8, the size limit, links,
  revalidation of the file and deleting the project.
- IPC and launch tests: validation of the sender and inputs; current task data;
  argv with exactly one prompt; a process error, deduplication and Retry.
- Renderer tests: the click scope, the modal and focus, no profiles, the agent/file
  choice, cancelling, loading and error states, stale responses,
  project isolation, and keeping the old Resume and the Kanban cache.
- Verification in the real Electron app: measuring the row height,
  the list and columns with a narrow panel, opening a new chat and starting the CLI
  in the right project directory with the correct prompt. A local test
  CLI must show the received arguments without contacting a model. A separate smoke
  of a chosen configured agent confirms that the CLI accepts the prompt;
  jsdom tests alone do not prove that the terminal works.

### Sources and accepted decisions

- The list row is not a `WorkItemButton` button. At HEAD `7e40e49` the surface is `WorkItemSurface` (`src/renderer/src/components/kanban/KanbanBoard.tsx:500`). There is no `ITEM_BUTTON_CLASS` class. The control style is `ITEM_CONTROL_CLASS` (`:157`), and the hover underline is `ACTION_HOVER_CLASS` (`:161`). The item editing section of 2026-10-11 replaces the single-button model.
- The existing directory and listing without content: `HandoffsService.list` in
  `src/main/services/handoffs/handoffs-service.ts:85` and the
  [handoff-resume-flow](../handoff-resume-flow/spec.md) contract.
- A new chat and surface activation: `handleCreateChat` in
  `src/renderer/src/App.tsx:1692`; running an action in `new-terminal` mode:
  `src/main/services/action-service.ts:306`.
- The link is based on the full ref matching the handoff file name:
  the file name comes from the task identifier and does not contain a reference
  to the backend work item. This justifies the separate matching.
- [Product requirements](../../product/requirements.md), section 3: the local Task entity and handoffs linked to tasks stay post-MVP (`docs/product/requirements.md:67`, `:68`). The adapter board is delivered and is not that entity (`docs/product/requirements.md:70`). This contract does not introduce a local Task entity.
- On 2026-10-07 the user accepted the whole specification, including the handoff
  matching rules, manual assignments, the `{prompt}` argv and the use of
  the existing chat surface. Separate profiles in Project Settings were
  an earlier accepted decision of the same day.
- The user decision of 2026-10-09 replaces the earlier matching by
  metadata: one naming convention and a one-time data adjustment,
  without support for the old format. A later instruction of the same day
  removes Link handoff from the interface; the manual assignment feature can
  return only after a future decision.

## Resume availability and handoff producer contract (NEKODE-30)

The directory, handoff producer naming and one-time snapshot adjustment in this section are superseded requirements decommissioned in NEKODE-142 Stage 3. The task and file Resume sources amendment below owns final matching, availability and launch requirements.

User requirement of 2026-10-08: Resume on the Kanban list is visible
only when a handoff for the given task exists in the configured directory.
The same rule applies in the Board view, which uses the same actions.
The naming convention comes from the user decision of 2026-10-09. The rest of the Stage 2 scope
in NeKode was approved on 2026-10-09; the request to prepare the specification
did not by itself approve the implementation.
This section updates the contract in place instead of creating a second specification.

### Goal and scope

The user sees Resume only for a task with a confirmed matched
handoff. The user can configure the directory and confirm a specific candidate.
The agent that writes the handoff keeps the full ref in its name. Changing the task
title does not change the ref or the required name prefix.

The scope covers batch handoff availability in Kanban, navigation to the
configuration, the full ref in prompts, a one-time data
adjustment and the producer contract for Harness. The producer change belongs to the owner
of the Harness template, not to the running NeKode app.

Split accepted on 2026-10-09: HARNESS-24 covers the producer in Agent
Harness; NEKODE-30 covers the consumer and the final integration in NeKode.
The tasks have separate records, tests, reviews and acceptance. The integration in NeKode
needs an accepted producer change and an approved sync.

Out of scope: storing the local path in the Kanban backend, automatic
handoff creation during Start, permanent support for old formats,
recursive scanning, watchers and polling, and changing the action bar Resume.
Neither a successful agent launch nor a local record alone means that a handoff exists.

### Visibility and flow

1. Resume is rendered only after a successful check of the configured
   directory, if the task has at least one readable, accepted
   candidate matched by the full ref in the name.
   The existence of any file in the directory is not enough.
   A missing agent profile does not hide Resume; the modal keeps Choose AI profiles.
2. During the first scan, after a result is invalidated, without a directory, without
   a linked file or on a scan error, Resume is hidden, also
   from the keyboard and assistive technologies. Start stays available.
   The task status in the backend alone does not decide availability.
3. Without a configuration, Kanban shows the message
   `Handoff directory is not configured.` and Configure handoffs, which leads to the existing
   `project.handoffDir:<projectId>` setting. It does not set a directory by default. For
   a project with Harness, the user points to `.agents/handoffs`; for other
   producers, the user points to the actual output directory.
4. A directory read error is a separate visible state with a message and Retry.
   A correctly read directory without candidates is an empty state, not an error.
   Rejected files have visible warnings with the name and the reason; valid
   candidates stay available. A scan failure does not remove the loaded board.
5. User decision 2026-10-09: Link handoff is removed from the interface.
   The task details and the Resume modal offer no button, list
   or confirmation for manual assignment. Bringing this feature back
   needs a future product decision. The details still use
   the data of the loaded board.
6. Availability is checked on the first Kanban activation, on return to
   its tab, on an explicit Refresh and after saving a change of the directory
   or the adapter binding. A change of the directory or
   the binding immediately invalidates the previous result. There are no scans on hover,
   on sorting, on a List/Board switch or on collapsing groups. Hidden sessions do not
   start scans; a return refreshes their result.
7. One check cycle for the active project reads the directory and each
   qualifying file at most once, and then matches the same
   set against all loaded tasks. A full scan must not be called
   separately for each row. Rendering the board does not wait for the scan.
8. The result is a snapshot. A file change outside the app shows up after Refresh
   or a return to the tab. Opening the modal and confirming Resume always
   check the file again; the list snapshot does not replace this validation.
   A deleted, unreadable or changed file blocks the launch and refreshes
   availability. No chat or process is created for a rejected confirmation.
9. Late responses must not bring Resume back after a change of project,
   directory, binding, task set or a newer scan. Parallel
   triggers of the same check are merged. Each result belongs to
   a specific project, configuration and request generation.

### Uniform producer naming convention

User decision 2026-10-09: the producer and NeKode use one naming
convention. There is no exchange of three work_item fields and no parser of their metadata
in the NeKode runtime. Existing data is adjusted once.

1. The Start prompt passes the actual full ref, the description and URL of the task, and
   the configured directory. Resume passes the full ref, the title, the handoff path
   and the instructions from the Resume section above. It does not require the producer to persist
   work_item_ref/id/adapter. The id and the adapter stay
   internal NeKode data for isolating Kanban operations and assignments.
   A missing directory does not block Start and is not set by default.
2. For a task with a safe full ref, the local `task_id` starts with
   its full normalized form, for example `nekode-30-kanban-handoff-availability`.
   The record directory keeps the task_id name, and the handoff the name `<task_id>.md`.
   A short description and a suffix tell records apart without shortening the ref. No
   separate handoff subdirectory is created, because the NeKode scan is shallow. A ref that does not fit
   the task_id limits is not changed arbitrarily. The producer reports
   that the convention cannot be applied; it does not start an alternative
   link through metadata. NeKode does not guess by title or content.
3. Existing data for Kanban tasks must follow the same convention.
   The one-time adjustment covers the record directory name, the task_id,
   the handoff name and references to these paths. Tasks from outside Kanban
   keep their own names. There are no exceptions for old Kanban records.
4. The producer does not derive the Harness directory from the app setting.
   Harness keeps `.agents/handoffs/<task_id>.md`, its validation,
   the link to the record and the create, replace and close cycle.
   For such a project, the configured NeKode directory must point to the same
   output directory. A mismatch does not start file copying.
5. NeKode compares the full ref with the name without the extension: a name matches if it
   equals the ref or starts with the ref and the `-` separator, ignoring
   letter case. A prefix only in the directory name is not enough.
   A configured directory corresponds to one Kanban project; files from
   different sources with an identical ref cannot be told apart by name alone.
6. Link handoff is not part of the current feature. The only way
   to link is a full ref matching the file name. A name that does not match
   needs a data adjustment according to the approved list.

Example names for this task:

```text
.agents/tasks/nekode-30-kanban-handoff-availability/task.md
.agents/handoffs/nekode-30-kanban-handoff-availability.md
```

The internal format of the record and the handoff and their validation belong to Harness.
NeKode does not need to know the task_id, phases, the Harness version or the record path.

### One-time data adjustment

Before the renaming, a list of the specific old and new paths and of the
references that need updating is made. A link to a task needs an exact
ref confirmed in Kanban or by the user; the title is not proof.
The list shows name collisions and records without a confirmed link.
The change covers only the approved list, not other tasks or projects.
After the change, the Harness validators check the record and the handoff, and NeKode recognizes
the file by its new name. No permanent migration mechanism is added to the app.

### Data, authorization and compatibility

- A new typed IPC operation accepts a projectId and a set of `{ itemId, ref }`
  of the loaded tasks. It returns `not-configured`, `error` with a message or
  `ready` with the availability of each task and warnings. Availability is
  a boolean, not a promise of a launch or a choice of a specific file.
- Main validates the project, the binding, the input identities and the current directory.
  The renderer does not name a disk path. The result contains no file content
  and no adapter configuration. Refs and paths never become shell code.
- The batch scan and `handoffCandidates` use the same matching
  and rejection rules. The list and the modal must not
  decide differently for the same file and task with the same snapshot.
- The existing limits apply: a shallow scan of regular `.md` files, without
  `README.md` and links, UTF-8 and a 1 MiB limit. Availability is session state,
  not a persistent task field, and needs no database migration.
- Reading the board writes nothing to the Kanban backend, to files or to
  Harness. The interface does not store manual handoff assignments.
  A launch still requires confirming the file and the agent in the modal.
- The producer change requires work in the Harness template source and its tests.
  Deploying it to a project must use the intended sync;
  the NeKode app does not edit the shared harness while it runs.
  The request to write this contract does not authorize changing it.

### Acceptance criteria and required verification

1. List and Board show Resume only for a task with a
   matched readable handoff. No configuration, an empty result, loading
   and a scan error do not render this control. Start is inactive exactly
   when Resume is visible for this task, in the List and Board views.
2. Configure handoffs is available without Resume. Configuring the right
   directory causes a new scan; a read error has a separate message and Retry.
3. The details and the Resume modal contain no Link handoff and no
   manual assignment flow. Choosing and confirming a matched candidate,
   Configure handoffs, Choose AI profiles and Refresh are still available.
4. For many tasks, the file adapter counters confirm one read of the
   directory and at most one read of each file per batch cycle.
   Sorting, collapsing, hover and a List/Board switch do not repeat the scan.
5. The tests cover a name with the full ref, NEKODE-2 versus NEKODE-20,
   no matching by title and metadata, several candidates,
   no manual assignment in the UI, and rejected files.
   A rejected file does not hide a valid candidate.
6. A change of directory, adapter or project removes the old result, and late
   responses do not bring the button back. A hidden session does not scan; a return
   and Refresh refresh availability.
7. Deleting or changing a file after the list or modal scan blocks
   confirmation without creating a chat and a process. There is no Resume without a path.
8. Both prompts pass the actual full ref, and Start also passes a naming
   instruction without secrets. The launch
   test keeps the single prompt argument and the current logging rules.
9. The Harness producer tests confirm the full ref prefix in the task_id,
   keeping the name on handoff-create and replace, and that the handoff name
   matches the task_id. The one-time adjustment has an approved list
   of changes and correct validation of records, handoffs and references.
   Tasks from outside Kanban do not get a forced Kanban prefix.
10. A smoke in real Electron uses local files and a test CLI:
    no file, creating a valid file and Refresh, choosing a matched
    file, deleting after the scan, and a project without Harness. The action bar regression
    does not change its existing Resume or paste-only / auto-send.

Service, IPC and renderer tests prove availability, errors and session isolation;
producer tests prove the naming convention. No automated test
needs contact with a model or a write to a production Kanban.

### Basis for the recommendation

- `src/main/services/handoffs/handoff-matcher-service.ts:96` (`filenameMatchesRef`) matches the full ref or the `ref-` prefix and rejects a longer ref such as NEKODE-20. The consumer contract allows only this path; parsing identity metadata is not part of matching.
- The `kanban:linkHandoff` channel does not appear in `src/shared/ipc-contract.ts`. `src/main/ipc/ipc-validation.test.ts:512` checks that it is absent. The only link stays a full ref matching the file name.
- `src/renderer/src/components/kanban/KanbanBoard.tsx:920` makes Resume depend on a successful scan and on handoff availability for the given task.
- The handoff directory is configured per project, and the file name comes from
  the task identifier; a name matching the full ref is a requirement
  of the consumer contract.
- The handoff template contains the task_id. The new contract does not require adding
  work_item_ref, work_item_id or work_item_adapter to the template.

## Kanban item editing amendment (user decision 2026-10-11)

This section is the NEKODE-41 contract. The decisions come from the user's answers
of 2026-10-11. It replaces the separate slug and title controls from the
"Navigation and appearance" section, items 1-2, and the sentences about a separate ref, a separate title
and a read-only preview in Goal, Behaviour 14, AC14 and
in `docs/UX-UI.md` §18. It does not change Start, Resume, the row height,
sorting or the ban on dragging. The board cache stays,
except for item 8 of the "New task" section.

### Goal

On the board and on the list, the user sees one task link, copies its
slug or address, adds a task and changes the status in the preview.

### Scope and exclusions

In scope: one underlined link on the card and in the row, a `Copy slug`
and `Copy link` menu, a `New task` form with the Status, Title and Description fields,
and changing the status only in the preview.

Out of scope: dragging between columns, editing the title, description
and priority, building the Plane address in the renderer, new IPC channels, a menu
on Start, Resume, the priority and the card background, and changing the sorting rules.

### Link

1. On Board and on List, one control shows `WorkItem.ref`, one space
   and `WorkItem.title`. The text is always underlined.
2. A click and Enter and Space open the existing preview. Start, Resume
   and the priority do not open the preview.
3. On the list, the link takes the flexible title space and is truncated.
   On the card, the link wraps in full. The preview still shows the full title.
4. The control's test identifier is `kanban-item-link-<ref>`. The separate
   `kanban-item-ref-<ref>` and `kanban-item-title-<ref>` disappear from the card
   and from the row.
5. Sorting by slug still compares `WorkItem.ref` alone.

### Copy menu

1. The menu opens with a right click on the link and with the context menu key
   or Shift+F10 when the link has focus.
2. The items have English labels: `Copy slug` and `Copy link`.
3. `Copy slug` writes exactly `WorkItem.ref` to the clipboard.
4. `Copy link` writes exactly `WorkItem.url`. When `url` is `null`
   or empty after trimming whitespace, the item is inactive and writes
   nothing.
5. A successful write, Escape and the pointer outside the menu close the menu.
6. A clipboard error stays visible. The interface does not present a failed write
   as a successful one.

### New task

1. The `New task` button is in the header when the board is ready and the preview
   is closed. It is on Board and on List.
2. The form under the header has the Status, Priority, Title and Description fields and
   the Create and Cancel buttons. There is no separate column field: the chosen status
   is the board column.
3. Status lists `board.states` in the adapter's order. The label is
   `state.name` and the value sent as `stateRef` is `state.id`.
4. The default status is the first state named `Todo`, ignoring letter
   case. When there is no such state, nothing is selected and Create is
   inactive.
5. Title is required. Create is inactive when the title is empty after trimming
   whitespace.
6. Description may be empty. An empty value or one made only of whitespace
   does not go into the request.
7. Priority defaults to `Medium` (NEKODE-205). Create calls `kanban:createItem`
   with `title`, `stateRef`, an optional `description`, and the selected
   `priority`. Choosing `None` omits `priority` from the request.
8. Success closes the form, removes the draft and inserts the returned `WorkItem`
   into the loaded board by `ref`, without a second copy. The view stays.
   The preview does not open. A `kanban:listBoard` response that was already
   in progress at the moment of this success keeps this ref when the snapshot does not
   contain it. A refresh started after the success still removes a ref that is absent
   from the snapshot.
9. An error keeps the form and the entered values and shows the error text.
   No local item is created.
10. Cancel, opening an item and switching Board or List close the form
    and remove the draft. Escape does the same when focus is in the form.

### Status in the preview

1. The preview has a Status list with the same states. The name of the
   confirmed item is selected.
2. When the current name is not among `board.states`, it stays an extra
   selected option.
3. A change calls the existing `kanban:updateItem` with only `stateRef` equal to
   the chosen state's `state.id`.
4. Success replaces this item with the returned `WorkItem` and keeps the preview
   open.
5. An error restores the confirmed state name and shows the error text.
6. The ref, title, description and priority in the preview stay read-only.
7. The card and the row have no status control.

### Errors

An IPC error is shown at the form or at the preview. There is no silent
switch to another state and no refresh that hides the error.

### Acceptance criteria

1. The card and the row have one underlined `ref title` link. A click opens
   the preview. Start, Resume and the priority stay separate controls.
2. A right click and the menu key on the focused link give `Copy slug`
   and `Copy link`. The first item copies the ref. The second copies `url`,
   and with an empty `url` it is inactive.
3. `New task` shows Status, Priority, Title and Description. The default status is
   `Todo` when such a state is on the board, and the default priority is `Medium`.
   Create requires a title and omits an empty description.
4. A successful create inserts the returned item into the column of the chosen status
   and closes the form. An error keeps the draft.
5. In the preview, a Status change calls the update with `stateRef`. Success
   keeps the preview and shows the returned state. An error keeps the previous state.
6. The card, the row and the form do not change the status other than through the
   Status field of the form or the list in the preview.

### Required verification

The board renderer tests cover the link, the menu, the form, the default `Todo`,
an empty title, an empty description, create success and error, and status change
success and error. They do not need the Plane network. The sentences of `docs/UX-UI.md` §18 about a separate
ref and title and about a read-only preview are corrected
in the stages that introduce these behaviors.

### Sources

- The user's answers of 2026-10-11: status only in the preview; a form with
  Status, Title, Description and a default `Todo`; one link that opens
  the preview; a `Copy slug` and `Copy link` menu.
- `KanbanCreateInput`, `KanbanUpdatePatch` and `WorkItem.url` in
  `src/shared/ipc-contract.ts`.
- The Plane item address is built by the adapter in `adapters/plane/plane_adapter.py`
  (`issue_url`). The renderer copies the ready field.

## Kanban row and review amendment (user decision 2026-10-12)

This section replaces, in the "Kanban item editing amendment (user decision 2026-10-11)" section, the single underlined `ref title` link, the `kanban-item-link-<ref>` identifier and the sentence that the priority in the preview stays read-only. It does not change the `New task` form, the `Copy slug` and `Copy link` menu, the ban on dragging or the rule that the status changes only in the preview.

A later decision of the same day keeps the whole-row highlight on hover. Hover underlines only the slug, the title, an enabled Start and a shown Resume. Only these elements have a click action.

Another decision of the same day removes the Board view and the List | Board switch. Only the list stays. The preview has two columns: the left one is three quarters wide and contains the ref, title and description, the right one is one quarter wide and contains Priority and Status. The Back button has the same style as Back to Projects and is in the header right after the Kanban label.

### Columns

1. On the list, the slug (`WorkItem.ref`) and the title are separate columns. At rest, no text is underlined. Hover underlines the slug, the title, an enabled Start and a shown Resume. The width of these controls is the width of the text, so a click outside the text does nothing.
2. The rows share the width of the slug column. The title is truncated.
3. Hover highlights the whole row. The underline is only on text that has an action.
4. A click, Enter and Space on the slug or on the title open the preview. A click on an enabled Start opens the launch confirmation. A click on a shown Resume opens the resume confirmation. A disabled Start, the priority text and the row background have no action and are not underlined.
5. The identifiers are `kanban-item-ref-<ref>` and `kanban-item-title-<ref>`.
6. The copy menu stays on the slug and on the title. It does not open on Start, Resume, the priority or the background.

### Priority in the preview

1. The preview has a Priority list: Urgent, High, Medium, Low, None, in the right column next to Status. The row shows the priority as text.
2. A change calls the existing `kanban:updateItem` with only `priority`. None sends `null`. An omitted field still changes nothing.
3. Success, error and the lock on a second change work the same as for Status. One preview save is in progress at a time, so Status and Priority do not overtake each other.
4. `KanbanUpdatePatch.priority` accepts a named priority or `null`. `KanbanCreateInput.priority` still does not accept `null`.
5. The Plane adapter treats a present `null` as `none`. A missing key leaves the priority unchanged.

### Text selection

1. The ref, title and description in the preview can be selected, despite `select-none` on `body`.
2. A right click outside a button and the list opens `Copy`. The item copies the selection from the moment the menu opened. An empty selection leaves it inactive.
3. Ctrl+C copies the current browser selection.

### Acceptance criteria

1. The row has a separate slug and title. Hover highlights the whole row and underlines the slug, the title, an enabled Start and a shown Resume. Only these elements handle a click. There is no Board view.
2. The priority changes only in the preview. The list does not have this control. Priority and Status are in the right column of the preview. This column is one quarter wide. Back has a border, the panel background and an icon, like Back to Projects, and is in the header right after the Kanban label.
3. None sends `priority: null`. A named priority sends that name and nothing else.
4. Selected preview text can be copied. An empty selection is not copied as a success.

## Kanban review Start and Resume buttons amendment (NEKODE-84)

An extension of the task preview (`KanbanItemReview`) with launch and resume buttons, introduced in task NEKODE-84:

1. The task preview (`KanbanItemReview`) has the Start and Resume controls (`ItemLaunchButtons` from `KanbanItemActions.tsx`) in the right column, above the Priority and Status fields.
2. Start is always visible, and disabled when Resume is active for the given task (consistent with the list row).
3. Resume renders only for a task for which the batch handoff check confirmed that a linked file is available.
4. A click on Start opens the launch confirmation (`onStart(item)`), a click on Resume opens the resume confirmation (`onResume(item)`).
5. The visual style of the controls is consistent with the list row (`text-ink` with `hover:underline` for active actions).
6. The context menu for copying preview text does not open on a right click on the Start and Resume buttons.
7. The test identifiers of the controls are `kanban-item-start-<ref>` and `kanban-item-resume-<ref>`.

## Kanban task comments and completion amendment (NEKODE-85)

An extension of the task preview (`KanbanItemReview`) with a comments section, and support for comments when closing a task, introduced in task NEKODE-85:

### Goal and scope

1. The task preview (`KanbanItemReview` in `src/renderer/src/components/kanban/KanbanItemReview.tsx`, split out of `KanbanBoard.tsx` in NEKODE-128) shows a `Comments` section in the left column under the description (`Description`).
2. Without comments, the section shows the text `No comments.` (like `No description.`).
3. With comments, a list is shown where each comment has:
   - the author (display name, email or user identifier from the project member map),
   - the creation timestamp (formatted for reading),
   - the comment text (safe text converted from HTML by the adapter's parser).
4. Fetching comments:
   - Comments are fetched lazily (on demand) after the task preview (`KanbanItemReview`) opens, through a new adapter action `listComments` with the `{ ref }` parameter and the IPC channel `kanban:getComments(projectId, ref)`, which returns `KanbanComment[]`.
   - This prevents a flood of HTTP requests (N+1) while the whole board loads (`listBoard`).
5. IPC contract types (`src/shared/ipc-contract.ts`):
   - `KanbanComment`: `{ id: string; author: string | null; text: string; createdAt: string | null }`.
   - A new channel in `IPC_CHANNEL`: `kanbanGetComments: 'kanban:getComments'`.
   - A method in `AppApi`: `kanbanGetComments(projectId: string, ref: string): Promise<KanbanComment[]>`.
6. The Plane adapter (`adapters/plane/plane_adapter.py`):
   - A new action `listComments(cfg, params)`: queries the Plane endpoint `/workspaces/{ws}/projects/{project_id}/work-items/{uuid}/comments/`, maps the author through `member_map(cfg)`, converts `comment_html` to readable text through `_DescriptionParser`, and returns an array of `{ id, author, text, createdAt }` objects.
7. Harness tools (`.agents/skills/kanban/` and `.agents/skills/task-close/`):
   - In `kanban_cli.py`: a new subcommand `comment <ref> <text>` (adds a comment through POST `/workspaces/{ws}/projects/{pid}/work-items/{uuid}/comments/` with `comment_html`).
   - In the `kanban` skill (`.agents/skills/kanban/SKILL.md`): documents the use of `comment <ref> <text>`.
   - In the task closing procedure (the `task-close` skill in `.agents/skills/task-close/SKILL.md`): a step is added in which, for tasks linked to Kanban (identified by the ref in the task name), the agent posts a comment that summarizes the main delivered changes (for example added/modified files, key delivery points) before closing.

### Acceptance criteria

1. `kanban:getComments` validates `projectId` and `ref`.
2. The Plane adapter's `listComments` action correctly reads the comments of the given task and returns normalized `KanbanComment` objects.
3. `KanbanItemReview` in NeKode fetches and shows the task comments; the empty state shows `No comments.`.
4. `kanban_cli.py comment <ref> <text>` adds a comment to the task in Plane and confirms the creation.
5. The `task-close` skill tells the agent to add a summary comment to the Kanban task after verification passes.

## Kanban Start without sending amendment (NEKODE-99)

Decyzja użytkownika 2026-10-22, zaktualizowana 2026-10-28 po usunięciu osobnego pola tekstowego: tekst trafia bezpośrednio do konsoli bez dopisanego CR. Sekcja rozszerza "Kanban task launch amendment" (Start) oraz "Kanban review Start and Resume buttons amendment" (NEKODE-84). Zwykły Start, Resume i menu kopiowania zostają bez zmian.

### Cel i zakres

Użytkownik uruchamia agenta dla zadania tak jak przez Start, ale polecenie zadania nie jest automatycznie zatwierdzane. Polecenie jest wklejane do konsoli nowego czatu; użytkownik je przegląda, uzupełnia i sam zatwierdza klawiszem Enter albo przyciskiem Send.

Poza zakresem: wykrywanie gotowości TUI agenta, zmiana treści polecenia Start, nowe pole profilu agenta. Wariant bez wysyłania dla Resume był poza zakresem NEKODE-99 i został dodany później przez [Kanban Resume without sending amendment](#kanban-resume-without-sending-amendment-user-decision-2026-11-12).

### Menu przycisku Start

1. Prawy przycisk myszy na aktywnym Start oraz klawisz menu kontekstowego albo Shift+F10, gdy Start ma fokus, otwierają menu w każdym miejscu, gdzie jest Start: wiersz listy i podgląd zadania (`KanbanItemReview`).
2. Menu ma dwie pozycje z angielskimi etykietami: `Start` i `Start without sending`. `Start` działa jak kliknięcie Start. `Start without sending` otwiera ten sam modal wyboru agenta w wariancie bez wysyłania.
3. Nieaktywny Start (widoczny Resume) nie otwiera menu. Escape, wybór pozycji i wskaźnik poza menu zamykają menu, tak jak menu kopiowania. Menu kopiowania podglądu nadal nie otwiera się na Start.

### Modal i uruchomienie

1. Wariant bez wysyłania ma tytuł `Start task without sending` i przycisk zatwierdzenia `Start without sending`. Wybór profilu, Cancel, Escape, Choose AI profiles, stan pusty i komunikaty błędów działają jak w zwykłym Start.
2. Main wykonuje te same kontrole co Start (projekt, powiązanie adaptera, aktualność zadania przez `getItem`, profil) i tworzy dokładnie jeden czat z tą samą nazwą i tożsamością (`taskRef`, nazwa agenta).
3. Agent uruchamia się z argumentami interaktywnymi, jak w New Chat: `interactiveArgs`, gdy profil je ma, w przeciwnym razie argumenty profilu bez elementu `{prompt}` ([new-chat-agent-menu](../new-chat-agent-menu/spec.md#interactive-profile-arguments-nekode-78)). Argumenty procesu nie zawierają polecenia zadania.
4. Main buduje polecenie tą samą funkcją co Start (Start.5) i zwraca je w wyniku uruchomienia. Renderer nie składa polecenia.
5. Po udanym uruchomieniu NeKode aktywuje nowy czat i wkleja polecenie do jego konsoli przez `PromptInjection` i xterm, bez dopisanego CR. Enter albo Send zatwierdza bieżące wejście terminala. Obsługa edycji i podziału wierszy należy do uruchomionego programu.
6. Ustawienie `handoffResume.autoSend` nie wpływa na ten wariant.
7. Gdy proces agenta nie wystartuje, obowiązuje istniejące zachowanie wstrzymanego uruchomienia (held launch) i ponowienia. Polecenie trafia do konsoli dopiero po udanym ponowieniu. Ponowienie używa trybu bez wysyłania.

### Dane i zgodność

- `kanban:launchTask` przyjmuje trzeci tryb `mode: 'draft'` z polami wspólnymi Start. Walidacja IPC i usługi odrzuca nieznane pola, tak jak dla `start`.
- `KanbanLaunchResult` zawiera opcjonalne `draftPrompt: string`, obecne tylko dla trybu `draft` przy `delivered: true`. Tryby `start` i `resume` nie zmieniają kształtu wyniku. Nieudany start (`delivered: false`) może zawierać opcjonalne `error` z zaklasyfikowanym komunikatem bezpiecznym dla użytkownika; brak pola zachowuje dotychczasowy komunikat zastępczy.
- Brak migracji danych i zmian profili. Uprawnienia jak w Start.

### Kryteria akceptacji

1. Prawy przycisk, klawisz menu i Shift+F10 na aktywnym Start w liście i podglądzie otwierają menu z `Start` i `Start without sending`; nieaktywny Start menu nie otwiera.
2. `Start` z menu zachowuje się jak kliknięcie Start.
3. `Start without sending` po zatwierdzeniu tworzy jeden czat, uruchamia profil bez polecenia w argv (z `interactiveArgs`, jeśli są) i wkleja polecenie Start do konsoli tego czatu bez dopisanego CR.
4. Wklejone polecenie jest identyczne z poleceniem zwykłego Start dla tego samego zadania.
5. Błąd spawnu daje held launch; po udanym ponowieniu polecenie trafia do konsoli.
6. Kontrakt IPC odrzuca `draft` z nadmiarowymi polami; `start` i `resume` działają bez zmian.

### Wymagana weryfikacja

- Testy jednostkowe usługi uruchomienia: argv trybu `draft` (z `interactiveArgs` i bez), zwrócone `draftPrompt` równe poleceniu Start, ponowienie.
- Testy walidacji IPC dla `mode: 'draft'`.
- Testy komponentów: menu Start (mysz, klawiatura, nieaktywny Start, podgląd), wariant modalu, wklejenie do właściwej konsoli po uruchomieniu i ponowieniu bez dopisanego CR.

## Task and file Resume sources (NEKODE-142)

### Authority and scope

This amendment was approved by the user on 2026-10-29 with the paired [Resume source contract](../handoff-resume-flow/spec.md#reusable-resume-sources-and-prompts-nekode-142) and three-stage plan. It supersedes Linking a handoff to a task, the handoff-specific parts of Resume, and Resume availability and handoff producer contract (NEKODE-30), including its old directory, file-name-only and no-taskctl restrictions. Historical producer requirements do not apply to every new source. Other board, profile, Start/draft, cache, editing, launch retry and auto-send rules remain in force. The paired contract's staged transition governs temporary legacy behavior.

The current user decision requires reusable application templates selected by project, with configurable source paths/file names and Resume instructions. The Harness template is one preset; generic file or custom command sources must not depend on it. No Harness sync or upstream edit is included in the product change.

### Matching and availability

1. Main discovers one inventory from the project's selected template and matches it against all loaded `{ itemId, ref }` identities. A Harness source matches the reported task `id`; a custom command source also matches its reported id; a file source uses its configured identity extractor (file stem or immediate parent directory). The full ref matches case-insensitively by exact equality or prefix followed by `-`. `NEKODE-2` does not match `nekode-20` or `old-nekode-2`. Titles, file contents and backend metadata do not create links. An arbitrary file name such as `progress.txt` can match through its configured parent-directory identity.
2. Resume is visible only after successful discovery with a matching valid candidate. Start remains available while unconfigured, loading, empty or failed. Backend status and handoff wait alone do not establish availability. Completed Harness tasks are absent, while archived unfinished records remain eligible; blocked task metadata is shown and the agent resolves the recorded blocker under its own workflow.
3. Without a selected template, show Configure Resume and open Project Settings at the template selector. A missing/incompatible Harness source shows an install/update error and Retry. Generic sources have their own file/command errors. No source falls back to the obsolete handoff directory or a different source kind. Errors never hide the loaded board.
4. Refresh on first Kanban activation, return to its tab, explicit Refresh, binding/template changes and changes of the loaded item identities. Coalesce concurrent triggers and perform at most one source invocation per cycle, never one per row. Hidden sessions do not scan. No scan on hover, sort, grouping or List/Board switching; no watcher or polling is added. Template edits invalidate every dependent project's previous inventory immediately.
5. Results belong to the project, adapter binding, template id/revision, item identity set and request generation. Stale results cannot restore Resume or populate another project's modal. A template shared by projects does not share their inventories or selection tokens.

### Modal and launch

Decision on 2026-10-30 (NEKODE-145): the Resume modal uses only the project's selected Resume template and automatically resolves the context for the selected Kanban item. It asks only for the agent profile. There is no Resume source selector or candidate radio group, and the task title appears only in the dialog header.

For Agent Harness copies of the same ID in distinct registered worktrees, the [worktree selection contract](../handoff-resume-flow/spec.md#agent-harness-worktree-selection) takes precedence. Require an explicit owner selection for these copies. The following ambiguity rule covers all other multiple matches.

After fresh discovery, exactly one matching candidate enables Resume and appears as read-only context with its identity and display path. Zero matches show `No resume context found for this task.` and disable Resume. Multiple matches show an explicit ambiguity alert listing every conflicting identity and display path, with instructions to correct the records or template and refresh. They disable Resume, never select the first/newest candidate, and never offer a manual choice. The board's Resume entry remains available for matching inventories so the modal can explain ambiguity. Refresh re-evaluates uniqueness and cannot retain an earlier candidate after the inventory changes. Discovery failures remain distinct from empty or ambiguous results. During scanning and launch, duplicate confirmation stays disabled.

The action-bar Resume picker still selects a task or file because no Kanban item has been chosen there. Both entry points use the same configured template and shared discovery/prepare interface. Unfinished Harness tasks remain eligible without a prior handoff; `awaiting_resumption` is metadata, not a filter or process-liveness signal. The Harness CLI owns record discovery and lifecycle; NeKode does not duplicate its record parser or lifecycle mutations.

Immediately before chat creation, main revalidates the current project, adapter item, agent profile, source/template binding and selected fingerprint using the shared source service. Re-run discovery and compare the selected entry and file content. An archive move, content change, completion, missing file, unreadable file or changed template requires a new choice; no chat or process is created on rejection. Unrelated inventory changes need not invalidate an unchanged selected candidate. The shared formatter uses the current saved template and selected display path, under the paired contract. It never inserts the full Kanban description into Resume by default.

A successful Resume launches one new chat of the selected profile using the existing single-prompt argv path and idempotent attempt mechanism. It does not depend on the action-bar auto-send setting. An undelivered Retry repeats source and template validation; a delivered attempt sends nothing again. Late responses, cancellation, double confirmation and project deletion retain existing guards. New task discovery never closes a task's handoff wait or calls taskctl handoff/resume; those actions belong to the agent after it receives the instruction.

Start and Start without sending retain the actual full ref, current description, URL and project instructions. Replace the obsolete request for a future handoff file and the configured-directory sentence with `Keep the full ref in the name of the local task record, following the project's instructions.` Start works without a Resume source and does not create or modify source files. Draft keeps its interactive argv and console injection behavior.

### Data, compatibility and verification

Typed IPC uses task/file candidate identities and opaque selection tokens instead of trusted renderer paths or handoff mtimes. Main owns the selected template and matching. The existing Kanban adapter protocol, backend data and profile storage do not change. Reuse the existing app_state store for application templates and project bindings; no new local Task entity or database schema migration is proposed. Old `project.handoffDir` values remain unused, not an automatic source conversion. The app does not rename or delete records, handoffs or historical manifests.

Tests must cover full-ref boundaries for both identity extractors and command ids; Harness interrupted and archived unfinished tasks; source errors distinct from empty success; one invocation per cycle; invalidation across shared-template projects; stale adapter/project/item replies; modal reopen and launch-time content changes; custom templates; single-argument safety, duplicate confirmation and Retry. Existing Start/draft/profile/cache regression coverage remains. Replace handoff-only fixtures with both generic-file and Harness-source fixtures.

NEKODE-145 tests cover automatic launch from one matching context, noninteractive identity/path display, zero and ambiguous matches without prepare/launch, refresh transitions between unique/ambiguous/empty states, blocked launch during refresh, unfinished tasks with and without a handoff wait, and unchanged action-bar task selection. This single-stage UI amendment requires targeted regression checks and final changed verification; it does not change the producer protocol, typed IPC, storage, or process launch contract.

For the original three-stage NEKODE-142 delivery, real Electron smoke must show matching Resume in List and Board, a candidate disappearing or changing before confirmation, a successful new fixture-agent chat with the selected prompt and project cwd, an undelivered retry, and Start remaining usable when discovery fails. It must not contact a model, change backend work-item state or mutate Harness lifecycle state. That delivery's final verification scope is full after all independently reviewed stages.

## Kanban Resume without sending amendment (user decision 2026-11-12)

### Authority and scope

User decision 2026-11-12: the Resume control on the board and in the item review offers a second launch variant that opens the chosen agent chat with the Resume instruction already in the console, unsent. This supersedes the NEKODE-99 exclusion "wariant bez wysyłania dla Resume". It extends the Start without sending amendment (NEKODE-99) and the Resume modal contract of the task and file Resume sources (NEKODE-142). Ordinary Resume, Start, Start without sending, the action-bar Resume picker, template editing, auto-send and the copy menu stay unchanged.

### Control

1. Resume appears as a split control: the main `Resume` action and an adjacent menu trigger with a chevron. Both are present wherever Resume is shown: the grouped list row and the item review, and only while Resume is shown for a matching valid candidate.
2. The main action keeps the existing behavior: it opens the regular Resume confirmation and launches with the prepared prompt in argv.
3. The menu trigger never launches by itself. It has the accessible name `Resume options for <ref>`, `aria-haspopup="menu"` and `aria-expanded`, and opens a menu with `Resume` and `Resume without sending`.
4. Row appearance: the trigger shares the row control height and the visibility of Resume. Review appearance: an inline trigger without an extra border, with the same hover underline affordance as Resume.
5. Pointer click, `Enter`, `Space` or `ArrowDown` opens the menu; `ArrowUp` and `ArrowDown` move between items; `Escape` closes it and returns focus to the trigger; an outside click, a context-menu gesture or item selection closes it. Opening this menu closes the Start menu and the copy menu, and opening either of those closes this menu. A menu for an item that stops being resumable closes with the Resume control.

### Modal and launch

1. `Resume without sending` opens the same Resume confirmation in its draft variant: title `Resume task without sending`, confirm label `Resume without sending`, and helper text `The instruction waits in the message field of the new session until you send it.` Agent-profile selection, read-only context, Refresh, Cancel, empty, ambiguous, warning, error and Configure states stay as in the regular Resume modal.
2. Main performs the same project, adapter item, profile, template binding and fingerprint revalidation as Resume. It creates exactly one chat with the same name and launch identity.
3. The agent starts with the interactive argv used by Start without sending: `interactiveArgs` when the profile has them, otherwise the profile args without the `{prompt}` slot. Process arguments contain no Resume instruction.
4. After a successful launch NeKode activates the new chat and pastes the prepared Resume prompt into that chat's console through the existing prompt injection, without an appended CR. Enter or Send submits the current terminal input; editing and line handling belong to the running program.
5. `handoffResume.autoSend` does not affect this variant.
6. A failed spawn keeps the existing held-launch behavior and Retry. The prompt reaches the console only after a successful retry, and the retry repeats the same draft mode.
7. A rejected revalidation delivers no prompt and creates no chat or process.

### Data and compatibility

- `kanban:launchTask` accepts a fourth mode `resume-draft` with exactly the `resume` fields, including `prompt`. Unknown or missing fields are rejected as before.
- `KanbanLaunchResult.draftPrompt` is returned for `resume-draft` only when `delivered: true`, carrying the same prepared prompt that `resume` would pass in argv.
- Normal Resume (`resume`), Start (`start`) and Start without sending (`draft`) keep their result shapes, argv and delivery. No storage, adapter protocol, profile or migration change. Authorization stays the same as Start and Resume.

### Acceptance criteria

1. Resume in the list row and in the review shows the main action and its menu trigger; the trigger disappears with Resume when no matching candidate exists.
2. The trigger opens a menu with `Resume` and `Resume without sending` by pointer and keyboard; `Escape`, an outside click and item selection close it, and `Escape` returns focus to the trigger.
3. `Resume` from the menu behaves exactly like the main Resume action.
4. `Resume without sending` opens the draft modal with the specified title, confirm label and helper text, and creates one chat that runs the profile without the Resume instruction in argv.
5. The prepared instruction is pasted into that chat's console without CR; the auto-send setting does not change it.
6. A held launch retried after a spawn failure pastes the instruction once, in `resume-draft` mode.
7. IPC rejects `resume-draft` with extra or missing fields; `start`, `resume` and `draft` behave as before.

### Required verification

- Unit tests: `resume-draft` schema and exact mode-field set; service argv with and without `interactiveArgs`, returned `draftPrompt`, absence of `draftPrompt` for `resume`, held-launch retry.
- Component tests: split control in the row and the review, menu pointer and keyboard behavior, menu absent without Resume, draft modal texts, paste into the addressed chat without CR.
- No new Electron smoke is required. Use targeted regression and final changed verification; real terminal send behavior stays covered by the existing draft evidence.

## Kanban title and description edit amendment (NEKODE-196)

User decisions of 2026-11-20. This section replaces, in "Kanban item editing amendment (user decision 2026-10-11)", the exclusion of editing the title and description and item 6 of "Status in the preview" for the title and description. It does not change Status, Priority, `New task`, the copy menus, Start, Resume, or the adapter protocol.

### Goal and scope

The user corrects a task's title and description from the review without leaving NeKode. The existing `kanban:updateItem` with `KanbanUpdatePatch.title` and `KanbanUpdatePatch.description` carries the write. No IPC channel, payload field, adapter action, or `local-file` schema changes. Rich-text editing and editing the ref are out of scope.

### Behaviour

1. The review shows `Edit` on the ref line of the left column. It is disabled while a review write is in flight.
2. `Edit` replaces the title and description with a form: `Title` (single line), `Description` (multi-line), a note, `Save`, and `Cancel`. The draft starts from the confirmed item; a null description starts as empty text.
3. The note reads `The description is saved as plain text. Formatting from the tracker, such as headings, lists, and links, is not kept.` The Plane adapter reads rich text as plain text (`html_to_plain_text`) and writes plain paragraphs (`text_to_html`), so saving a changed description replaces the tracker's formatting. The renderer does not know the backend, so the note is always shown.
4. `Save` is disabled when the title is blank after trimming. It sends only the fields that differ from the confirmed item: `title` as typed, and `description` as typed or as empty text when the draft is blank. A blank draft for an item without a description is unchanged. With no difference, `Save` closes the form without a write.
5. The write shares the single review write lock with Status and Priority. While it is in flight, the fields, `Save`, `Cancel`, `Escape`, Status, and Priority do nothing.
6. Success replaces the item by ref, closes the form, and keeps the review open on the returned item. A `listBoard` already in flight keeps the returned item, as for Status. A `local-file` write echoes the board revision.
7. Failure keeps the form and the draft and shows the typed error under the fields. A `local-file` revision conflict refetches the board without merging, as for Status.
8. `Cancel`, `Escape` with focus in the form, Back, opening another item, and a project change discard the draft.
9. The review copy menu does not open from the form fields.

### Acceptance criteria

1. `Edit` opens a form with the confirmed title and description; `Cancel` and `Escape` restore the read-only text without a write.
2. A changed title sends only `title`; a changed description sends only `description`; a cleared description sends empty text; an unchanged draft sends nothing.
3. A blank title cannot be saved.
4. Success shows the returned item in the review and the list; failure keeps the draft and shows the error.
5. Status, Priority, and `Save` stay locked while one review write is in flight.
6. The plain-text note is visible while editing.

### Required verification

Renderer component tests for `KanbanItemReview` (form, note, blank title, lock, Escape, copy menu) and `KanbanBoard` (changed-field patch, empty description, no-op save, Cancel, failure, lock, Back, `local-file` revision). No Plane network and no Electron smoke are required: the adapter `updateItem` path for `title` and `description` already exists (`adapters/plane/plane_adapter.py` `action_update_item`, `src/main/services/kanban/local-task-file.ts`).

## New task dictation and Ctrl+Enter amendment (NEKODE-223)

The New task form of Behaviour 14 gains a `Dictation` button, the F8 dictation shortcut, and Ctrl+Enter submission. The [dictation hotkey spec](../dictation-hotkey/spec.md) Behaviour 5-9 owns these rules; the rest of Behaviour 14 stays in force.

## Subtasks amendment (NEKODE-212)

User decision of 2026-12-10: the bundled Plane plugin supports parent and child work items in this task, so the feature works end to end on Plane without HARNESS-158. This section amends the normalized `WorkItem`, `kanban:createItem` and `kanban:updateItem`, the `kanban` manifest section of NEKODE-210 Behaviour 1, and the board, list, review and New task UI of Behaviour 14. Every other rule stays in force.

### Goal and scope

A user of a source that supports subtasks sees which task is a subtask of which, opens the parent or a child from the review, creates a subtask from its parent, and changes or clears a task's parent. Sources without subtask support, including `local-file`, look and behave as before.

Out of scope: more than one level shown at a time (the review shows the direct parent and direct children only), drag and drop to change the parent, Plane modules and epics (NEKODE-213), and the agent-harness CLI and adapter (HARNESS-158).

### Capability

1. The `kanban` manifest section accepts an optional `subtasks` boolean. Any other type gives the plugin status `Invalid` with the message `kanban.subtasks must be a boolean`. `KanbanAdapterInfo` gains `subtasks?: true`, present only when the manifest sets `subtasks: true`.
2. `local-file` never declares `subtasks`. Its document format and `schemaVersion: 1` do not change.
3. The bundled `plane` plugin sets `kanban.subtasks: true`.

### Data

4. `WorkItem` gains `parentId?: string`: the backend-native id of the parent item, present only when the item has a parent. A source without `subtasks` never yields it: main drops a `parentId` such an adapter returns.
5. Normalization: from a source with `subtasks`, `parentId` absent or `null` means no parent, a non-empty string is the parent id, and any other value is a protocol violation (`"parentId" must be a non-empty string or null`).
6. `kanban:createItem` accepts an optional `parentId` (non-empty string). `kanban:updateItem` accepts `parentId` as a non-empty string to set the parent or `null` to clear it; omitting it leaves the parent unchanged. `parentId` is a patchable field and counts as a change.
7. Main sends `parentId` to the adapter in the `createItem` and `updateItem` params only when the input carries it. When the bound source does not declare `subtasks` (including `local-file`), a `parentId` in the input fails with `unsupported` and the message `The "<source name>" task source does not support subtasks.`, before any adapter request or file write. An update whose `parentId` equals the updated item's own id fails with `validation` and the message `A task cannot be its own parent.`. To find the item's own id, main reads the item with the adapter's `getItem` before such an update; an error of that read is reported on the `kanban:updateItem` channel with its code and message.
8. Children are not a separate field: the renderer derives an item's children from the loaded board items whose `parentId` equals that item's `id`.

### Plane plugin

9. `listItems`, `getItem`, `createItem` and `updateItem` map Plane's `parent` field to `parentId` (absent when Plane returns no parent).
10. `createItem` with `parentId` sends `parent` in the POST payload. `updateItem` with a string `parentId` sends `parent: <id>`; with `null` it sends `parent: null`. A Plane error, such as a parent from another project or a cycle Plane rejects, surfaces through the existing error mapping.

### UI

All controls in this section appear only when the bound source declares `subtasks`.

11. List row: a subtask stands under its parent, see the [subtask tree amendment](#subtask-tree-amendment-nekode-325). When the parent is not among the loaded board items, the row has no parent above it and shows `Subtask` in secondary text beside its title.
12. Review, left column: under the title, an item with a parent shows `Parent:` and the parent's ref and title as a button that opens the parent's review. A parent missing from the loaded items shows `Parent: not on this board` without a button. Below the description, a `Subtasks` section lists the direct children by ref, title and status in board order, each a button that opens its review, followed by a `New subtask` button. With no children, the section shows only `New subtask`.
13. Review, right column: a `Parent` select under Status. Its options are `None` and the loaded items except the item itself and its descendants, labelled `<ref> <title>` in board order. When the current parent is not among those options (it is not on the board, or cyclic data makes it a descendant), the select shows it as one extra disabled option, `Not on this board` or its `<ref> <title>`, so the current value never reads as `None` and cannot be chosen again. Changing it sends `updateItem` with `parentId` (`null` for `None`). It shares the single review write lock with Status, Priority and Edit, and follows the same success, failure and `local-file` revision rules.
14. New task form: a `Parent` select with the same option labels, default `None`. When the selected parent leaves the loaded items while the form is open, the selection resets to `None`. `New subtask` opens the New task form with the reviewed item preselected as parent. Create sends `parentId` only when a parent is selected.
15. Keyboard and screen reader: the parent and child buttons are focusable and named by ref and title; the selects have visible labels.

### Errors and edge cases

- An `unsupported` or `validation` error from rule 7, or an adapter error, shows in the place the write was started (review or New task form), as for Status.
- A parent deleted or moved out of the board after load shows as rule 11 and 12 describe on the next `listBoard`.
- When the renderer cannot read the source capabilities (`kanban:adaptersList` fails), boards still render without subtask UI and the shell notice shows the error, or `Failed to read task source capabilities.` without a message. Main logs each invalid, unavailable or legacy plugin notice once while it persists, and again after it disappears and returns.
- A cycle that the option filter of rule 13 cannot see (for example a descendant outside the loaded items) is left to the backend; its error shows as above.

### Compatibility

- Adapters without `subtasks`, `local-file`, stored bindings and config keys work unchanged. No migration.
- `KanbanAdapterInfo`, `WorkItem`, `KanbanCreateInput` and `KanbanUpdatePatch` change only by the optional fields above.
- Start, Resume, the Start prompt, comments and `Teach agents` text do not change.

### Acceptance criteria

1. On Plane with the bundled plugin, an item with a parent stands under that parent in the list, and its review shows the parent and the parent's review lists it under `Subtasks`.
2. `New subtask` creates an item whose parent is the reviewed item, and the new item appears in the parent's `Subtasks` after the write.
3. Changing `Parent` in the review to another item or to `None` updates Plane and the board.
4. The `Parent` select never offers the item itself or its loaded descendants.
5. With `local-file` or a source without `subtasks`, no subtask text, section or control appears, and a `parentId` sent through IPC fails with `unsupported` without a write.
6. An adapter with `subtasks` that returns a `parentId` of the wrong type gives `protocol`.

### Required verification

- Manifest parser: `kanban.subtasks` true, false, absent and of the wrong type.
- Schemas: `parentId` in create (string only) and update (string or null, counts as a change).
- `adapter-protocol` normalization of `parentId`, and `KanbanService`: params forwarding, dropping `parentId` from a source without `subtasks`, `unsupported` before any request for `local-file` and a source without `subtasks`, and the own-parent `validation`.
- Plane plugin Python tests: `parent` mapping in both directions, `null` clears, without network.
- Renderer logic and components: children and descendant derivation, card and row text, review parent and `Subtasks` section, `Parent` select options and write lock, New task `Parent` select and `New subtask` preset, and the hidden state without the capability.
- Manual check against the maintainer's Plane instance in the running app (acceptance criteria 1-3), recorded in the task record.

## Kanban review Back placement amendment (NEKODE-244)

This section replaces the Back button placement in the Kanban row and review amendment (user decision 2026-10-12), both the decision paragraph and acceptance criterion 2, for the toolbar row. The task preview keeps the Back button's border, panel background, icon and accessible name `Back`; it is the first control in the toolbar row, before the new chat and Refresh controls in the ActionBar and before the `Tasks` heading in the standalone header.

### Acceptance criteria

1. While the Kanban task preview is open, the Back button is the first control in the toolbar row.

## Agent Harness Kanban profile and creation amendment (NEKODE-245)

### Goal and scope

A NeKode project can use the optional `agent-harness-kanban` user plugin delivered in Agent Harness `adapters/kanban` to read and change the same Plane or local-file board as that project's harness `kanban` CLI. The plugin resolves the opened project's configuration; NeKode supplies the project context and the existing generic Kanban UI. The Agent Harness project-configuration and Kanban contracts own backend resolution and board writes.

This section supersedes the earlier exclusion of harness configuration reads only at this external plugin boundary. It adds no bundled plugin, NeKode-owned parser for `.agents/project-profile.yaml` or `.agents/.env`, second backend selection source, IPC channel, stored secret, database field, or change to the built-in `local-file` and bundled Plane sources. Editing Agent Harness or its plugin is outside NeKode's implementation scope.

### Behaviour

1. The plugin has id `agent-harness-kanban`, host API 3, capability `kanban`, an empty `kanban.configSchema`, and `kanban.requiresProjectDirectory: true`. Install and enable it through the existing user-plugin flow, then select `Agent Harness Kanban` in Project Settings > Work items. The empty form has no Plane token or project-directory field. The distinct `agent-harness` id remains reserved for the bundled task-progress plugin.
2. NeKode invokes the plugin through the existing `kanban/<action>` protocol with the registered project's runtime-native `project.root` and an empty stored config. It does not inspect the harness profile or environment file, inject selection values from its own process, or substitute another source when the plugin reports an error.
3. With `kanban` in `<projectRoot>/.agents/project-profile.yaml`, that section alone selects the backend and, for Plane, the project. Plane credentials and connection values still come from `<projectRoot>/.agents/.env`. A profile-selected local board uses the repository primary worktree and needs no `.agents/.env`. Without the profile section, the legacy `.agents/.env` selection keeps working. CLI and plugin resolution therefore name the same backend and board before and after a documented legacy-to-profile migration.
4. A Local project uses its stored local root. A Windows-hosted WSL project uses its stored UNC root unchanged; NeKode neither translates it to a Linux path nor starts the plugin inside WSL. An SSH project keeps the existing `unsupported` result for `requiresProjectDirectory` and sends no plugin request.
5. The New task form preserves NEKODE-205 and its later amendments: the first state named `Todo`, ignoring case, is selected by default; an explicit `Backlog` selection is sent unchanged; Title is required; an empty Description is omitted; Priority defaults to Medium and None omits it; Create keeps the draft on failure. The source declares no subtask capability, so no Parent or Subtasks controls appear.
6. NeKode also forwards a plugin `createItem` call without `stateRef` unchanged. The harness plugin resolves that omission to the exact column named `Todo`, and resolves an explicit `Backlog` to the exact column named `Backlog`, case-insensitively. A missing or ambiguous required column fails before mutation; another column in the same group is never substituted.
7. After creation through NeKode, the CLI reads the same native id, ref and state. After creation through the CLI, NeKode reads that same card and state. This identity check applies to Plane and local-file. No `task.md` is created by filing a card.
8. A project already bound to `agent-harness-kanban` keeps that binding and board when selection moves from legacy `.agents/.env` keys to the profile. The binding needs no NeKode data migration. A project still bound to the retired legacy adapter id `agent-harness` instead installs and enables this plugin and is rebound explicitly; NeKode does not execute the retired adapter or copy its stored secrets.

### Failure and edge behavior

- Missing or invalid profile data, missing required legacy values or Plane secrets, an invalid local root, and an inaccessible or missing board produce a readable typed error in the existing Work items or board surface. The message identifies the configuration or selected resource without exposing a secret.
- An invalid profile never falls back to legacy selection. An invalid or unavailable selected backend never falls back to the other backend, the built-in local board, a bundled Plane project, or another worktree. A failed create performs no NeKode retry and keeps the entered draft.
- Configuration and write failures cross the existing plugin error mapping. NeKode does not convert them into an empty board or a successful write. Local-file lock, revision and readback guarantees remain those of the harness plugin; this amendment adds no mutual-exclusion claim for direct built-in `local-file` writes.

### Acceptance criteria and verification sources

1. In a real Electron build with isolated `NEKODE_USER_DATA`, install and enable the actual Agent Harness plugin, bind a Local fixture project, and verify Test connection, board reads, default Todo, explicit Backlog and the NEKODE-205 form behavior on both backends. Read each created card through the CLI and create through the CLI for the reverse NeKode read. Expected states and identity come from the Agent Harness Kanban contract, not from the implementation under test.
2. Exercise a direct plugin create without `stateRef` as well as the form default. On the Plane fixture, assert the outgoing create selects the exact Todo id rather than relying on a provider-side default. Cover missing and ambiguous Todo and Backlog columns without a write.
3. Start each backend with legacy `.agents/.env` selection, verify the working project, then move selection to the profile while retaining the binding and secret channel. Verify the same board identity before and after migration, profile precedence over conflicting legacy selection, and no NeKode storage migration.
4. Repeat the supported Local and WSL scenarios. WSL verification uses a real Windows-hosted distribution and its UNC project root; it does not claim SSH support. A harness-owned defect is reported to Agent Harness and leaves the affected acceptance unverified rather than being hidden by a NeKode fallback.
5. Cover missing configuration, invalid profile selection, a missing local board and a Plane secret failure with readable errors, no fallback and no mutation. Assert that secrets never appear in the NeKode form, logs, responses, argv or verification evidence.
6. Existing generic plugin-host, Kanban service and renderer tests remain the permanent regression suite for unchanged NeKode code. Add a focused permanent NeKode test only for an application-owned behavior changed by this task. External-plugin compatibility evidence records the harness and NeKode revisions, exact commands and exit results in the task record; tests never use the real application `userData` or a production board.

## Start and Resume task windows (NEKODE-278, user decision 2026-12-28)

Source: designs prototype `nekode`, section `task-launch`.

1. `task-launch.profiles`: both windows list the profiles selected in the project. The default one is preselected and carries `Default`; without a default the first is preselected.
2. `task-launch.no-profiles`: both windows follow the rule in the launch amendment above.
3. `task-launch.running`: Start task, also without sending, counts the project's open sessions whose `taskRef` equals the task ref, hidden ones included. One session shows `This task already has an open session. Start opens another one.` and `Go to the open session`. More show their number and `Go to the latest session`, the newest by creation order. The button closes the window and selects that session; it creates none. Start stays enabled. During a launch the button is disabled.
4. `task-launch.blocked`: a blocked record shows `Blocked: <reason>`. A state reported by the work record source wins; when the source reports none, the project's Task progress snapshot decides. The reason always comes from the valid, blocked snapshot entry with the same record id. Without a known reason the text is `Blocked`. NeKode does not parse Agent Harness records to find it, and a missing snapshot neither delays nor blocks Resume. Blocked is information only: Resume stays enabled. In the Resume task window a reason taller than 12rem scrolls inside its own block and the window does not grow with that reason. Line breaks in the reason stay, and the text above that height remains in the block. The work record list and the Task progress panel show the same words with no height limit. `designs.json` key `/task-launch` names the `nekode` revision whose rule `task-launch.blocked` states this limit.
5. `task-launch.updated`: the modification date of the record follows `Updated`, in local time, such as `Dec 5, 2026, 6:47 PM`. Comments use the same form.
6. `task-launch.record`: Resume uses the record found by the project's work record source, as defined above. Under `Work record` it shows the path, the blocker, `Next:` when the record has a next action, and the date.

## Task board prototype amendment (NEKODE-277)

Rules named `task-board` come from the designs prototype `nekode`, section `task-board`. User decisions of 2026-12-28 accept `task-board.open`, `task-board.details-toolbar` and `task-board.draft`. This section replaces earlier text of this document and of [Kanban list sections](../kanban-list-sections/spec.md) where they differ: only the ref and title open a task, disabled sort and search controls during the preview and while there is no list, the copy menu that leaves the focus on the title, Priority above Status in the preview, Back always returning to the list, and drafts removed on Escape, Back or opening another item. The toolbar microphone is in [Kanban AI dictation](../kanban-ai-dictation/spec.md).

1. A click anywhere in a row outside its buttons opens the task. A click that ends a text selection in the row does not (`task-board.open`).
2. A right click anywhere in a row outside its buttons, or Shift+F10 or the context menu key on the ref or the title, opens the copy menu (`task-board.menu`). `Copy link` of a task without an address is inactive and gives the reason in its tooltip and on click (`task-board.no-link`). User decision of 2026-12-28 (NEKODE-277): the menu takes the focus on its first active item, also after a right click. ArrowUp and ArrowDown move between the active items and around the ends, Home and End go to the first and the last; all of them skip an inactive `Copy link`, which a mouse click still reaches. Escape closes only the menu. Leaving the board closes the menu without moving the focus, and it stays closed when the board is shown again. After Escape and after a chosen item the focus returns to the ref or title the menu was opened from, or to the title after a right click elsewhere in the row. Tab closes the menu and does not return the focus. A failed copy leaves the menu open with its error.
3. Back, or Escape outside a field and a select, returns to the task from which this one was opened, else to the list (`task-board.back`). Escape first closes an open menu, dialog, drawer or Task progress panel and nothing else; after Task progress closes this way, focus stays in the details (`task-board.escape-order`).
4. The toolbar has no sort, direction or search controls while details are open; the query and sort return with the list (`task-board.details-toolbar`). User decision of 2026-12-28 (NEKODE-277): these controls are shown only while the task list is shown, so also not while the board loads for the first time, failed to load, has no tasks or has no usable source. A search without matches keeps them, and so does a load that keeps the old list, which leaves the focus in the search. When the list goes away under the focus of one of them, the focus moves to the board. A board up to 640 px wide shows no inactive Exh or /new (`task-board.narrow-toolbar`); the same holds for a home tab without a task list.
5. Fields are ordered Status, Priority, Parent in the details and in New task. In the details they save at once (`task-board.fields`). Title is marked `(required)`; without a title, Create and Save are inactive with the tooltip `Enter a title first.`; while New task dictates, Create is inactive with the tooltip `Finish the dictation first.` (`task-board.title-required`).
6. Escape in a form, or leaving it, keeps typed changes as a draft, separately for New task, New subtask of each task, and Edit of each task, and a message says so (`task-board.draft`). Drafts live in memory until the application closes or the project's task source changes. Saving the Work items settings with the same source and values only loads the board again; a newly typed secret counts as a change, because it cannot be compared. When a load closes the details with a changed Edit, the message names the task and says when it is no longer on the board. A row whose task has an unsaved edit shows `Draft` (`task-board.draft-mark`). Opening a form or task removes the message (`task-board.draft-notice`).
7. Saving an edit sends only the fields the user changed since Edit opened, so a kept draft does not revert a newer value of the other field.
8. Cancel in a changed form discards the draft and shows `Draft discarded.` with `Undo`, which reopens the form with the same values. The message lasts 10 s and stays while it has the pointer or focus. Without changes there is no message (`task-board.discard`).
9. The loading, error, empty, no-list and unavailable-plugin states are centred in the board with their button; when the page scrolls they start under the toolbar (`task-board.states`). A failed load has `Try again`. An empty board has the heading `No tasks yet` and points to New task.
10. New task and New subtask without a draft start with Status Todo, or the first status of a board without Todo, and Priority Medium (`task-board.new-defaults`).
11. Sorting by Priority in descending order starts with Urgent, and tasks without a priority come last in both directions.
12. After Create the search is cleared and the focus moves to the new task, or to its group when the group is collapsed.
13. Create, Save, a changed field and a copy each show a short confirmation, in the same place as the draft messages. When a message would overlap the notification toasts in the window corner, also ones shown later, it stands above them and stays there until it goes away (`task-board.message-place`). A failed write keeps its error where it is shown today and gives no confirmation.
14. Ctrl+Enter saves the Edit form under the same conditions as Save.
15. Without a saved sort the list starts with Slug descending, so the newest task is first. Without saved groups the Completed and Cancelled groups and the state named `Ideas` (in the Backlog group, ignoring case) start closed, and the others open. A saved value wins, also one with no closed group. Opening or closing one group saves the whole resulting set per project. User decision of 2027-01-02 (NEKODE-315).

## Subtask tree amendment (NEKODE-325)

The rules `task-board.subtasks`, `task-board.subtasks-fold`, `task-board.subtasks-context` and `task-board.subtasks-search` come from the designs prototype `nekode`. `designs.json` key `/task-board` names the revision. They apply to a source that declares `subtasks`. Other sources keep a flat list, with the same room before every row.

1. Inside a status group, subtasks stand under their parent, indented and joined to it by lines, at every level. The sort applies separately among the top rows and inside each family, so a parent always stands above its subtasks (`task-board.subtasks`).
2. A parent shows the number of its direct subtasks in every status, and the number in a Completed group when it is not zero: `1 subtask`, `2 subtasks, 2 done`. Cancelled subtasks count only in the first number. A parent whose subtasks are all in other groups shows the count without an arrow (`task-board.subtasks`).
3. The arrow beside a parent folds or unfolds its subtasks and does not open the task. Families start unfolded. The state lives in memory until the application closes or the project's task source changes. Returning from the details to the list, and creating a subtask, unfold every ancestor of that task (`task-board.subtasks-fold`).
4. When a parent is in another status or does not match the search, a quiet row with its ref, title and status name stands above its subtasks, without the arrow, Start, Resume and priority. A click opens the parent, and the row has the copy menu. It stands among the top rows in the place its own ref and priority give it. The group count and the search result do not count it (`task-board.subtasks-context`).
5. While a search filters the list, every family is unfolded and has no arrow. Clearing the search restores the earlier state (`task-board.subtasks-search`).
6. Every loaded task has exactly one full row, also when the parent data has a cycle. One task of the cycle then stands as a top row. Focus that returns to a task goes to its full row, never to the quiet row.

Tests own rules 1-6 at the list and board components. The look is compared with the full prototype by `scripts/visual-parity/tasks.mjs`.

## Plane rate limits during task launch

Start and Start without sending read the current card before creating a session. The bundled Plane plugin can prepare that read with one Plane REST request, including when its process has no cached data.

1. A plugin that declares `kanban.launchItem: true` implements `kanban/getLaunchItem` with `{ ref }` and returns `{ id, ref, title, description, url }` using the `WorkItem` field types. Main validates the result and matches `id` and `ref` against the selected card before it prepares the prompt. Sources without this capability use `getItem`. An error from a source that declares the capability is surfaced to the caller.
2. The bundled Plane plugin resolves the task directly by its human-readable ref and obtains the prompt fields and identity from that response. The launch read requires no requests for project metadata, states or workspace members. Resume continues to use its existing validation path.
3. Plane REST requests share their rate-limit state across bindings with the same API instance and credential. Requests observed to have exhausted the allowance are suspended until the reset reported by Plane. Given both a waiting launch read and waiting board reads, the launch read goes first. An active HTTP request may finish. Rate-limit state is isolated across instances and credentials and stays in memory. Credentials are excluded from logs and error payloads.
4. The plugin surfaces HTTP 429 as `rate_limited`. Error data may carry `retryAt`, the UTC Unix timestamp in seconds from a valid future `X-RateLimit-Reset` response header. Main validates the timestamp and passes it through the typed IPC error. If the time is unknown, the app offers manual retry without an estimated reset time. Board refreshes use the existing behavior for retaining previously loaded data on refresh failure.
5. In Start and Start without sending, a reset at most five seconds away allows one automatic retry of preparation. The dialog keeps the selected profile, shows when it will retry and allows Cancel or Escape during the wait. Closing the dialog cancels the pending retry. A longer wait, an unknown reset time or a second 429 keeps the dialog open for manual retry. A future reset time is shown when known. A failed preparation creates no session. A successful retry creates exactly one session. Writes and agent process launches are not automatically retried by rate-limit handling.

Verify the single-request path against a fake Plane API with a cold plugin. Inject 429 responses with short, long, missing and invalid reset times. Verify foreground priority and isolation with concurrent requests, and verify that cancellation, repeated rejection and recovery respectively produce zero, zero and one session. Run compatibility checks for sources that do not declare `launchItem` and for the existing Start without sending behavior.
