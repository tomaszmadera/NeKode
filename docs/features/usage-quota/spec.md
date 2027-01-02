# Usage quota

Status: Delivered (Stages 1-3 implemented, reviewed and fully verified; live provider reads not run). Amendment "accounts settings flow" (task `usage-accounts-ux`, rules 21-28) approved by the user on 2026-10-22; implemented, in review.
Path: `docs/features/usage-quota/spec.md`.
Target behavior for the optional module is defined in [NEKODE-316](#optional-usage-quota-module-nekode-316).
The source setup flow is specified in [NEKODE-319](#source-setup-by-service-nekode-319).
Amendment "account and agent refresh" (NEKODE-148): approved by the user on 2026-10-31, see the last section.
Amendment "refresh menu, error console and refreshable agents" (NEKODE-180): approved by the user on 2026-11-12, see the last section.

NEKODE-116 amendment (approved by the user on 2026-10-24): rules 21-28, acceptance criteria 15 and 18, and their verification text below use Sources and Adapters. For settings terminology these changes supersede the earlier accounts settings wording, including rules 1-3 and the L7 message; the live refresh amendment still owns collection and discovery. No removed reader is restored.

Current adapter model: protocol version 2 with a required live `refresh`, adapters only (no built-in readers), and the bundled Claude Code OAuth adapter. The amendment "Amendment: live refresh and Claude OAuth adapter" overrides the earlier rules it names in L9; `Local adapter contract` below shows the current interface with diagrams.

ElevenLabs removal amendment (approved by the user on 2026-10-24, PDH-13): remove only the bundled `usage-elevenlabs` adapter, its registration, packaging and dependent tests/documentation. The current shipped adapters are Claude Code and Codex. The ElevenLabs integration and stored data in Personal Data Hub remain. Historical Stage 3 approval below does not restore this adapter.

OpenRouter removal amendment (approved by the user on 2026-10-24, PDH-13): remove only the bundled `usage-openrouter` adapter, its registration, packaging and dependent tests/documentation. OpenRouter balance remains only in Personal Data Hub and Rainmeter; its PDH integration and stored data remain. Historical Stage 3 approval below does not restore this adapter. Generic balance metrics remain supported for user adapters.

## Goal

Show subscription and account allowances in one global panel, with an optional pinned meter on the title bar. Collection must be independent of project, chat, and agent profile. Missing or old data must remain distinguishable from zero usage.

This is the approved contract for NEKODE-90. On 2026-10-20 the user approved all three implementation stages: local panel and JSON import/export, Claude/Codex collection, and ElevenLabs/OpenRouter adapters. Codex remains explicitly experimental; provider access and CLI configuration changes require their separately described opt-in. No commit, push, worktree creation, or publication is authorized. Amendment approved by the user on 2026-10-21 (Stage 2 review): the Claude source is a per-session snapshot directory shared with the optional external harness format, and a global `Show usage quota` switch, off by default, controls the whole feature. Source research and its limits are in [analysis.md](analysis.md). Amendment approved by the user on 2026-10-21 (task `usage-bundled-adapters`): NeKode ships its usage adapters and the Claude snapshot writer with the app, `<userData>/usage-adapters` holds only user-added adapters, and the adapters directory setting is removed. Amendment approved by the user on 2026-10-22 (task `usage-accounts-ux`, user decisions recorded in `.agents/tasks/archive/usage-adapters-ux-analysis/analysis.md`): the settings show accounts instead of connections, through a service picker and a one-account editor; services declare their provider id; a JSON file account binds to a subscription chosen from the file; the Claude writer has no default directory and NeKode proposes its own; NeKode, an external harness, and any hosted aggregation service stay independent and connect only through adapters.

## Related requirements

- [Local setup and adapter protocol](usage.md), [JSON schema](schema.json), and [example observations](example.json) document the Stage 1 file integration. [Claude Code usage adapter](claude-code.md) and the [Codex adapter](codex.md) document the Stage 2 integrations. [OpenRouter removal](openrouter.md) and [ElevenLabs removal](elevenlabs.md) record the removed Stage 3 adapters.
- NEKODE-90: subscription quotas, optional integration, reuse of existing collection, provider adapters.
- [Product requirements](../../product/requirements.md): English UI and terminal-first agent execution.
- [UX/UI](../../UX-UI.md) and [design system](../../references/NeKode-Design-System.md).
- User-provided visual reference: local `tmp/nekode-prototype/Main.dc.html`, usage panel and toolbar. The dimensions and behaviours needed for implementation are specified below; a public clone need not contain that local export.

## Scope

Global `Usage` settings, subscription records, optional local adapters, normalized quota observations, cached rendering, pin persistence, opt-in JSON export, and the panel. Initial integrations: normalized JSON input, Claude Code session snapshot directory (with an optional status-line snapshot writer), explicitly experimental Codex app-server adapter, and OpenRouter account balance (historical scope, superseded by the removal amendment above).

## Non-goals

Model calls, prompt injection, scraping a terminal or billing website, billing mutations, top-ups, consuming reset credits, quota enforcement, token-based estimates of subscription percentages, arbitrary hosted no-code synchronization, plugin marketplace, and historical analytics. No changes to external harness collection or upload; reading a directory written by another tool is read-only reuse. NeKode ships no integration with a private or hosted aggregation service and no UI text names one or an external harness; such a service is reached through a user adapter (rule 18) maintained outside this repository, and NeKode sends no usage to it. Direct Command Code, AGY, and Grok adapters await separate source confirmation; imported observations can represent these subscriptions.

## Behaviour

### Configuration and identity

1. `App Settings > Usage` has a global `Show usage quota` switch, off at fresh install; a missing setting means off. While off, the title-bar button is hidden and the usage service schedules nothing: no file reads, processes, network requests, or export writes. Connections, pin, and cache are retained, and turning the switch on resumes them. `App Settings > Usage` stays reachable while off. It manages accounts globally; the UI calls them accounts and the stored contract keeps the name connection (`UsageConnection`). A connection has an immutable local id, user-facing account label, provider id, selected adapter, enabled flag, and adapter configuration. The user never types the id or the provider id (rule 23). Source type and supported capabilities appear under `Advanced` (rule 26). No adapter runs until the user saves an enabled account. The toolbar entry opens an empty state with `Configure usage` when none are enabled.
2. One connection represents one subscription/account scope, regardless of how many projects, chats, or profiles use it. The user assigns the account scope; do not infer identity from an executable name, email in a prompt, or model. Each quota has a stable id within that connection, including any provider bucket id. Configure one authoritative source per connection; one provider account is configured once, not through two services. Switching accounts or adapters invalidates its old data and pin target. Two different accounts remain separate, with distinct labels. A JSON file account binds to one subscription chosen from the file (rule 25); two accounts cannot bind the same file subscription.
3. Save/test configuration through main, one account at a time (rule 23). Native path pickers select JSON input and output files and the Claude snapshot directory. There is no adapters directory setting (rule 17). Show pending, success, and typed error states. A failed save preserves the form and previous working configuration. Disable/remove stops scheduling and cancels obsolete requests; late results cannot recreate the connection.

### Panel and toolbar

4. While `Show usage quota` is on, add a 32px-high `Usage quota` button to the title bar, after the brand, leaving native caption controls and a usable drag region. Interactive descendants use `no-drag`. At narrow widths the button may collapse to an accessible icon. The existing title-bar height stays unchanged.
5. Clicking toggles a panel anchored to the button, approximately 6px below the title bar. Width 400px, maximum viewport width minus 24px, maximum height to the bottom margin, vertical scrolling. Clamp the anchor inside the viewport instead of hard-coding the prototype's `left: 250px`. Header has `Usage`, a status slot for refresh messages (`usage-window.refresh`) that never shifts the list, an optional `Errors (N)` toggle, and `Close usage panel`. There is no source counter in the header. Outside click and Escape close it; focus enters the panel, remains within it while open, and returns to the trigger. The panel has an accessible dialog name and no drag region.
6. Rows show a freshness dot, a short limit name, the graphic, the value, and the reset countdown in one fixed-height line (`usage-window.dot`, `usage-window.labels`, `usage-window.stale`). The title bar shows the same freshness dot (`usage-window.chip`, `usage-window.aging`, `usage-window.stale`). In the panel each row begins with the freshness control (green dot for fresh, half-filled amber dot for aging, empty red ring for stale or unrefreshed), shows the limit name without its group prefix or trailing `window`, `limit`, or `Limit Remaining` (`Gemini Models Weekly Limit Remaining` becomes `Weekly`), and shows the reset countdown (no visible `↑ Npp` pace difference; pace remains in the graphic and screen-reader label). Data age and full limit name stay in the tooltip and accessible name (`usage-window.dot`, `usage-window.chip-tip`). There is no expandable keyboard-focus detail block. Unreported or unavailable limits have no row (`usage-window.unreported`). A single-subscription source shows one heading with its subscription label (its menu refreshes the whole source), unless another enabled source provides the same subscription, in which case it shows the source name (`usage-window.single`). When the only enabled source has multiple subscriptions and refreshes them individually, the source heading is omitted and headings, menus, messages, and errors use only the subscription label (`usage-window.only-source`). The `⋯` menu button is shown on hover over the source, on keyboard focus, when its menu is open, and always on touch screens (`usage-window.more`). A source whose last read failed, or that has errors and no visible value, has an `Error` mark at its heading; the cause stands only in `Usage errors` (E1). With no visible value it shows `No usage data yet` or `Unavailable`. Values kept after a failed read show the empty red ring, dimmed graphic, and `Not updated - <age>` in the tooltip and accessible name (`usage-window.kept`). After a failed read `Expired - refresh required` and `Age unknown` keep their text, because they name no age. Narrow layouts keep single-line rows without losing values or keyboard controls.
7. Use theme tokens with the reference dark palette as the visual target: panel `#151823`, border `#2f364e`, track `#232838`, fill `#8b7cf6`, current slice outline `#7dd3fc` drawn inside the slice so it never covers a gap, unused past slice `#ef4444` (behind pace is a loss to act on, not an amber notice; user decision 2026-10-22), pin background `#262b3f`. Panel radius 10px and shadow `0 20px 50px rgba(0,0,0,.55)`. Main labels use 12px monospace, percentage 12px bold, and secondary text 11px. Preserve contrast and focus indicators in every supported theme. Prefer existing tokens over adding equivalent hard-coded colours.
8. Known short windows show a bar, percentage, and reset countdown. A known fixed seven-day window shows seven equal elapsed-time slices anchored to that window, not the calendar week. A known monthly cycle splits its actual interval into four equal slices. Slices of one graphic have equal whole-pixel widths separated by exact 2px gaps; spare pixels stay after the last slice (user decision 2026-10-22). Use segmentation/pace only when cycle boundaries are known. Otherwise show a continuous percentage bar and known reset. A balance row shows currency and amount without a percentage bar. Do not fabricate 5h, 7d, monthly, or provider-specific rows.
9. Clicking a valid metric row pins it to the toolbar. Persist `{connectionId, metricId}` globally across restarts; highlight the selected row and expose `aria-pressed`. The toolbar shows, in order, that metric's freshness dot, full name, miniature graphic, value, and a chevron, without an icon or a data age (`usage-window.chip`). In narrow windows the graphic and the app name disappear first, then the limit name and the chevron; the dot and the value stay (`usage-window.narrow-chip`). Preserve a pin through refresh failures, with its explicit unavailable/old state. If the target is removed or changes identity, clear it and show the neutral `Usage` button. A pin request the service cannot accept (account removed, disabled, or changed in the same save, or the metric absent or unavailable) fails with an error naming the reason, which the toolbar shows; the previous pin stays. Do not silently select a metric to pin. Initially no metric is pinned.
10. Every configured source has a textual last-observation age and status available without relying on colour or hover. Known ages: up to 5 minutes fresh, over 5 through 60 minutes aging, over 60 minutes stale, matching the prototype's green dot, half-filled amber dot, and coral ring/dimmed row. The tooltip of the toolbar button has the name of the limit and its age, and so does its accessible name (`usage-window.chip-tip`). Errors and expired windows override a fresh badge; a recent file read cannot erase them. Tooltips add exact timestamp, account/scope, source, and reset details. The toolbar provides the same information in its accessible name or description.
11. Refresh retains existing rows and focus, shows `Refreshing usage...`, and deduplicates in-flight requests. Each connection succeeds or fails independently. With no observations show `No usage data yet`; with no source capability show `Unavailable`. Failure retains the last successful observation with its age and error, not a zero value.

### Collection and freshness

12. Main owns one scheduler and one cache per connection. While the application is visible, poll API/command sources at most once per 60 seconds, or less frequently if the adapter declares a larger minimum. Poll configured local JSON inputs at most once per 5 seconds. The pinned meter continues updating with the panel closed. Hidden/minimized windows pause polling; showing the app performs one due refresh. Shutdown clears timers and terminates child processes. Disabled/unconfigured sources, and every source while `Show usage quota` is off, produce no file reads or network/process activity.
13. Manual refresh may request an immediate read but obeys single-flight, adapter minimum interval, and provider backoff. After network/timeout failures retry at 60, 120, 240, then at most every 300 seconds. A rate-limit retry deadline overrides a shorter delay. Authentication, unsupported-version, and invalid-configuration failures of an automatic read suspend automatic retries until configuration changes or an explicit retry. A failed manual refresh never suspends or delays automatic reads (NEKODE-147, user decision 2026-10-31): its error stays on that account until the next successful manual refresh or a configuration change, and its provider retry deadline still limits the next manual refresh. One source cannot block another. Local JSON file sources (decision 2026-10-20): a missing input file and protocol, validation, or I/O failures are transient, not invalid configuration; automatic collection retries at the 5-second local cadence without growing backoff, and manual refresh skips failure backoff for that source while still obeying single-flight and the 5-second minimum interval. Invalid configuration for a file source means a path the settings validation rejects (not absolute, alias, or input/output overlap). Command and API sources keep the 60, 120, 240, 300-second schedule for protocol and validation failures.
14. Separate `observedAt` (when the source actually knew the value), `receivedAt` (when main accepted it), and `collectedAt` (when the adapter ran). Only `observedAt` determines data age. A poll of unchanged cached data preserves its observation time. If the source cannot establish observation age, set `observedAt: null`, display `Age unknown`, and do not claim fresh data. No guessing freshness from file mtime, adapter execution, or a changed reset countdown. Reject observation timestamps more than 60 seconds in the future. An older observation cannot overwrite a newer one for the same connection and metric; an age-unknown replacement cannot overwrite a dated observation for the same period without an explicit cache invalidation. An API response without an observation timestamp may use its completed GET time only when the endpoint represents a current snapshot, with this mapping documented by the adapter.
15. When the reset time passes without a new valid observation, that window becomes `Expired - refresh required`; retain its historical value as old data and exclude pace calculations. Do not advance the period or reset usage locally. Claude's documented status-line payload has no observation timestamp for quota, so Claude metrics use `observedAt: null` and report collection time separately. Repeated payloads cannot become fresh just because the status-line script ran. A missing/removed window is explicit unavailability, not zero. Independent writers use separate files; one collector owns each input.
16. (Superseded by the live refresh amendment, L6-L9.) The Claude source is a snapshot directory that holds one account's sessions. Each Claude Code session writes its own `<session_id>.json` by atomic rename: the raw status-line JSON written by another tool's status-line script, or the reduced document written by NeKode's setup (`session_id` and `rate_limits` only). A built-in reader (`claude-code-snapshots`, with the file cadence and retry semantics of rules 12-13) reads only `rate_limits` from at most the 256 most recently modified regular `*.json` files of at most 256 KiB each; modification time selects files and never sets freshness. It never writes to the directory. Per window, a later `resetsAt` wins; for the same `resetsAt` the higher `usedPercent` wins, because usage within one window does not decrease; a numeric `resetsAt` beats an unknown (null) one only while it is still in the future, and a value is kept across polls only for a window whose numeric `resetsAt` is still in the future (user decision 2026-10-21); a window absent or invalid in one file does not erase a valid value from another. Unparseable, oversized, or foreign files are skipped; a directory without any valid window yields `not_reported` unavailability. A missing directory whose parent exists is transient `io`. Several Claude accounts need separate directories; the reader cannot detect mixed accounts, so setup and documentation state this. Each Claude account is recorded once per computer: when another tool already records its usage, the user selects that tool's directory or adds that tool's adapter and does not install NeKode's writer. Setup refuses a second NeKode writer; it cannot recognise other recorders, so its preview prints the status-line command it would keep and states this rule.

### Bundled and user adapters

17. NeKode ships one usage adapter, Usage Quota (P11-P14). Installation does not copy it into user data.
18. Discovery lists the built-in readers, then the bundled adapters, then user adapters found one level under `<userData>/usage-adapters`. Only the named bundled directories are read, so other repository folders under `adapters/` never appear. A missing bundled directory is not reported as an adapter. A valid user adapter whose id equals a bundled adapter's id replaces that bundled adapter in the list; the bundled one is hidden. An invalid user manifest never hides a bundled adapter. Duplicate ids within the user directory, or a user adapter that reuses a built-in reader id (`usage-file`, `claude-code-snapshots`), stay disabled as duplicates. `Advanced` shows whether each adapter is built in, shipped, or user-added (rule 26).
19. A bundled adapter whose manifest command is `node` runs with the NeKode executable in Node mode (`ELECTRON_RUN_AS_NODE=1`), so it needs no separately installed Node.js. Settings show this as the executable. User adapters run their manifest command unchanged. The Claude snapshot writer is started by Claude Code, not by NeKode, so it keeps the setup script's `--node` executable (default `node`); its documentation names the bundled path to pass to setup.
20. A saved settings value from before rule 17 that contains `adaptersDirectory` loads without error and the value is ignored; the next save writes settings without it. The renderer cannot send `adaptersDirectory`. An account configuration holds only fields its adapter's current manifest declares. A stored field the manifest no longer declares is ignored for account identity and dropped by the next save; a field the renderer adds that the manifest does not declare is rejected. Field order never changes account identity.

### Sources settings flow

21. A source is one configured row: adapter, settings, and user-facing name (for example "PDH" or "Claude Max (work)"). An adapter is the program that reads quota limits. A source can report one account or aggregate several agents; it remains one stored `UsageConnection`. `App Settings > Usage` shows, in order: the `Show usage quota` switch with its explanation, `Sources`, `Write usage to a JSON file`, and collapsed `Adapters`. `Sources` starts with: "Each source reads quota limits through an adapter and shows them in the title bar. One source can report one account or, like a hub, several agents." Each saved source is one row with its name, adapter name, limit count (`1 limit`, `7 limits`), a textual status (`Disabled`, the current error message, `Last reading <age>`, `Last reading, age unknown`, or `No reading yet`), `Edit`, and `Remove`. Count the metrics in its retained snapshot, including unavailable or expired metrics; count neither agents nor configured sources. When no subscription has been received show `No limits yet`, not an invented zero. Preserve the existing observation-age calculation and error/disabled status precedence. `Remove` asks for inline confirmation, then saves immediately. With no sources the section shows the intro sentence and `Add source`. Settings call configured rows sources, and readers adapters; provider account names and adapter-supplied descriptions may still say account. Internal connection, subscription, and provider ids are not editable.
22. `Add source` opens `Choose an adapter`: one button per usable discovered adapter with its name, manifest `summary`, origin tag (`Built-in`, `Shipped`, or `Added by you`), and `Experimental` when declared. Origin follows actual discovery metadata; the current model has shipped and user-added adapters only (L6-L9), so no built-in option or tag is fabricated. Invalid adapters are not offered; `Adapters` lists them with their error. Choosing an adapter opens the source editor; `Back` returns without saving.
23. The source editor shows `Name` (optional, `settings-usage.name`; saving with a blank name defaults to the single subscription label or, when the source covers multiple subscriptions, the adapter name), `Adapter` (read-only adapter name), adapter description and configuration fields, `Enabled` (on for a new source), `Test`, `Save`, and `Cancel`. The adapter of a saved source cannot change; the user removes the source and adds another. The renderer generates the connection id (UUID) and never shows it. Main sets the provider id on save: the adapter's declared `providerId`, otherwise the adapter id; a provider id sent by the renderer is ignored. A source the save request leaves unchanged keeps its stored provider id, so a source saved before its adapter declared one changes only when the user edits it. A read must return the connection id; its provider id must equal the connection's provider id when the adapter declares one. `Save` stores only the edited source: the request contains the stored settings with that one source added or replaced, so unsaved edits elsewhere cannot exist. `Cancel` discards the editor. `Test` remains unavailable while `Show usage quota` is off (rule 12). This terminology change requires no settings, cache, pin, IPC, or adapter protocol migration.
24. (Superseded by the live refresh amendment, L6-L9.) The Claude Code editor proposes the directory `<userData>/claude-code-usage/<connection id>` for a new account; the user can choose another directory, such as one written by another tool. Saving or testing creates the proposed directory when it does not exist. `Copy setup command` copies the setup preview command (without `--apply`), filled with the shipped setup script path, the user's `~/.claude/settings.json`, and the chosen directory. The editor states: one directory per Claude account, and when another tool already records Claude usage on this computer, select its directory instead of installing the writer (rule 16). The writer and setup accept no default directory: `--dir` is required. Installed status-line commands already pass `--dir`, so they keep working.
25. (Superseded by the live refresh amendment, L6-L9.) The Custom JSON file editor picks the input file, then main reads it with the file adapter's bounds (only while `Show usage quota` is on, like `Test`, rule 12) and returns each subscription's id, provider id, and label, without metrics. One subscription is selected automatically; several show a choice; none, or an invalid document, show the error and block `Save`. The chosen id is stored as the optional `subscriptionId` configuration field, and an empty `Name` takes the subscription label. Reads select the subscription whose id equals `subscriptionId` (a connection saved before this rule uses its own id) and ignore the others. A file that no longer contains it fails as a transient file error (rule 13) naming the missing id; NeKode never rebinds to another subscription. Two accounts with the same input path and subscription id are rejected on save.
26. Collapsed `Adapters` lists every discovered adapter by origin (shipped, then user-added, retaining discovery order within each origin), with name, id, origin tag as in rule 22, directory path when present, source kind, capabilities, executable path/command and arguments, and any manifest error. It states that adapters are trusted executables that run with the user's permissions and offers `Open adapters folder`, which creates `<userData>/usage-adapters` when missing and opens it in the system file manager. Renaming the section does not change discovery or user overrides.
27. `Write usage to a JSON file` holds the export settings with its own `Save`, which stores only the export settings. Its explanation: "Other programs on this computer, such as dashboards or sync scripts, can read this file. It contains no secrets." It also keeps the separate-file and retained-file notes, and no sentence about hosted consumers. `Choose output file` has visible button styling using the existing settings border, padding, hover, and focus conventions. It remains a keyboard-operable native-file-picker action and does not save settings before the export save action.
28. NeKode-owned settings messages and source failures shown by main say source for a configured row and adapter for its reader, including save/remove notices, test prerequisites, missing adapters, validation, and secret-storage errors. Provider account terminology and adapter-supplied text retain their actual meaning. The L7 fixed legacy-source message becomes "This adapter is no longer available. Remove the source and add it again with a supported adapter." Its error code and retained cache/pin behaviour do not change. Removed built-in readers stay unavailable (L6-L9).

## Business rules

- Usage percentages describe provider-reported allowance, never context-window usage or a sum of session costs. Finite percentages are nonnegative; raw values above 100 remain visible if the provider supports overage. Clamp only graphic fill to `[0, 100]`. A nonpositive credit limit cannot produce a percentage.
- For known `[start, end)` intervals, elapsed proportion is `(now - start) / (end - start)` clamped to `[0, 1]`. Current slice and equal-use targets use that interval. Use absolute timestamps and actual interval lengths, not machine weekdays or a hard-coded month length. Re-render countdown and freshness locally without relabelling observations as new.
- Within a slice's lower/upper share, show no pace warning. Below the lower share, tint the unused past portion with the behind-pace red and expose the behind-pace difference accessibly (the visible right column always shows the reset countdown). Above the upper share, stripe future-slice consumption and expose `Ahead of pace` accessibly. Differences are percentage points rounded to a whole point. Tooltips and accessible descriptions explain the current segment outline, stripes, and tint as planning information for the full window. Expired windows and unavailable data have no pace advice. Stale or age-unknown observations of an open window keep pace advice because usage within a window never decreases (user decision 2026-10-22).
- Derive duration from an explicit provider contract or response. Codex `primary` and `secondary` do not intrinsically mean 5h/7d; preserve multiple `limitId` buckets. A reported reset plus an explicitly fixed duration can determine the start; a monthly reset alone cannot.
- OpenRouter balance is outside NeKode; its bundled adapter has been removed. Generic balance metrics from user adapters remain supported, with no invented period or percentage.

## Authorization

Only the trusted renderer can invoke typed usage channels. Main validates all input, configured ids, paths, versions, and payload bounds before mutation or adapter invocation. Do not weaken Electron isolation.

Adapters are trusted local executables, not a sandbox. Settings must show the executable and explain that enabling a plugin allows it to run with the user's permissions. Spawn only a manifest from a bundled adapter directory or from `<userData>/usage-adapters`, using an argument array with no shell. Secret values travel over stdin, never argv, diagnostics, exports, or response DTOs. Store configured API secrets encrypted with Electron `safeStorage`; if unavailable or decryption fails, show a configuration error and do not save plaintext or invoke the provider. Secret fields are write-only, with an explicit clear action.

(Superseded by the live refresh amendment, L6-L9.) Claude integration provides a read-only snapshot directory reader, an opt-in snapshot writer, and setup instructions. Users whose Claude usage another tool already records select that tool's directory, or add its adapter, and do not install the writer (rule 16). Installing software does not modify `~/.claude/settings.json`, existing status-line commands, agent hooks, or harness files. A separate reviewed setup action must preserve an existing status line and account mapping; a failed apply leaves neither changed settings nor a backup that blocks retry or removal. Codex reuses the user's configured CLI auth context without extracting tokens into NeKode. Do not call login/logout, start a model thread/turn, or change the account to obtain quota. API adapters make only documented metadata GET requests. The OpenRouter adapter has been removed; see the removal amendment above.

## Data / API

### Local adapter contract

Current contract (protocol version 2, amendment L1-L5). Every usage source is an adapter process; NeKode has no built-in readers. [usage.md](usage.md#local-plugin-contract) is the adapter author's guide.

```mermaid
flowchart TD
    UI["Renderer: Usage panel and settings<br/>window.app.usage"] -->|IPC request/response| S["main: UsageService<br/>one runtime and cache per account"]
    S --> D["Discovery"]
    D --> B["Bundled: usage-quota"]
    D --> U["User: userData/usage-adapters/*/usage-adapter.json<br/>(a valid user id replaces a bundled one)"]
    S -->|"scheduled: action read<br/>every max(60 s, minimumRefreshSeconds), backoff"| H["UsageAdapterHost"]
    S -->|"Refresh usage: action refresh<br/>at most once per 60 s, honours rate_limited deadline"| H
    H -->|"spawn without shell, request on stdin"| A["Adapter process"]
    A -->|"one JSON response on stdout, exit 0 or 1"| H
    H --> V["Validation: document schema, one subscription<br/>with the account id and provider;<br/>refresh: available metrics observed after request start"]
    V --> C["Cache userData/usage/observations.json,<br/>panel snapshot, optional JSON export"]
```

```mermaid
sequenceDiagram
    participant M as NeKode main
    participant A as Adapter
    participant P as Provider API or CLI
    M->>A: stdin {"protocolVersion":2,"action":"read"|"refresh","config":{...},"params":{"connectionId":"..."}}
    A->>P: live request (required for refresh)
    P-->>A: current values
    alt success
        A-->>M: stdout {"protocolVersion":2,"ok":true,"data":UsageDocument}, exit 0
    else declared failure
        A-->>M: stdout {"protocolVersion":2,"ok":false,"error":{"code":"...","retryAfterSeconds":n}}, exit 1
    end
```

A quota adapter manifest has `id`, `name`, `protocolVersion: 2`, `invocation: {command, args}`, `sourceKind` (`api` or `cli`), supported metric capabilities, `minimumRefreshSeconds`, and a bounded config schema (text, secret, boolean, choice, file path). A manifest with another numeric protocol version is listed as invalid (L1). Optional bounded text: a manifest `description` that settings show whenever the adapter is selected, before enabling (used for privilege explanations), a field `description`, and `errorActions`, a fixed next action per error code that main uses instead of its generic one. Optional service metadata (rules 22-23): `providerId` (same format as `id`), `summary` (at most 160 characters, shown in the service picker), and `experimental` (boolean). A manifest without them stays valid. The shipped manifests declare `providerId` `claude` and `codex` with a summary; Claude Code and Codex declare `experimental: true`. Discover the bundled adapters and one level under `<userData>/usage-adapters` (rules 17-18). List invalid manifests as disabled with an actionable error; resolve a user/bundled id collision by rule 18 and reject other duplicate ids, and the removed ids `usage-file` and `claude-code-snapshots` (L7), rather than selecting one unpredictably. No automatic downloads or global plugin framework.

One process per request: `{protocolVersion: 2, action, config, params: {connectionId}}`, where `action` is `read` for scheduled collection and `refresh` only for a manual `Refresh usage`. Every adapter implements both; `refresh` returns only values obtained from the provider during that request (L2-L4). Exactly one bounded JSON response: `{protocolVersion: 2, ok: true, data}` or `{protocolVersion: 2, ok: false, error: {code, message, retryAfterSeconds?}}`. Exit 0 for success, 1 for declared failure. Cap stdout at 1 MiB, stderr at 8 KiB, and execution at 30 seconds; terminate the process tree on timeout/cancellation. An adapter's internal deadlines, including version checks and cleanup, end before the host limit so its own typed timeout is reported. Main exposes sanitized error codes and messages, never arbitrary stderr or provider bodies. The Codex adapter handles its own bounded JSONL handshake and read internally, then closes app-server; it does not make app-server part of terminal ownership. Unsupported CLI versions fail explicitly. Never silently switch to an unofficial endpoint.

Failure diagnostics may include an optional `error.reason` selector. A manifest's optional
`errorReasons` maps at most 50 reason ids (`[a-z][a-z0-9-]{0,63}`) to a supported usage error
`code` and fixed nonempty `message` (at most 256 characters, no NUL). Main uses that message
only for an own manifest entry whose code matches the failure code. Missing, unknown and
mismatched selectors retain the existing per-code or generic next action. Main never displays
the selector or process error text. Existing manifests and protocol version 2 remain compatible.

### Normalized observation document

Version 1 JSON uses `schemaVersion: 1` and `subscriptions`, with no credentials. Each subscription includes `id`, `providerId`, `label`, `sourceKind` (`api`, `cli`, or `file`), `metrics`, and a source status. Connection ids bind inputs to configured account scopes; duplicate ids/metric ids are rejected. The file adapter selects the one subscription whose id equals its configured `subscriptionId`, or the connection id when that field is absent, and ignores the others (rule 25); the export contains every enabled connection. Labels and free text are bounded to 256 characters; documents have at most 100 subscriptions and 50 metrics per subscription. Document size is at most 1 MiB.

Each metric has `id`, `label`, `kind` (`window`, `credits`, or `balance`), `observedAt` (UTC ISO timestamp or null), `state` (`available`, `unavailable`, or `expired`), and the applicable values:

| Kind | Values |
|---|---|
| `window` | `usedPercent`, optional `periodStart`, `resetsAt`, `windowDurationSeconds`, and provider `bucketId` |
| `credits` | `used`, `limit`, `unit`, optional `periodStart`, `resetsAt`; percentage derived only for a positive limit |
| `balance` | `amount`, ISO currency code; no invented period |

An optional metric `providerId` (format of a provider id) names the provider of that one metric when an adapter aggregates several providers in one subscription; it has no visible effect and never changes the account's provider id check. All optional values use null when unknown. Available metrics require finite numeric values for their kind. Period timestamps are UTC ISO strings; end must follow start. Unavailable metrics have no numeric value and carry a bounded reason code. A failed read may retain an older successful metric in the service snapshot alongside the connection's current error. Reject malformed documents atomically without destroying the prior cache. Schema/version mismatch is an error. Producer observations may include `collectedAt` as a separate collection/receipt timestamp without implying freshness; main adds `receivedAt` and preserves collection time in its snapshot/export. Reimport never converts these into `observedAt`.

Use a dedicated shared contract imported by `ipc-contract.ts`. Proposed minimal methods are `usage:listAdapters`, `usage:getSettings`, `usage:saveSettings`, `usage:read`, and `usage:refresh`; settings DTOs contain secret-presence flags only. Rules 24-26 add three request/response methods: inspect a JSON input file (subscription ids, provider ids, and labels only), return the proposed Claude directory and setup command for a connection id, and open the user adapters folder. Main validates their input like every other usage channel. Reuse native dialog channels when sufficient. IPC updates remain request/response; while the app is visible a single renderer hook reads the in-memory snapshot at most once per 5 seconds and after refresh/configuration changes. Snapshot reads never trigger provider calls; main owns scheduling. Pause the hook when hidden and dispose it on unmount. Avoid adding a push channel without a demonstrated renderer need.

### Persistence and external consumers

Store the `Show usage quota` switch, connection configuration, and the pin under namespaced global `app_state` keys, with secrets encrypted and configuration saves transactional. New keys need no SQL schema migration. Persist last successful normalized observations in a bounded credential-free cache under `<userData>/usage`; on restart retain their original ages. Filesystem cache failure is reported and never prevents rendering an accepted in-memory observation.

The file adapter reads only its configured absolute input, validates size before parsing, and preserves producer observation times. Provide an example JSON and a public schema during implementation. Export is off by default; enabling selects an absolute output file. Main is its sole writer and atomically replaces a complete validated document using a temporary sibling and rename. Resolve real paths/parent directories, reject symlink/reparse aliases (including a dangling link at a not-yet-existing input path) and case-insensitive Windows aliases of any input or cache path, and reject input/output overlap before saving or writing. Do not overwrite an existing non-export file without an explicit replace decision. A failed export preserves the previous file and shows the export error independently from collection.

Export contains enabled subscriptions, source states, last known values, and timestamps. It contains no raw provider responses, account email, credential paths, terminal content, or secrets. The user-facing label is the only account description. Removing/disabling a connection removes it from the next export. Turning export off stops writes; retaining the last file is explicit in settings. A web/no-code service without local filesystem access needs separately configured synchronization; no upload or local HTTP server is part of this feature.

## Edge cases

No adapters, no account auth, missing/partial windows, multiple accounts, several Claude sessions of one account (including an idle session re-rendering older cached values), a Claude snapshot directory written by another tool or by NeKode's writer, a second NeKode writer, a JSON file with several subscriptions or without the bound one, a saved connection whose provider id differs from its service's declared one, overlapping limit buckets, expired reset, restart with old cache, future clocks, out-of-order observations, producer writing partial JSON, malformed/oversized files, stale API caches, request races after config changes, minimized app, narrow window, and missing pin target all preserve the rules above. Source errors do not close terminals or block normal application startup.

## Errors

Use typed `validation_error`, `not_found`, `protocol`, `timeout`, `auth`, `network`, `rate_limited`, `unsupported`, `config`, and `io` failures consistent with the shared error transport. A source error names the connection and a safe next action. Examples: `Sign in with the configured Codex CLI`, `Usage data unavailable for this account`, `Unsupported usage adapter version`, `Cannot read usage file`, `Usage export failed`. Retry deadlines are numeric and validated. Do not log provider bodies, token values, or status-line input (it includes session metadata).

## Acceptance criteria

1. At fresh install `Show usage quota` is off: no title-bar button and no collection; turning it off later stops all usage activity while keeping configuration. With the switch on and no enabled adapters, no collection occurs; `Usage` opens a usable configure state. Adding a valid JSON connection displays actual file values without an agent session or network request.
2. Multiple sessions/projects using one configured subscription show one set of meters; two explicitly configured account scopes remain distinct. Malformed/duplicate input ids cannot merge them.
3. The panel matches the compact prototype dimensions, graphics, pin highlight, and freshness markers at normal width, remains usable at narrow width and in every theme, and preserves native window drag/caption controls.
4. Keyboard users can open, navigate, pin, refresh, close with Escape, and return focus. All values, age, source errors, and pace meanings are available without colour or hover.
5. A pin survives restart and temporary failure; deletion/identity change clears it without selecting an unrelated source. Missing windows are never zero.
6. Fake-clock cases prove freshness boundaries at 5 and 60 minutes, age-unknown handling, preservation on repeated file reads, reset expiration, and rejection of older/future observations.
7. Seven-day and actual monthly intervals produce correct slices and percentage-point comparisons. Unknown intervals and stale data show no pace advice; durations/buckets are provider-driven.
8. Refresh is single-flight per connection, follows visibility/cadence/backoff rules, retains cached rows, isolates source failures, and ignores responses from obsolete configurations. Shutdown leaves no collector/app-server child running.
9. File import/export validates versions, bounds, paths, alias overlap, and atomic writes. Export is opt-in and excludes secrets and raw session/account metadata; failure preserves the previous export and accepted observations.
10. (Superseded by the live refresh amendment, L6-L9.) The Claude snapshot reader only maps documented subscription rate-limit fields from per-session files, handles absent windows, does not relabel repeated observations as fresh, and never lets an older session's values replace newer ones (later reset wins; same reset keeps the higher value). It works with a directory of raw status-line files written by another tool without setup, and otherwise through NeKode's writer, which preserves existing status-line behaviour under its separately reviewed setup. It does not read context percentage as quota.
11. The Codex adapter identifies itself as experimental, performs only initialization and read-only account/rate-limit operations, supports reported duration/multiple buckets, and fails clearly on incompatible CLI/auth. No thread/turn or account mutation is sent. Compatibility is verified against the installed CLI before enabling it on an account.
12. NeKode ships neither the OpenRouter nor ElevenLabs adapter: their source files, registration and packaged resources are absent. Their integrations and stored data in Personal Data Hub remain.
13. Persisted secrets are encrypted; missing encryption blocks secret save/use. No test logs, argv, export, or read DTO contains a configured secret. Existing projects, terminal lifecycle, Kanban, and agent profiles retain behaviour.
14. A fresh packaged install lists the Claude Code and Codex adapters without copying files, and a configured bundled adapter reads without Node.js on `PATH`. A user adapter with a bundled id replaces the bundled one; an invalid user copy does not hide it. Settings have no adapters directory field, and settings saved with `adaptersDirectory` still load. The packaged app contains the Claude snapshot writer at the documented path.
15. A user adds a Codex, Claude Code, or user-added hub source through `Add source` and `Choose an adapter` without typing an id or provider id, and a read succeeds with fixture sources. The source editor exposes the adapter as read-only. A hub reporting seven metrics appears as one source with `7 limits`; singular, no-reading, retained-data/error, disabled, and unknown-age states follow rule 21. Saving, cancelling, or removing one source leaves the other stored sources unchanged. Picker origin and experimental tags match discovery; invalid adapters appear only under collapsed `Adapters`. Settings-owned text uses source/adapter, never connection or external harness names outside adapter details. The JSON export picker is visibly a button and keeps export-save isolation. Removed JSON file and Claude snapshot readers remain absent under L6-L9.
16. (Superseded by the live refresh amendment, L6-L9.) A JSON file with one subscription binds automatically; with several, the chosen one is read and the others are ignored; when the bound id disappears the account shows a transient error and does not rebind. Two accounts cannot bind the same file subscription. A connection saved before rule 25 still reads its file.
17. (Superseded by the live refresh amendment, L6-L9.) A new Claude Code account proposes and creates its NeKode directory and copies a setup preview command with that `--dir`. Setup and the writer refuse to run without `--dir`, and setup still refuses a second NeKode writer.
18. Collapsed `Adapters` shows every adapter's origin, directory, executable, and manifest errors, and `Open adapters folder` creates and opens `<userData>/usage-adapters`. A user adapter added there appears in `Choose an adapter` after reopening settings.

## Required tests

- Pure normalization and fake-clock tests for identity, bounds, age, intervals, overage, missing windows, and multiple buckets.
- Fixture-process host tests for manifest validation, success/error exits, protocol mismatch, timeout/tree cleanup, secret-safe argv/error transport, cancellation, and per-source isolation. No real credentials in fixtures.
- Service tests with temporary directories and injected clocks/host/state for scheduling, caches, config/pin transactions, encrypted-secret failure, atomic export, path aliases, input/output separation, and stale-response rejection.
- Adapter mapping tests with sanitized provider fixtures, including Claude repeats/absent windows, interleaved sessions with stale values, harness-format and reduced-format files, Codex JSONL handshake and multiple buckets. Document supported CLI versions and run a bounded opt-in compatibility read before any real-account enablement; fixtures alone do not prove live compatibility.
- Discovery tests for bundled-only, user-only, user override of a bundled id, an invalid user copy of a bundled id, user/built-in id collision, and ignored non-adapter repository folders. Host test that a bundled `node` adapter starts with the current executable in Node mode and a user adapter keeps its command. Settings tests for a legacy `adaptersDirectory` value and IPC rejection of the key. A packaging check that the built resources contain every shipped adapter and the writer.
- Renderer/component integration tests for user-observable panel, empty/error/loading states, pin/restart behaviour, focus, and keyboard controls. Avoid tests asserting CSS source text. Visual verification in the real Windows Electron app with isolated user data, fixture adapters, no credentials, all themes, and caption/drag controls.
- Amendment (rules 21-28): component tests for the account list, service picker, account editor, per-account save and remove, JSON file inspection with one, several, and no subscriptions, Claude directory proposal and setup command copy, export save, and `Advanced`; service tests for provider id assignment, file subscription binding and duplicate rejection, legacy connections, and the three new IPC methods; manifest tests for the optional metadata; setup and writer tests for the required `--dir`. Real-app visual check of the settings flow in the Windows Electron app with isolated user data.
- Final verification uses the recorded full command for this multi-stage integration, plus the Windows Electron smoke. Live provider reads are optional and require configured account access; record unavailable evidence explicitly rather than claiming those checks passed.

NEKODE-116 verification: component tests cover Sources copy, metric counts, retained/error/disabled/no-reading/unknown-age states, adapter picker tags, read-only Adapter, isolated source save/remove/cancel, collapsed Adapters diagnostics, export picker invocation and separate save, and source failure wording. Targeted service/shared tests cover any changed NeKode-owned error strings. A real Windows Electron visual check with isolated user data and fixture adapters verifies the settings flow and button appearance in supported themes, without live provider calls. This single-stage UI amendment uses the recorded changed final verification after affected tests and independent review; it does not repeat the original multi-stage integration scope.

## Relevant SDD / ADR

[Architecture](../../architecture/sdd.md#current-implementation-obligations), [public project contract](../../development/project-contract.md), and the [Kanban adapter pattern](../kanban-adapter-interface/spec.md). No accepted ADR changes yet. The 2026-10-20 approval accepts the full three-stage scope and the documented integration limits; it does not establish live provider compatibility.

## Amendment: NEKODE-121 manual refresh feedback

Status: Option A approved by the user on 2026-10-23 (reply: `A`). This amendment extends rules 11 and 13 with visible feedback; their collection limits remain unchanged. Option B is out of scope.

Goal: every click on `Refresh usage` gives the user visible feedback, including when collection is skipped or the provider returns unchanged values. This amendment affects the global Usage panel, shared snapshot contract, and main-process collection service. It does not change provider reporting, adapter protocols, stored settings, cache/export document formats, or panel appearance beyond status text and the refresh button description.

### Option A contract

1. Keep rule 13, including adapter minimum intervals, per-connection single-flight, file-source cadence, and provider backoff. A manual refresh that reads no source reports, per source, when the next read is allowed; it is never silent.
2. Every `UsageConnectionSnapshot` includes `nextRefreshAt`: a UTC ISO timestamp when the connection's minimum interval or backoff deadline is still in the future, otherwise `null`. It describes eligibility for the next read, not the freshness of provider observations. An existing in-flight read is joined under single-flight rather than duplicated or reported as an interval skip.
3. Only the manual `refresh()` response includes `refresh: { read: string[], skipped: { connectionId: string, until: string, reason: 'interval' | 'backoff' }[] }`. `read` contains ids whose reads were started or joined and awaited, including failed reads whose errors appear in the connection snapshot. `skipped` contains enabled sources whose read was prevented by a deadline. `until` is UTC ISO; `reason` reflects the actual scheduling cause, not merely the presence of an earlier error. Ordinary snapshot reads contain no stale manual-result metadata. Disabled sources are excluded; the global off switch still prevents all collection.
4. The panel retains rows and focus while a manual request is pending and visibly reports `Refreshing usage...`. It reports completion even for unchanged observations, preserves source-specific errors, and reports each skipped account by its user-facing label, time remaining, and interval/backoff reason. A mixed result reports completed reads and skipped sources together. No enabled accounts produces explicit empty-state feedback. A rejected IPC request produces the existing visible error state. A skipped read never claims that cached observations are fresh.
5. A `role="status"` message remains available after completion and ordinary five-second snapshot polling does not erase the last manual result. Repeated clicks continue to produce feedback. The refresh button has a tooltip and accessible description with each waiting account's remaining delay, calculated from absolute deadlines; after a deadline it reports readiness rather than an expired positive wait. The button is disabled only while a request/read is in progress, not for the interval or backoff period.
6. The new metadata contains only connection ids, deadlines and fixed reasons, never configuration, credentials, raw provider responses, or additional persisted data. An unchanged upstream report retains its original observation age under the existing freshness rules.

### Acceptance and verification

- Before product edits, reproduce the original click behaviour in the real Electron app using PDH, and record the visible before/after-click state and whether a source read occurred. Use isolated user data. An unavailable PDH setup is missing evidence, not a passing reproduction; fixture adapters cannot be presented as PDH verification.
- `usage-service.test.ts` proves interval skips, exact eligibility boundaries and reads after the deadline, backoff reasons/deadlines, mixed results, joining an in-flight read without another adapter call, and absence of refresh-result metadata on ordinary reads. Existing suspended retry and file-source behaviour remains intact.
- `UsageToolbar.test.tsx` proves visible pending and completed states, interval/backoff and mixed-result messages, unchanged values, repeated clicks, accessible refresh descriptions, and retention of manual feedback across polling. Regression evidence includes a failing run before the fix.
- Verify the changed flow in the real Windows Electron app, repeat the PDH click scenario, run affected tests and recorded static checks, and obtain independent review of the complete stage diff. Existing source errors, keyboard focus and pin behaviour remain valid.

## Amendment: live refresh and Claude OAuth adapter

Status: Approved by the user on 2026-10-23 for task `usage-live-refresh`. User decisions in chat on 2026-10-23: manual refresh is a distinct adapter action that every adapter must implement as a live read; a live manual read is allowed at most once per 60 seconds per account; passive sources are removed; Claude usage comes from a bundled adapter that reads the Claude Code OAuth usage endpoint. This amendment supersedes the rules named in L9 and builds on the NEKODE-121 amendment, whose feedback contract stays except where L5 changes its deadlines.

Goal: a click on `Refresh usage` fetches each account's values from its provider during that click, not values that an adapter, another program, or a file already held.

### Adapter protocol version 2

L1. Manifests declare `protocolVersion: 2` and `sourceKind` `api` or `cli`. Discovery lists a manifest that declares any other numeric version as invalid with the error (a missing or non-numeric version gets the generic invalid-manifest error) "This adapter uses an unsupported protocol version. Update it to protocol version 2, which requires live refresh." An account whose adapter is invalid gets a `config` error and is not collected (existing rule 13 suspension). All other manifest fields are unchanged.

L2. The request is `{protocolVersion: 2, action, config, params: {connectionId}}` with `action` `read` or `refresh`; the response, exit codes, limits, and error transport are unchanged except `protocolVersion: 2`. Main sends `read` for scheduled collection and `refresh` only for a manual `Refresh usage`. Every adapter must implement both. For `refresh`, the adapter obtains every value it returns from the provider during this request; it must not return values from its own cache, a previous process, or a file another program wrote. For `read`, an adapter may use the same path. An adapter that cannot reach the provider fails with its typed error; it never substitutes older values.

L3. Main validates a `refresh` response: every metric whose `state` is `available` must have a non-null `observedAt` no earlier than the start of the request, compared at whole-second precision. `unavailable` metrics are exempt. A violation fails the read as `protocol` with "Usage adapter did not return a live refresh." and keeps the previous observation (rule 11). `read` responses keep the existing validation.

L4. An adapter's `observedAt` for a live read is the time the provider response arrived, unless the provider reports an earlier observation time. Rule 14 stays: a dated older observation cannot overwrite a newer one.

### Cadence

L5. Scheduled reads keep rules 12 and 13 for API and CLI sources: at most once per `max(60 s, minimumRefreshSeconds)`, with 60/120/240/300-second backoff and suspension on `auth`, `unsupported`, and `config`. A manual refresh starts a `refresh` for an account when at least 60 seconds have passed since the start of its last manual refresh and no provider retry deadline (`retryAfterSeconds` of a `rate_limited` failure) is pending. It ignores `minimumRefreshSeconds`, the growing backoff, and suspension, which matches the existing explicit-retry rule. Scheduled reads never start or extend this 60-second limit: a scheduled `read` only reads data the source already stored, while a manual `refresh` asks the source for a new measurement (user decision 2026-10-25). A manual refresh joins a `refresh` already in flight (single-flight); when a scheduled `read` is in flight, it waits for that read to finish and then starts its own `refresh`. A manual refresh reports a skipped account with reason `interval` for the 60-second limit and `backoff` for a provider retry deadline. `nextRefreshAt` is the earliest time a manual refresh may start for that account. Saving an account without changing its adapter or configuration (label or enabled change) keeps its 60-second and retry deadlines; changing the adapter or configuration resets them. A label change is a rename, not an identity change (rule 2): it keeps the account's in-flight read, observations, cache entry, and pin, and only the shown label changes. Disabling and re-enabling an account during a read cancels that read and keeps only the provider retry deadline. After any completed read, the next scheduled read is due `max(60 s, minimumRefreshSeconds)` after that read started.

### Removed passive sources

L6. Removed: the built-in `usage-file` reader, the built-in `claude-code-snapshots` reader, the `inspectFile` and `claudeSetup` IPC methods, the Claude directory proposal and setup command in the account editor, the `directory` config field type, and the protocol example `adapters/usage-file`. The JSON export (rule 27), `pickFile` for its output, and the normalized document format (`schema.json`, including `sourceKind: 'file'` in exported documents) stay.

L7. A stored account whose adapter id is `usage-file` or `claude-code-snapshots` loads without error, stays listed in settings, and is never collected. Its status and panel error is the fixed `config` message "This service is no longer available. Remove the account and add it again with a supported service." Its cached observations stay visible as old data and its pin is kept until the user removes the account. NeKode does not migrate such an account automatically. Discovery lists any adapter that declares one of these two ids as invalid, so no adapter can claim an account that is never collected.

L8. The Claude snapshot writer (`adapters/usage-claude-code`, packaged as `usage-collectors/claude-code`) is removed without a transition period or removal instructions: the user stated on 2026-10-23 that no one has installed it outside tests.

L9. Superseded: rule 3 (JSON input and Claude directory pickers), the rule 12 and 13 sentences about local JSON inputs and file sources, rules 15 (Claude status-line sentences), 16, 17 (the writer and `usage-file` sentences), 18 (built-in reader ids), 19 (writer sentence), 22 and 28 (built-in readers), 24, 25, the Claude and file paragraphs of `Authorization` and `Persistence and external consumers`, the protocol version and `read` paragraph of `Local adapter contract`, NEKODE-121 contract item 1 (minimum interval), and acceptance criteria 1 (JSON connection), 10, 15 (Claude Code and JSON file accounts), 16, and 17. Discovery lists bundled adapters, then user adapters.

### Claude Code usage adapter

L10. NeKode ships `adapters/usage-claude` as a bundled adapter (rule 17) with id `claude-code-usage`, name `Claude Code`, `providerId: claude`, `sourceKind: api`, `capabilities: ["window"]`, `minimumRefreshSeconds: 300`, `experimental: true`, and a summary. Its `description` states before enabling: it uses the Claude Code sign-in on this computer; it reads the access token from the Claude Code credentials file and sends it only to `api.anthropic.com`; the endpoint is not publicly documented and can change; it never refreshes the token or changes the Claude Code sign-in.

L11. Configuration: one optional `text` field `configDirectory` ("Claude Code config directory"), an absolute path; when empty, the adapter uses `CLAUDE_CONFIG_DIR` from its environment, otherwise `~/.claude`. One account per config directory; several Claude accounts use several config directories.

L12. One read, for both actions: read `<configDirectory>/.credentials.json` (at most 64 KiB), take `claudeAiOauth.accessToken` and `claudeAiOauth.expiresAt` (epoch milliseconds). A missing file or token fails as `auth`; an `expiresAt` in the past fails as `auth` without a request. Otherwise send exactly one `GET https://api.anthropic.com/api/oauth/usage` with `Authorization: Bearer <accessToken>` and `anthropic-beta: oauth-2025-04-20`, a 10-second deadline, and no other request. The adapter never reads or sends `refreshToken`, never writes the credentials file, and never logs or returns the token. The test base URL variable (`NEKODE_USAGE_TEST_BASE_URL`) replaces the origin only in unpackaged runs (existing host rule).

L13. Mapping: `five_hour` and `seven_day`, each with `utilization` and `resets_at`, become `window` metrics `five_hour` ("5-hour window", `windowDurationSeconds` 18000) and `seven_day` ("7-day window", 604800). `usedPercent` is `utilization`; `resetsAt` is `resets_at` normalized to UTC ISO with at most millisecond precision; `periodStart` is `resetsAt` minus the duration (business rule on explicit durations). `observedAt` is the response arrival time (L4). A missing or null object, or a null `utilization`, gives that metric `unavailable` with reason `not_reported`; a null `resets_at` keeps the percentage without period values. Other response fields are ignored. The document has one subscription with the connection id and `providerId: claude`.

L14. Errors: HTTP 401 and 403 are `auth` with the action "Open Claude Code and sign in again, then retry."; 429 is `rate_limited` with `Retry-After` seconds when present (at most 86400), otherwise 300; other non-2xx, an invalid body, or an unexpected shape is `protocol`; connection failures are `network`; the deadline is `timeout`. Messages never include the response body.

### Acceptance

- LA1. Every bundled adapter and the smoke fixture declare protocol version 2 and implement `read` and `refresh`; a version 1 manifest is listed as invalid with the L1 message.
- LA2. A manual refresh of an account with `minimumRefreshSeconds: 300` performs a `refresh` read right after a scheduled read, and 60 seconds after its previous manual refresh, reporting `interval` before that; a pending `rate_limited` deadline is reported as `backoff`; a suspended account is read. Scheduled reads still send `read` at the existing cadence.
- LA3. A `refresh` response with an available metric whose `observedAt` is null or older than the request start fails as `protocol` and keeps the previous observation.
- LA4. Settings offer no JSON file or Claude snapshot service and no Claude setup command; stored accounts of those services show the L7 message, are never read, and keep their cache and pin until removed. JSON export still works.
- LA5. The Claude Code adapter maps both windows with slices for the 7-day window, sends only the one GET with the two headers, maps missing or expired credentials, 401, 403, 429, network, timeout, and malformed responses as L12-L14, and never writes the credentials file or exposes the token in argv, stderr, errors, cache, or export.

### Verification

- Host tests: version 2 manifests, version 1 rejection, the `action` sent for scheduled and manual reads, L3 validation.
- Service tests with an injected clock: L5 eligibility at 59 and 60 seconds, retry deadline skip, suspended account read, scheduled cadence after a manual read, L7 legacy accounts.
- Adapter tests for every bundled adapter's `refresh`; Claude adapter tests against a local fixture HTTP server and a temporary config directory with sanitized credentials.
- Renderer tests for the service picker without removed services, the editor without Claude setup, and the legacy account message.
- Packaging check that resources contain `usage-adapters/usage-claude` and the L8 outcome.
- Real Windows Electron check with isolated user data and fixture adapters. A live Claude read needs the user's sign-in; record it as not run unless the user runs it.
- Before release, the maintainer confirms that Anthropic's terms allow this use of the Claude Code token. This is a release gate, not a stage gate.

## Amendment: partial refresh results (PDH-13)

Status: approved by the user on 2026-10-24 for task PDH-13 together with implementation in the
canonical NeKode adapter and Personal Data Hub. This amendment adds the `partial-refresh-v1`
transport, merge and retry contract. L1-L5 and the earlier rules stay unchanged; the whole-account
`retryAfterSeconds <= 86400` transport limit remains.

### Transport

- On a manual refresh the host sends
  `params: {connectionId, capabilities: ["partial-refresh-v1"], refreshSources?: string[]}`.
  `refreshSources` is an optional subset of the adapter's source ids whose provider retry deadline
  passed. Scheduled `read` requests stay `params: {connectionId}`.
- The adapter response keeps `protocolVersion: 2`, `ok: true` and the existing `data` document. It
  may add a top-level `refresh` object with `status` (`success`, `partial`, `failed`), `sources`,
  `requestId`, `measurementId` and `reportId`. Each source has `sourceId`, a terminal `status`,
  optional `errorCode`, optional `nextAllowedAt` and `windows`; each window has `metricId`, a
  terminal status, optional `errorCode` and optional `nextAllowedAt`.
- Terminal statuses are `succeeded`, `failed`, `timed_out`, `unsupported`, `unavailable`,
  `rate_limited` and `stale_observation`. `pending` and `running` are never final. Only a
  `succeeded` window supplies a metric value.
- The parser rejects unknown keys, duplicate source or metric ids, a metric that is not in the
  document, a metric omitted from the result, a failed window that carries a value, non-UTC
  timestamps and an inconsistent overall status. A missing `refresh` field stays valid: adapters
  without the capability keep the old transport, and NeKode keeps the L3 live-refresh check.
- An adapter that requires this capability must refuse an older host before creating remote work.
  The Personal Data Hub adapter returns a typed `config` failure and makes no HTTP request when
  `partial-refresh-v1` is absent.

### Merge and retry

- New succeeded values pass the existing L3 live-refresh check before merge. A failed source or
  window keeps the previous value with its `observedAt`, `receivedAt` and pin unchanged; the new
  typed failure is stored beside it. A failed window without history becomes explicit unavailable
  with no number. The last error never refreshes the retained observation.
- The typed result is kept on `UsageConnectionSnapshot.refreshResult` across automatic polls. It is
  persisted under `<userData>/usage`, keyed by the connection revision, so a restart keeps the
  display and the retry state. The export document contains no attempt metadata.
- Retry is per source. The next manual refresh selects only sources whose `nextAllowedAt` passed
  and sends them in `params.refreshSources`; sources without a deadline stay eligible. The
  account's 60-second minimum from L5 still applies before any adapter process starts. A source in
  retry does not block another source of the same account. PDH remains the final enforcer of the
  full provider deadline, including deadlines above one day and after a restart or token change.
- The UI shows the overall partial/failed result, one fixed line per source and window derived only
  from the closed status/error codes, the retry deadline and the original age of the retained
  value. It works without a previous value, keeps the last manual feedback across ordinary polling
  and does not rely on colour alone.

### Scope and verification

Scope: this shared contract, host, service, toolbar, canonical Personal Data Hub adapter and the
matching tests/documentation. No runtime copy, packaging change, publication or deployment.

Verification: parser and older-adapter compatibility, older-host refusal before POST, mixed
source/window results, retained dates and pin, per-source retry without blocking, the 60-second
minimum, a deadline above one day, restart persistence, L3, and accessible UI states. The
end-to-end proof runs a real adapter process against the test Personal Data Hub and a controlled
collector, then an isolated Windows Electron profile. A real provider source remains separate
evidence and requires the separately delivered host collector.

## Amendment: account and agent refresh (NEKODE-148)

Status: approved by the user on 2026-10-31 for task `nekode-148-usage-account-agent-refresh`. User decisions in chat on
2026-10-31: the panel groups metrics by account and agent, each group has its own refresh button,
and the global `Refresh usage` button is removed; the 60-second manual limit applies per account and
agent; agent selection uses the manifest field `refreshOptions: ["providers"]` and the request
parameter `params.refreshProviders`. This amendment changes rule 5 (header button), rule 6
(grouping), NEKODE-121 items 4-5 (one global button), L5 (the per-account 60-second limit) and the
`refresh()` IPC method. Every other rule, including the partial refresh contract (PDH-13) and the
NEKODE-147 failure rule in rule 13, stays.

Goal: the user refreshes one account, or one agent inside an account that aggregates several agents,
without asking every other account or agent for a new measurement.

Affected: users of the Usage panel; adapter authors (an optional manifest field and request
parameter); the Personal Data Hub `nekode-usage` adapter, which implements the parameter in PDH-18.

### Terms

- Account: one configured source (`UsageConnection`), the level-1 group.
- Agent: the effective provider of a metric, `metric.providerId ?? connection.providerId`. An account
  aggregates agents when at least one of its retained metrics declares `providerId`.
- Agent refresh support: the account's adapter manifest declares `refreshOptions: ["providers"]`.

### Panel

A1. The header keeps `Usage`, the source/refreshing summary and `Close usage panel`; it has no
`Refresh usage` button.

A2. Each account is a level-1 group headed by its label and a button with
`aria-label="Refresh <account label>"`. In an account that aggregates agents, rows are grouped by
agent in the order the agent first appears in the retained metrics; each level-2 group is headed by
the agent name (the provider id with its first letter in upper case, for example `Claude`). Other
accounts show their rows directly under the account heading, as today. Rows, pin behaviour, row
accessible names, refresh detail lines and the account error keep rules 6, 9 and the partial
refresh UI contract.

A3. A level-2 group has a button with `aria-label="Refresh <agent name> in <account label>"` only
when the account has agent refresh support. Without it the agent headings have no button and the
account button refreshes the whole account. Agents are known only from retained metrics, so an
account with no metrics yet shows only its account button.

A4. Each refresh button has a tooltip and accessible description with that group's state:
refreshing, `can refresh again in N s` from its absolute deadline (A9), or ready. This state comes from the current `UsageConnectionSnapshot` (`refreshing` and the group's `nextRefreshAt`), never from the retained manual result's `skipped[].until`: an automatic read can move the deadline after a manual skip, and only the skip message stays historical. A button is
disabled only while a refresh that covers its group is pending or in flight (an account refresh
covers all its agents); it is not disabled during the 60-second limit or a provider deadline. Other
groups' buttons stay enabled while one group refreshes. Rows and focus stay in place.

A5. The `role="status"` message reports the last manual request (NEKODE-121 item 4) and names its
target: the account label, or the agent name and account label. Pending text is
`Refreshing <target>...`. A skipped request names the target, the reason (`60-second limit` or
`provider backoff`) and the remaining time. Ordinary snapshot polling does not erase it; a new click
replaces it.

### IPC

A6. `usage:refresh` takes one required argument `{connectionId: string, providerId?: string}` and
returns the `UsageSnapshot` with its `refresh: {read, skipped}` metadata, as before. Main validates
the argument before collection: an object with only these keys, `connectionId` bounded like a stored
connection id (1 to 256 characters, no NUL), `providerId` in the provider id format. A missing, removed or disabled connection fails as
`not_found`; a `providerId` for an account without agent refresh support fails as
`validation_error`; a `providerId` that is not an agent of the account's retained metrics fails as
`not_found`. The no-argument form is removed; only the panel called it. `skipped` entries may carry
the requested `providerId`. When the operation returns a typed partial-refresh result, the response
also includes `refresh.result` with that operation's result before merging earlier source outcomes.
The status message uses this result, including source failures without windows; retained outcomes
from other operations stay in `UsageConnectionSnapshot.refreshResult` for per-source detail.

### Protocol

A7. A manifest may declare `refreshOptions`, an array of unique strings whose only allowed value is
`providers`. Any other value or shape makes the manifest invalid, like an unknown capability. When
the option is declared and the request selects agents (A9), the host sends
`params.refreshProviders: string[]` (1 to 20 unique provider ids) with `action: "refresh"` only,
next to `capabilities` and an optional `refreshSources`. The adapter refreshes only metrics of those
agents; with `refreshSources` it applies both filters (intersection). An agent the adapter cannot
refresh fails the whole request with a typed `config` error before remote work starts. Scheduled
`read` requests and adapters without the option never receive the parameter.

A8. A response to a request with `refreshProviders` must contain only metrics whose agent is in the
selection; otherwise the read fails as `protocol` with "Usage adapter returned metrics outside the
selected agents." and keeps the previous observations. The L3 live check and the partial refresh
parser apply unchanged.

### Limits and merge

A9. The 60-second manual limit is kept per account and per agent, in memory, measured from the start
of the manual refresh. An agent refresh starts only that agent's limit. An account refresh starts the
account limit and the limit of every agent it requested. For an account with agent refresh support:

- an agent may refresh when 60 seconds have passed since the later of its own last manual start and
  its account's last manual start;
- an account refresh selects the agents of its retained metrics whose limit passed. When all may
  refresh, or the account has no known agents, it sends no `refreshProviders`; when only some may,
  it sends those in `refreshProviders`; when none may, it is skipped with reason `interval` until the
  earliest agent deadline.

An account without agent refresh support keeps the L5 per-account limit. The account provider retry
deadline (`retryAfterSeconds`) and per-source `nextAllowedAt` deadlines still apply; for an agent
refresh only sources whose windows hold that agent's metrics count, and when all of them are blocked
the request is skipped with reason `backoff`. `UsageConnectionSnapshot.nextRefreshAt` is the
earliest time an account refresh can start any read. A new field
`UsageConnectionSnapshot.agents: {providerId: string, nextRefreshAt: string | null}[] | null` lists
each known agent's earliest manual start, and is `null` without agent refresh support. L5 rules on
saves, renames, re-enabling and scheduled reads apply to agent limits as they do to the account
limit.

A10. Single-flight stays per account. A manual request joins a refresh in flight that covers its
selection (a full account refresh covers every agent; an agent refresh covers that agent). Otherwise
it waits for the flight to finish, then applies A9 and starts its own refresh. A scheduled read in
flight is handled as in L5.

A11. A refresh with `refreshProviders` changes only metrics of the selected agents. Metrics of other
agents keep their values, dates and pin unchanged. Metrics of selected agents follow the existing
merge rules: a reported metric is accepted under rule 14 and L3, a failed window keeps its previous
value, and a metric the operation did not report is dropped only when the request had no
`refreshSources` subset. The stored `refreshResult` is merged as a subset result: a retained source
whose windows all occur in the new result is replaced, a source without windows is retained unless
the new result repeats its `sourceId`, and outcomes of unselected agents stay. A failed agent refresh
stores its error on the account (rule 13, NEKODE-147) and does not suspend automatic reads.

### Compatibility

No settings, cache, export, or pin migration. The bundled Claude Code and Codex adapters do not
declare `refreshOptions` and keep their behaviour with an account button. An older NeKode rejects a
manifest that declares the option as invalid, so PDH-18 ships the option only for NeKode versions
with this amendment. Requests without `refreshProviders` keep the earlier contract.

### Acceptance

- NA1. The panel has no `Refresh usage` button; every account has `Refresh <account label>`; every
  agent of an account with agent refresh support has `Refresh <agent name> in <account label>`;
  agent headings without support have no button.
- NA2. An agent refresh sends `refreshProviders` with only that agent and changes only its metrics;
  values, dates and the pin of other agents stay unchanged.
- NA3. Limits: an agent refresh 10 seconds after another agent's refresh of the same account reads;
  a repeat of the same agent within 60 seconds is skipped with `interval`; an account refresh after
  one agent's refresh sends only the other agents; an account without support keeps the
  per-account limit.
- NA4. A response with metrics outside the selection fails as `protocol` and keeps the previous
  values. A manifest with an unknown `refreshOptions` value is invalid.
- NA5. IPC rejects a missing argument, unknown keys, an unknown or disabled connection, a malformed
  provider id, a provider id for an account without support, and an unknown agent.
- NA6. Group buttons expose their own refreshing, countdown and ready states without colour; one
  group's refresh leaves other groups' buttons enabled; the status message names the target.

### Verification

- `adapter-host.test.ts`: `refreshOptions` manifest parsing and rejection; `refreshProviders` sent
  only on `refresh` with the option.
- `usage-service.test.ts` with an injected clock: A8 rejection; A9 eligibility at 59 and 60 seconds
  per agent and account, account refresh agent subset, `backoff` for blocked agent sources; A10
  joining and waiting; A11 merge and pin; `agents` and `nextRefreshAt` in the snapshot; adapters
  without the option.
- `ipc-validation.test.ts`: A6 argument validation.
- `UsageToolbar.test.tsx`: NA1 and NA6, keyboard access to every button, status messages.
- `docs/features/usage-quota/usage.md` documents `refreshOptions`, `refreshProviders` and the panel.
- Real Windows Electron check with isolated user data and a fixture adapter that declares the option.
  The Electron smoke with Personal Data Hub runs after PDH-18 ships; until then it is recorded as not
  run.

## Amendment: refresh menu, error console and refreshable agents (NEKODE-180)

Status: approved by the user on 2026-11-12 for task `nekode-180-usage-refresh-menu-errors`. The
amendment changes rule 5 (header actions), rule 6 (group headers), NEKODE-148 A2-A4 (inline buttons)
and the adapter response envelope. A6, A8-A11, the partial-refresh contract, the 60-second limits and
every other earlier rule stay unchanged.

Goal: the user refreshes one account or one agent from a group menu, reads failures in a console
that collapses after one minute and can be reopened, and a hub can declare which agents have a real
refresh source. The Personal Data Hub adapter already returns `refreshableProviders`; NeKode ignores
it today. The matching PDH manifest change is blocked until this NeKode contract ships.

### Panel and menus

M1. The panel header keeps `Usage`, the source/refreshing summary and `Close usage panel`. It has no
refresh action. It adds an `Errors (N)` toggle only while the error console has at least one current
message. The inline `↻` buttons of NEKODE-148 A2 are removed.

M2. Each account and agent group heading has a menu trigger: a visible `⋯` button with
`aria-haspopup="menu"`, `aria-expanded` and an accessible label naming the group. Right-click,
`ContextMenu` and `Shift+F10` on the heading open the same menu at the pointer or the heading. The
menu is part of the panel, not the page, and opening it does not close the panel.

M3. The account menu has `Refresh <account label>` only when its refresh action is available: the
refreshable list is unknown, or it is known and non-empty. The agent menu has
`Refresh <agent name> in <account label>` only for an agent in the known refreshable list (R3). A
group without a refresh action shows one disabled item naming the reason (for example
`No refresh source in the Hub`) instead of inventing an action. The menu refreshes one account (all
eligible agents) or one agent; there is no cross-account refresh.

M4. A menu item is disabled only while a refresh that covers its group is pending or in flight (an
account refresh covers every agent). It stays enabled during the 60-second limit and a provider retry
deadline, as A4 requires; a click reports the skip in the status message. Its accessible description
is the existing group state: refreshing, `can refresh again in N s` from the absolute deadline, or
ready. Other groups' menus stay usable while one group refreshes.

M5. Menu keyboard: focus moves to the first item; ArrowDown/ArrowUp/Home/End move within the menu;
Escape, Tab and an outside click close it and return focus to its trigger. Enter or Space runs the
focused item and closes the menu. The panel's focus trap includes the open menu. Rows, pin state and
focus outside the menu stay in place.

### Error console

E1. Every current failure is shown in one labelled `Usage errors` region: each account's current
error, failure and retry lines from the per-source/window refresh detail, `cacheError`, `exportError`
and a rejected IPC request. Successful source and window lines are not errors and stay out of it.
Each account block keeps only its short `Error` mark and freshness; the error text stands only in the
console (user decision 2027-01-02). A line names the limit as its row does, for example
`ChatGPT in PDH: ChatGPT weekly failed (network error).`, and says `all limits failed` when the source
lost every limit of its one subscription.

E2. The console is expanded when its set of messages becomes non-empty or a message with new content
appears. It collapses automatically 60 seconds after expansion or after the last new message. The
user can close it immediately with `Close usage errors` and reopen it through `Errors (N)`;
reopening restarts the 60-second timer. Collapsing deletes nothing: source errors, `refreshResult`,
manual status and rows stay available, and the next new message expands the console again.

E3. The manual `role="status"` message and normal rows stay outside the console and are not
auto-closed. The console is a labelled region with readable text and scrolling inside the panel's
maximum height; it does not use one live alert per line. A concise status announces that new usage
errors appeared, without repeating every line. The console is keyboard reachable and readable
without colour or hover.

### `refreshableProviders`

R1. An adapter that declares `refreshOptions: ["providers"]` may add a top-level
`refreshableProviders: string[]` to an `ok: true` response for `read` or `refresh`. The array has 0
to 50 unique provider ids. Any other shape fails the read as `protocol` and keeps the previous
values. The field stays outside `data`, so the normalized document, cache document and JSON export
never include it.

R2. NeKode stores the last list received for an account with the same connection revision used for
`refreshResult`. A response without the field keeps the last list. A configuration or adapter change
clears it. The list survives an application restart.

R3. For an account with agent refresh support and a known list, the snapshot `agents` contains
exactly the listed provider ids with their manual deadlines, including an agent with no retained
metric. An empty list gives `agents: []` and no account or agent refresh item. An unknown list keeps
the current metric-derived behavior. The UI never invents a group for a listed agent without metrics;
the account item can still select it under R4.

R4. When the list is known, an account refresh sends `refreshProviders` only with listed agents whose
60-second limit passed. It omits the parameter only when the list covers every known agent and all of
them are eligible. It never sends an unlisted or known-unsupported agent. When a selection is sent
and more than 20 listed agents are eligible, it sends the first 20 in adapter-list order; the rest
stay eligible for the next click. If no listed agent is eligible, the request is skipped with
`interval`, or `backoff` when
provider deadlines are the only block. The per-agent limits, saves, renames, re-enabling and
scheduled reads keep A9-A11.

R5. A request for an unlisted agent fails as `not_found` before starting an adapter process. An
account request when the known list is empty fails as `unsupported` before starting a process. A
response to a request with `refreshProviders` still must contain only metrics of the selected agents
(A8). A manifest with `refreshOptions` and no `refreshableProviders` keeps the earlier behavior.

### Compatibility and verification

No settings, IPC, cache, export or pin migration. Adapters without the option are unchanged.
A stored cache without the new field loads as an unknown list. The PDH manifest declares
`refreshOptions` only after this contract is released, in a separate PDH task.

Required tests: `adapter-host.test.ts` for valid, duplicate, malformed, oversized and missing lists;
`usage-service.test.ts` with an injected clock for storing the list, keeping it on a missing field,
clearing it on configuration change, restart, account selection, an empty list, an unlisted agent
and the 59/60-second boundaries; `UsageToolbar.test.tsx` for menu open by button, right-click and
keyboard, item states, per-group isolation, error-console expand, manual close, 60-second collapse,
reopen and new-message expansion, and the status/row retention. `docs/features/usage-quota/usage.md`
documents `refreshableProviders` and the menu. A real Windows Electron check uses isolated user data
and a fixture adapter that declares the option. The Personal Data Hub smoke stays not run until the
PDH tasks are delivered; it is missing evidence, not a pass. Final verification uses the recorded
changed command plus the Electron smoke.

## Amendment: subscription ownership and hard rename (NEKODE-191)

Status: approved on 2026-11-16 for task `nekode-191`. The user decided on 2026-11-16 that the change
is a hard rename without compatibility aliases, and that `OpenCode Go` is the subscription currently
reported by the `opencode` source. This amendment supersedes every earlier use of `agent`,
`providerId`, `refreshProviders`, `refreshableProviders` and `agents` in the usage domain. It does
not change collection scheduling, retry policy, pin behaviour, secret handling or panel layout.

Goal: usage describes a subscription, never the application that reads it. OpenCode, Codex CLI,
Claude Code and Personal Data Hub are readers or services. ChatGPT, Claude, Google AI, OpenCode Go,
Grok and ElevenLabs are subscriptions. A pinned row names its subscription, so a reader name cannot
be mistaken for a paid plan.

### Vocabulary

- Service: the adapter or reporting endpoint that produced a report, identified by `serviceId`
  (`codex-cli`, `claude-code`, `personal-data-hub`). A service is not a subscription.
- Subscription: the paid plan whose allowance a metric describes, identified by `subscriptionId`
  (`chatgpt`, `claude`, `google-ai`, `opencode-go`, `grok`, `elevenlabs`).
- Report: one adapter result bound to one configured connection. The stored settings still call a
  configured row a source and its reader an adapter.
- Reader: the local application or CLI an adapter uses (`Codex CLI`, `Claude Code`, `OpenCode`,
  `AGY`). A reader never becomes a subscription id.

### Protocol 3 and document schema 2

U1. Usage adapters use `protocolVersion: 3` and return `data.schemaVersion: 2`. A manifest with
`protocolVersion: 2` is listed as invalid with the actionable message "This adapter uses protocol
version 2. Update it to protocol version 3, which reports subscriptions." No process starts and no
value from it is read. No v2 alias, shim or silent translation exists.

U2. An `ok: true` response is
`{protocolVersion: 3, ok: true, data: {schemaVersion: 2, reports: [...]}, refreshableSubscriptions?: string[]}`.
The `refreshableSubscriptions` field stays outside `data`, as `refreshableProviders` did before.

U3. A report is
`{id, serviceId, label, sourceKind, status, subscriptions: [{id, label}], metrics: [...], collectedAt?}`.
The internal types `UsageSubscription` and `UsageDocument` become `UsageReport` and
`UsageReportDocument`; the document's `reports` array holds reports, while a report's
`subscriptions` array is label metadata for the subscriptions its metrics reference. `id` is the
connection id. `serviceId` is the manifest service id and equals the connection's
`serviceId` when the manifest declares one. `subscriptions` declares every subscription referenced by
this report, in display order, with a unique bounded id and a bounded label. A metric or
`refreshableSubscriptions` entry whose id has no declaration fails the read as `protocol`.

U4. A metric requires `subscriptionId` and must not contain `providerId`. The field names the
subscription that owns the allowance. The row heading and the pinned-row accessible label use that
subscription's declared label, for example `OpenCode Go`; they never derive a label by capitalising
the id. The metric label itself includes the subscription name, so a pinned row stays unambiguous
without its heading.

U5. A manifest uses `serviceId` in place of `providerId`. A manifest `providerId`, a metric
`providerId`, or a report without `serviceId` fails discovery or the read as `protocol`. The
`serviceId` format is the existing provider id format. The service check on each read stays: a report
whose `serviceId` differs from the connection's fails.

U6. `refreshOptions` uses `["subscriptions"]`. A request to refresh carries
`params.refreshSubscriptions: string[]` (1 to 20 unique subscription ids) in place of
`refreshProviders`. A response to such a request contains only metrics of the selected subscriptions;
other retained metrics keep their value, observation time and pin. The `unsupported:<subscription>`
result id uses the subscription id. The account and per-subscription 60-second limits keep the
existing semantics.

### Settings, IPC and stored data

U7. `UsageConnection` stores `serviceId` in place of `providerId`. `UsageApi.refresh` takes
`{connectionId: string, subscriptionId?: string}`. `UsageConnectionSnapshot` exposes
`subscriptions: {subscriptionId: string, nextRefreshAt: string | null}[] | null` in place of `agents`,
and `UsageRefreshRequest` uses `subscriptionId`. IPC channel names, `usage.enabled`, the pin key and
the `usage.settings` key stay unchanged.

U8. A stored settings document from 0.40 or earlier is read once for migration: `connections[].providerId`
is accepted only on load and written back as `serviceId`. No save, snapshot, export, error or log
emits `providerId` or `agents`. This single legacy read prevents loss of configured accounts; it is
not a compatibility contract for adapters or external callers.

U9. A cache document with `schemaVersion: 1`, `subscriptions` or `providerId` is discarded, not
converted. The next successful read repopulates it. A pin whose `connectionId` and `metricId` still
exist survives; a pin targeting a removed or renamed metric id is cleared under rule 9. The JSON
export writes schema 2 with `reports`, `serviceId`, `subscriptions` and `subscriptionId`; an old
export file is not reimportable. The removed file adapter stays absent.

### User interface

U10. Settings text says "One source can report one account or, like a hub, several subscriptions." The
Personal Data Hub config field is `Subscriptions` (comma-separated subscription ids such as
`chatgpt, claude, opencode-go`), not `Agents`. NeKode-owned errors, notices, tooltips, menu labels and
accessible names use `subscription`. Provider account names supplied by an adapter keep their
meaning.

U11. A source with multiple subscriptions shows its source heading and indented subscription headings in report order, with menus saying `Refresh <subscription label> in <source label>` (`usage-window.single`, `usage-window.only-source`). When that source is the only enabled source and refreshes its subscriptions individually, the source heading is omitted and headings, menus, messages, and errors use only `<subscription label>` (`usage-window.only-source`). A single-subscription source shows one heading with its subscription label (or the source name when another enabled source provides the same subscription), and its menu refreshes the whole source (`usage-window.single`). A disabled item says `No refresh source for this subscription in the Hub`. The no-source account item stays `No refresh source in the Hub`. The error console uses the same display names and never prints a service id or reader as a subscription.

### Shipped adapters

U12. The bundled Codex adapter declares `serviceId: codex-cli` and reports one subscription
`chatgpt` labelled `ChatGPT`. The bundled Claude adapter declares `serviceId: claude-code` and
reports one subscription `claude` labelled `Claude`. Their metric labels name the subscription, for
example `ChatGPT weekly` and `Claude 5-hour window`.

U13. The Personal Data Hub adapter is owned by the Personal Data Hub repository. It declares
`serviceId: personal-data-hub`, maps every Hub `subscription` record to `subscriptionId`, declares
the Hub subscription labels from the Hub response, sends `refreshSubscriptions`, reports
`refreshableSubscriptions`, and renames its `Agents` config field to `Subscriptions` (key
`subscriptions`). It never maps a Hub reader or application name to a subscription id.
The Hub change is task PDH-47 and ships in the same maintenance window.

### Hard-break behaviour

U14. A v2 adapter is invalid even when it would otherwise work. A saved connection whose adapter
becomes invalid stays listed with the adapter error, keeps its cache and pin, and is not collected.
The user updates the adapter or replaces it. A Hub deployment that still returns `agent` fields fails
the read as `protocol`; NeKode does not accept both shapes during a transition.

U15. The following identifiers disappear from the usage domain: `providerId` (usage),
`refreshProviders`, `refreshableProviders`, `UsageAgentRefreshState`, `agents` on a snapshot,
`refreshOptions: ["providers"]`, `agent-not-in-catalog`, `agent-outside-agents` and
`unsupported:<agent>` where the value is an application name. The replacement names use
`serviceId`, `subscriptionId`, `refreshSubscriptions`, `refreshableSubscriptions`,
`UsageSubscriptionRefreshState`, `subscriptions`, `refreshOptions: ["subscriptions"]`,
`subscription-not-in-catalog`, `subscription-outside-subscriptions` and
`unsupported:<subscription>`.

### Acceptance criteria

1. A Hub read that declares ChatGPT, Claude, Google AI and OpenCode Go shows those four headings and
   never a heading `OpenCode`.
2. Every metric in a valid document has a declared subscription label; a metric with no declaration,
   a `providerId` field or a label mismatch fails as `protocol` without replacing cache.
3. `usage:refresh` with `subscriptionId` refreshes only that subscription; another subscription's
   value and observation time stay unchanged.
4. A manifest with protocol 2 or `providerId` is listed invalid and starts no process.
5. Settings saved by 0.40 load with every connection, secret and pin intact and are written back with
   `serviceId`.
6. An old cache is discarded instead of relabelled; the next read shows correct subscription labels.
7. The JSON export uses schema 2 and contains no `providerId`, `agent` or application name as a
   subscription.
8. The bundled Codex and Claude adapters report `chatgpt` and `claude`; the Personal Data Hub adapter
   passes its process test against protocol 3 fixtures.
9. The panel, settings, menus and errors contain no usage-domain `agent` or `providerId` wording.
10. A real Windows Electron check with isolated user data and a fixture hub shows the four headings,
    a per-subscription refresh and a pinned OpenCode Go row.

### Required tests

- `usage-contract.test.ts`: schema 2 parsing, required subscription declarations, duplicate ids,
  missing labels, `providerId` rejection, refresh subscription ids, 20-id bound.
- `adapter-host.test.ts`: protocol 3 manifest, `serviceId`, `refreshOptions: ["subscriptions"]`,
  v2 rejection, `refreshSubscriptions` in the request, `refreshableSubscriptions` bounds.
- `usage-service.test.ts`: settings migration from `providerId`, cache discard, per-subscription
  limits, selection, retained other-subscription values, restart and rename.
- `UsageToolbar.test.tsx` and `UsageSettings.test.tsx`: subscription labels, group menus, empty
  list, no-source item, error console, config field `Subscriptions`, absence of agent wording.
- Adapter tests for Codex and Claude report `chatgpt` and `claude`; the Personal Data Hub adapter
  process test runs against protocol 3 fixtures.
- Real Windows Electron check with isolated user data; live Hub read and refresh only after PDH-47
  ships.

## Usage adapters as plugins (NEKODE-211)

Maintainer decisions of 2026-12-08. This section replaces the one-process-per-request host: rules 17-19, the Authorization sentence about spawning manifests from adapter directories, the manifest and transport paragraphs of "Local adapter contract" (one process per request, stdin request, exit codes, stdout and stderr caps), U1 (`protocolVersion` in the manifest and the response) and the `Open adapters folder` action of rule 26. Every other rule, the document schema 2 and U2-U15 (without the `protocolVersion` field), the error reasons and actions, the refresh semantics (L2-L4, PDH-13, NEKODE-148, NEKODE-180, NEKODE-191), the cadence, backoff, cache, pin, export, IPC payloads and stored settings stay in force.

### Goal and scope

Usage sources run on the [plugin system](../plugin-system/spec.md) (host API 3, rule 9), like the task-progress (NEKODE-209) and kanban (NEKODE-210) domains. The Claude Code and Codex adapters become bundled plugins. The panel, the settings flow, the stored accounts and their behaviour do not change, except that an account's source must be enabled in Settings > Plugins.

### Behaviour

P1. A usage source is a plugin whose `plugin.json` has `apiVersion: 3` and `capabilities` containing `usage`, and a required section `usage: { sourceKind, capabilities, minimumRefreshSeconds, configSchema?, serviceId?, summary?, experimental?, refreshOptions?, errorActions?, errorReasons? }`. Each key keeps the type, bounds and validation of the former usage manifest (the `readManifest` rules: `sourceKind` `api | cli`, metric capabilities `window | credits | balance`, `minimumRefreshSeconds` 1-86400, `configSchema` fields `text | secret | boolean | choice | file`, at most 50, unique keys, `serviceId` format, `summary` at most 160 characters, `refreshOptions` `["subscriptions"]`, `errorActions` per known code, `errorReasons` at most 50). `configSchema` defaults to `[]`. The plugin `description` replaces the former manifest `description` and is shown before enabling (rule 23). A `usage` section without the capability, a `usage` capability without the section, an unknown key, or an invalid value gives the plugin status `Invalid` with a message naming the field. A manifest `providerId` key is unknown and therefore `Invalid` (U5). The section is per-account configuration owned by the usage service: it is not rendered in App settings > `Plugins` and is not merged with plugin `configSchema` or project overrides.
P2. The usage adapter list (`usage:listAdapters`) holds, on every call, the plugins that declare `usage` in plugin discovery: valid ones bundled before user, each group by name, then the `Invalid` or `Incompatible` ones with their plugin status message as `error`. Each entry adds `enabled` and `running` from the plugin system, `bundled: true` for a bundled plugin, `directory`, and the plugin's `invocation`. A user plugin with the id of a bundled one replaces it (plugin-system rule 2). The removed ids `usage-file` and `claude-code-snapshots` stay invalid (L7).
P3. `Add source` offers every valid usage plugin, also a disabled one; a disabled entry carries the tag `Disabled` and the source editor shows the hint `Enable it in Settings > Plugins.`. Such a source can be saved; `Test` fails with the message of P5. `Adapters` shows each plugin's origin, `Enabled` or `Disabled`, running state, directory, executable and arguments, and states that plugins are managed in Settings > Plugins. It has no `Open adapters folder` action; the `usage:openAdaptersFolder` channel is removed.
P4. Invocation: NeKode sends one JSON-RPC request to the running plugin through `invokeDomain`, method `usage/read` for scheduled collection and `usage/refresh` for a manual refresh. Params are `{ config, connectionId, capabilities?, refreshSources?, refreshSubscriptions? }` with the values of the former stdin request: `config` carries all stored values, secrets decrypted, or the unsaved values of `Test`; `capabilities: ["partial-refresh-v1"]`, `refreshSources` and `refreshSubscriptions` go only with `usage/refresh`, with the existing validation. Config values never go to argv or environment variables. The result is `{ data, refresh?, refreshableSubscriptions? }`, the former `ok: true` response without `protocolVersion` and `ok`, and goes through the same validation (document schema 2, one report with the connection id and service, live refresh L3, selection U6, refreshable subscriptions U3). A result whose JSON exceeds 1 MiB fails with `protocol`.
P5. The plugin must be enabled and running. A disabled plugin fails with `config` and the message `Usage plugin "<name>" is disabled. Enable it in Settings > Plugins.`, without a request. An enabled plugin that is not running (`Error`, `Crashed`, failed start) fails with `config` and the message `Usage plugin "<name>" is not running (status: <status>). Check it in Settings > Plugins.`. A starting plugin is awaited inside the request deadline. The usage service never starts a plugin. These two failures are not provider failures: they do not grow the backoff of rule 13, do not suspend automatic reads and set no retry deadline; the next due read checks the plugin again without any process activity. The account keeps its cache and pin and shows the message as its current error.
P6. The request deadline is 30 s. A missed deadline, a cancelled read (account disabled or removed, switch off, shutdown) or an aborted refresh sends `$/cancelRequest`; a missed deadline fails with `timeout` and the message `Usage adapter timed out. Retry the account.`. The plugin process keeps running. A plugin must answer concurrent requests, because several accounts can use one plugin.
P7. Errors: a JSON-RPC error whose `data.code` is a usage error code (`validation_error`, `auth`, `network`, `timeout`, `rate_limited`, `unsupported`, `config`, `io`, `not_found`, `protocol`) surfaces with that code and the fixed next action of the existing rules: the manifest `errorReasons` entry selected by `data.reason` when its code matches, else the manifest `errorActions` entry, else the built-in one. `data.retryAfterSeconds` (0-86400) keeps its meaning. The JSON-RPC `message`, stderr and any other text from the plugin are never shown. Any other error, method not found (`-32601`), an invalid `data`, a result that fails validation, or a process that exits or breaks the protocol during the request gives `protocol`.
P8. While `Show usage quota` is off, the usage service sends no requests (rule 1). Whether an enabled usage plugin process runs is decided by Settings > Plugins, not by the switch.
P9. An account whose adapter id names no discovered usage plugin fails with `config` and the message `Usage plugin "<id>" is not installed.`. When `<userData>/usage-adapters` holds a legacy adapter with that id, the message adds the plugin-system rule 6 migration notice. An account whose adapter id names a discovered usage plugin that is `Invalid` or `Incompatible` fails with `config` and the message `Usage plugin "<name>" is invalid. Check it in Settings > Plugins.`. In both cases the account keeps its cache and pin and is not collected (U14). Legacy adapters in `<userData>/usage-adapters` never run; NeKode never executes their `invocation`.
P10. Unpackaged builds pass `NEKODE_USAGE_TEST_BASE_URL` to plugin processes unchanged; packaged builds remove it from every plugin's environment, case-insensitively on Windows.

### Bundled usage plugins

P11. The bundled plugin `plugins/usage-quota` has id `usage-quota`, name `Usage Quota` and the API 3 usage capability. Claude and Codex are internal readers.
P12. Like every domain plugin it is disabled by default (plugin-system rule 22); existing accounts show the P5 message until the user enables the plugin. It runs on the NeKode executable in Node mode (plugin-system bundled `node` rule), so no separate Node.js is needed.
P13. Usage Quota is one long-lived process speaking JSON-RPC 2.0 with the shared plugin runtime in `plugins/shared`: it answers `initialize` with `apiVersion: 3`, handles `initialized`, `config/changed`, `visibility/changed`, `shutdown` and `exit`, runs usage requests concurrently, and honours `$/cancelRequest` without exiting. The Codex app-server child of one request is closed when that request ends or is cancelled.
P14. Packaging copies the Usage Quota manifest, entry point, both reader modules and the shared runtime into resources/plugins.

### Contracts that must not change

- IPC channel names and payloads of the `usage` domain, except the removed `usage:openAdaptersFolder` and the added `enabled` and `running` fields of `UsageAdapter`.
- Stored usage settings, account ids, `adapterId` and `serviceId` values, secret encryption, the cache file, pin and export.
- Document schema 2, refresh results, refreshable subscriptions and the error-code set.

### Acceptance criteria

1. Existing Usage Quota sources read and refresh when enabled. Saved sources bound to absent standalone plugins show the missing-plugin error without sending requests or automatically changing bindings.
2. With a plugin disabled, its accounts show `Usage plugin "Usage Quota" is disabled. Enable it in Settings > Plugins.`, keep cache and pin, no request is sent, and enabling the plugin lets the next due read succeed without a backoff wait.
3. A fixture plugin that answers past 30 s gives `timeout` and receives `$/cancelRequest`; one that returns `data.code: "auth"` with a manifest `errorReasons` match shows the manifest message and never the plugin's own text; one whose `usage/refresh` result has a metric observed before the request gives `protocol`.
4. A legacy adapter in `<userData>/usage-adapters` is not executed, and an account bound to its id fails with `config` carrying the migration notice.
5. The packaged app contains only one bundled usage manifest in `plugins/usage-quota` and no `usage-adapters` resources.

### Required verification

- Manifest parser: the `usage` section, every field rule, the required pairing of section and capability, rejection in API 1 and 2, `providerId` rejection.
- Usage plugin client with a fake plugin host: method names and params, refresh-only params, disabled, not running, starting, timeout and abort with cancellation, error mapping with reasons and actions, sanitized messages, result size and validation failures, missing plugin with and without a legacy notice.
- `UsageService`: adapter list order and fields, P5 failures without backoff, existing service tests keep passing on the plugin client; the old host tests are replaced by these.
- Real-process tests that start each bundled plugin through the plugin host against the existing local fixture servers (the current `claude-adapter.test.ts` and `codex-adapter.test.ts` cases moved to JSON-RPC), and one concurrent pair answered by id.
- Plugin service: `NEKODE_USAGE_TEST_BASE_URL` removed in packaged mode only.
- Renderer: the `Disabled` tag, editor hint and `Adapters` fields in `UsageSettings`.
- `scripts/usage-quota-smoke.mjs` uses a user fixture plugin in `<userData>/plugins` and enables it before reading.
- `scripts/check-package.cjs` lists both bundled usage plugins.

### Risks

- The Personal Data Hub adapter is a user adapter in `<userData>/usage-adapters` owned by the Personal Data Hub repository (U13). It stops running with this change until that repository ships a plugin version; its accounts show the P9 notice meanwhile. The PDH change is task PDH-50 on the Personal Data Hub board.

## Prototype alignment (`designs`, NEKODE-286)

Source: prototype `nekode`, sections `settings-usage` (`/settings/usage`) and `usage-window` (`/usage-window`), commit `407d65c47258105bd0dc2e0046cd94cceb9d16e1` in `designs.json`.

- Implemented `settings-usage` rules: `settings-usage.switch`, `settings-usage.add`, `settings-usage.name` (blank Name defaults to the single subscription label or the adapter name), `settings-usage.test`, `settings-usage.remove`, `settings-usage.pin-lost`, `settings-usage.export` (collapsible JSON export section with `On`/`Off` and error status in header, active `Choose` button when disabled, disabled path and `Replace`, `"Saved"` in footer or export error directly beneath the output file path field).
- Implemented `usage-window` rules: `usage-window.labels`, `usage-window.single`, `usage-window.only-source`, `usage-window.unreported`, `usage-window.more`, `usage-window.dot`, `usage-window.aging`, `usage-window.kept`, `usage-window.chip`, `usage-window.chip-tip`, `usage-window.narrow-chip` (adapted for Windows title bar via `@container title-bar` in `nekode-midnight.css`), `usage-window.menu`, `usage-window.refresh` (header status message without shifting the list), `usage-window.refresh-limit`, `usage-window.stale` (empty red ring and dimmed graphic, fixed single-line row height), `usage-window.errors`, `usage-window.empty`, `usage-window.configure`.

## Direct Usage Quota plugin (NEKODE-308)

### Goal

Users can read ChatGPT, Claude, Google AI, Grok and OpenCode Go limits in NeKode without a Hub account, server or collector.

### Invariants and contracts

- Add one bundled Usage Quota plugin with internal readers. Each source selects one subscription by name. Users can test, refresh and disable each source independently. Installing the plugin creates no sources or provider requests.
- Use the existing Usage protocol, settings, cache, pin and export rules. Never remap existing sources automatically.
- Read ChatGPT through Codex, Claude through Claude Code credentials, Google AI through AGY, Grok through the signed-in Grok CLI account and OpenCode Go through its usage API. Preserve the ids `chatgpt`, `claude`, `google-ai`, `grok` and `opencode-go`. Report only measured windows and provider reset times.
- Use the source secret field for the Go key. Restrict credentials to the selected provider. Never send the key to child CLIs, follow credential-bearing redirects, expose credentials or raw responses in diagnostics or exports, or modify CLI credentials. The plugin never contacts PDH.

### Failure and edge behavior

Reject missing or unknown selections before contacting a provider. Missing tools, expired sign-ins, throttling, malformed data and timeouts produce source-specific errors with safe recovery guidance. Retain the last valid reading with its original age. Honour cancellation and backoff. A failed source cannot prevent another from refreshing. Existing missing-plugin rules apply to saved third-party sources.

### Verification sources

Keep regression tests against controlled CLI and HTTP responses for each provider, including partial windows, invalid data, authentication failure and credential isolation. Check real plugin processes, packaged discovery and existing Usage Quota sources. Verify in isolated Electron that each selected source reaches the usage panel without PDH and that a failed source leaves the others usable.

## Single bundled Usage Quota adapter

This decision supersedes the bundled adapter choices in NEKODE-308 and NEKODE-316. Both the installed app and a source checkout offer only Usage Quota as a bundled usage adapter. ChatGPT and Claude remain subscription choices within it. Their readers have no separate plugin manifests or processes. User-installed plugins remain available.

Do not migrate, alias or delete saved sources for the removed adapters. Apply the ordinary missing-plugin behavior when their plugin is absent. Users can add a new source explicitly. Existing Usage Quota sources keep their settings and credentials. Verify discovery, packaged contents, all five subscription reads and the absence of automatic requests for missing adapters.

## Optional Usage Quota module (NEKODE-316)

### Goal

Users can turn off the whole quota feature in one place and manage individual providers independently. NeKode owns the optional module and its native UI. Providers extend it through the [existing plugin host](../plugin-system/spec.md) using the Usage capability (API 3, rule 9). A general module framework, nested plugin loader and changes to Personal Data Hub are outside this scope.

This amendment supersedes the switch placement and navigation in rules 1 and 21, disabled-adapter presentation in P5 and `settings-plugins.usage-adapter`, and the bundled reader layout of NEKODE-308. Existing data, refresh, export and plugin contracts apply except where specified below.

### Invariants and contracts

1. App Settings > Plugins always lists one built-in Usage Quota module. Its switch is the sole editor of `usage.enabled`, off when absent. Remove the separate Show usage quota switch. Group provider controls under the module and distinguish the module, adapter and saved source by name and purpose. Keep one saved enablement choice per adapter even when several sources share it.
2. With the module on, Configure and the Usage navigation entry open the same settings. Keep the existing meter, pinning, refresh menus, diagnostics and export. With no active sources show the existing empty state and Configure usage. Turning off the last provider leaves the module switch on.
3. Switching off immediately closes the popover, removes the entire toolbar control and Usage navigation entry, and routes an open Usage settings page or a stale link to Plugins. The module switch remains reachable. Restore the saved configuration on re-enable and apply the same visibility rules after restart.
4. The main process enforces the switch for scheduled reads, manual refresh, source tests and export, including calls from a stale renderer. Cancel pending usage requests on disable. Discard late completions even across rapid re-enable. While off, schedule no usage work, start no provider commands for Usage and write no exports. Plugin process lifecycle stays with the host per P8. Other capabilities of a shared plugin remain available.
5. A read requires an enabled module, enabled adapter and enabled source. Disabling an adapter pauses all its sources. Disabling a source pauses only that source. Remove paused readings and alerts from the panel, keep the reason in settings and retain the pin and cache. If the pin is paused, show the generic trigger until it returns or the user chooses another pin. Resume due reads under the existing refresh limits.
6. Keep Usage Quota as the only bundled adapter. A compatible user plugin, including an aggregator such as PDH, can supply additional subscriptions through discovery, schema-driven configuration and the existing Usage protocol.

### Compatibility and failure behavior

- Preserve the module switch independently of the old `usage-quota` plugin flag. Preserve source IDs, labels, enabled choices, subscription and metric identity, last readings with original timestamps, pins, refresh deadlines, export settings and encrypted secrets. Keep Usage Quota and third-party bindings intact. Never merge accounts based on a matching subscription name.
- Leave removed adapter bindings untouched. A user can explicitly add a Usage Quota source. Never silently enable a disabled adapter, activate a previously paused source or transfer credentials to a user override. Only the OpenCode Go subscription receives its stored key.
- Repeating or interrupting an upgrade must leave each source usable or recoverable exactly once. An unknown subscription, missing adapter or failed secret read affects only that source. Keep a recoverable diagnostic and allow retry without overwriting the original data.
- Distinguish an intentional pause from a failed enabled provider. For a crash, authentication error or timeout, retain the dated reading and show the error with its recovery action. Other sources continue updating. A failed switch save restores the last confirmed state and reports the failure.

### Acceptance and verification

- In isolated Electron, check fresh install, enable, configure, pin, disable with the popover open, restart and re-enable. Verify a single module switch, immediate disappearance of all Usage surfaces except the Plugins entry, and restoration of the pinned account. Exercise zero sources and a paused pin alongside a healthy source.
- Keep service tests with a controlled clock, delayed responses and export spies. Disable during refresh, attempt manual calls while off, then re-enable. Assert cancellation, zero new calls or writes while off and rejection of obsolete results. Check shared-plugin isolation and failed switch persistence.
- Upgrade fixtures must cover both values of each legacy switch, missing standalone adapters, two accounts for one provider, encrypted Go credentials, a user override, PDH and an interrupted retry. Compare stored identities, permissions and visible readings before and after upgrade. Assert no duplicate sources or unintended requests.
- Exercise all five subscriptions through Usage Quota with controlled provider fixtures and verify packaged discovery. Install a fixture plugin with a new subscription using only the public contract. Verify configuration, refresh, pinning and isolated failure alongside a working bundled source. Update the usage guide and plugin settings documentation to match the verified behavior.

## Source setup by service (NEKODE-319)

This amendment replaces the picker and editor presentation in rule 22, rule 23 and acceptance criterion 15. The single bundled Usage Quota adapter and the existing Usage plugin contract supply the available connection methods. Module enablement and navigation are covered by NEKODE-316.

### Goal

In `App Settings > Usage`, let users add a quota source by recognizing its service and seeing the setup required for that service.

### Invariants and contracts

1. `Add source` lists ChatGPT, Claude, Antigravity (AGY) · Google AI, Grok and OpenCode Go individually when provided by the bundled Usage Quota plugin. Selecting a service with one method opens its editor directly. When multiple discovered methods declare the same service identity, show a separate method choice with their names, origins and availability. Match methods by declared identity. Offer external sources independently when their identity differs or is absent. A hub remains one source configured according to its manifest and can report several subscriptions.
2. The editor proposes the service name for a new source and lets the user edit it. Identify the selected method with text and show its sign-in requirements, experimental warning and disabled status as applicable before `Test`. External methods keep their manifest help and configuration fields. The bundled editor shows the selected subscription and omits fields belonging to the other subscriptions. A saved source retains its adapter binding. An existing bundled source can change its subscription within that binding.
3. Only OpenCode Go shows the Go key field. An empty field keeps an existing key. Users can replace it or explicitly request removal on `Save`. Offer removal when the source has a stored key and removal is not already pending. With a missing key, show what is needed to test and allow saving a source for later setup. Show the effect on the stored key before saving a switch away from OpenCode Go. `Cancel` discards draft changes, including pending key removal. Moving between new-source choices discards the previous method's secret draft.
4. The bundled adapter receives a Go key only for OpenCode Go. Enforce this in main before sending adapter requests, including tests and reads of older profiles. Changing a saved Go source to another subscription clears its Go key on successful `Save`; unrelated settings changes preserve their original source data. Retain the existing write-only and encrypted storage contract, source ids, and adapter bindings.
5. Clear the previous operation's feedback when the next operation starts. Show feedback for the current `Test` or `Save` and keep the draft available after a failed test or save. Keyboard and mouse users can select a service or method, distinguish selection from focus, and read the options and fields in both light and dark themes on Windows.

### Failure and edge behavior

- An invalid adapter stays visible in diagnostics. A missing adapter or unsupported bundled subscription remains recoverable through the source settings. Preserve the stored configuration until the user saves a valid change.
- Cancelling or testing a draft leaves saved sources unchanged. A failed save keeps the prior persisted configuration, including a stored key, and leaves the current draft available for retry.

### Verification sources

- In an isolated Windows Electron profile, verify options, selected state, focus and field styling with keyboard and mouse in both themes. Add ChatGPT and Claude in succession, exercise Go key entry, keep and removal, change selection, and walk through test, save, cancel and reopening. Include a fixture external source and the second method case.
- Keep renderer regression coverage for method selection, source-specific fields and draft state. Keep service regression coverage for the configuration crossing into the bundled adapter and persistence of Go credentials on keep, clear and subscription change. Use fixture credentials and controlled provider responses or failures.

## Antigravity quota groups (NEKODE-323)

- The bundled direct-source picker and editor show `Antigravity (AGY) · Google AI`. Keep the `Google AI` configuration value and the existing Usage Quota reader and source binding. Keep saved account names and Hub declarations.
- AGY groups use the existing subscription headings. Report each named group and its identifiable windows with their own labels and IDs. Prefer provider identities when available. Group and window position, consumption and reset times do not determine identity. Reserve the existing `google-ai` subscription ID and `weekly` and `5h` metric IDs for the corresponding historical Gemini windows. Other groups and windows use independent IDs, including when those Gemini windows are absent.
- Derive consumption from the reported remaining fraction. Missing usage is unavailable. A missing reset leaves a valid numeric reading visible. Keep the Usage error and cached reading behavior when AGY fails.
