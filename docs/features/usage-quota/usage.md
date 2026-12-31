# Usage accounts

The local panel reads subscription allowances independently of projects and chats. Open `App Settings > Usage` and turn on `Show usage quota`; it is off at fresh install. While it is on, `Usage quota` appears beside the NeKode brand and opens the panel, with `Configure usage` when no account is enabled.

Turning `Show usage quota` off hides the title-bar button and stops all usage activity: no usage requests, network requests or export writes. Whether an enabled usage plugin's process runs is decided in `Settings > Plugins`, not by this switch. Accounts, the pin and cached values are kept, and turning it on resumes collection. `App Settings > Usage` stays available while it is off.

## Read subscriptions directly

Enable `Usage Quota` in `Settings > Plugins`. In `App Settings > Usage`, turn on `Show usage quota`, choose `Add source` and select `Usage Quota`. Name the source and choose one subscription. Test and save each source separately.

| Subscription | Setup |
|---|---|
| ChatGPT | Sign in with ChatGPT in Codex and make `codex` available on PATH. |
| Claude | Sign in with Claude Code. The reader uses the credentials in `CLAUDE_CONFIG_DIR` or the default Claude directory. |
| Google AI | Sign in with AGY and make `agy` available on PATH. The reader uses the Gemini group. |
| Grok | Sign in with Grok CLI. Renew expired credentials there. The reader uses the weekly billing period. |
| OpenCode Go | Enter your Go API key in the secret field for this source only. |

These sources work without Personal Data Hub. Keep an existing Codex or Claude source if you already use it. Disable duplicate sources to avoid repeated reads. If you uninstall a third-party plugin, its saved sources can show a missing plugin message. Check the new readings before removing an old source and pin the new metric if needed.

## Add an account

1. Turn on `Show usage quota`, choose `Add source`, then under `Choose an adapter` the adapter that reports the account's limits. Each service runs an adapter that reads the provider through its API or CLI; NeKode assigns the service id, so you never type an id. A service is the adapter or reporting endpoint (for example `codex-cli`, `claude-code` or `personal-data-hub`); it is not a subscription. A subscription is the paid plan whose allowance a metric describes (for example `chatgpt`, `claude`, `google-ai` or `opencode-go`).
2. Enter a name and the service's fields, then `Test` and `Save`. Saving stores only this account. A failed save keeps the editor and your previous configuration. Changing the name or configuration clears the old observation and pin.
3. Open Usage and choose a metric row to pin it. The initial toolbar has no pin. Removing or disabling the account clears its pin. A failed read retains the last known value with its age and error.

CLI collection: the explicitly experimental [Codex app-server adapter](codex.md). Claude Code plan limits: the experimental [Claude Code usage adapter](claude-code.md).

The [OpenRouter adapter](openrouter.md) and [ElevenLabs adapter](elevenlabs.md) have been removed from the shipped adapters. OpenRouter balance remains only in Personal Data Hub and Rainmeter; both PDH integrations and their stored data remain.

Usage adapters are plugins of the [plugin system](../plugin-system/spec.md) that declare the `usage` capability (spec "Usage adapters as plugins (NEKODE-211)"). NeKode ships the Claude Code and Codex adapters as bundled plugins: a packaged app keeps them in its `resources\plugins` folder (`usage-claude`, `usage-codex`, and the shared runtime in `shared`) next to `nekode.exe`, and a run from source uses `plugins/` in the repository. You install nothing for them, they update with NeKode, and they run on NeKode's own Node runtime, so they need no Node.js installation.

Bundled usage plugins are disabled at first. Enable one in `Settings > Plugins` before its accounts can read. `Add source` also offers a disabled plugin, tagged `Disabled`, and the source editor shows `Enable it in Settings > Plugins.`; you can save such an account. While its plugin is disabled, an account shows `Usage plugin "<name>" is disabled. Enable it in Settings > Plugins.`; while an enabled plugin is not running, it shows `Usage plugin "<name>" is not running (status: <status>). Check it in Settings > Plugins.`. Neither failure sends a request, grows the retry backoff or stops automatic reads: the account keeps its cached values and pin, and the next due read after you enable the plugin succeeds without a wait.

To add your own adapter, for example one that reads a service collecting usage from several computers, install a plugin that declares the `usage` capability (see [Local plugin contract](#local-plugin-contract)) in `<userData>/plugins`, as described in the [plugin authoring guide](../plugin-system/authoring.md). A valid user plugin with the same id as a bundled one replaces it. The `Adapters` section of `App Settings > Usage` shows whether each usage plugin is shipped with NeKode or added by you, whether it is enabled and running, its directory, its executable and arguments, and any manifest error; plugins are managed in `Settings > Plugins`. Invalid plugins are not offered in `Choose an adapter`. Reopen settings after adding one. A saved account whose plugin becomes invalid or is removed stays listed with a configuration error, keeps its cached values and pin, and is not read until you restore the plugin.

NeKode no longer runs adapters from `<userData>/usage-adapters` (on Windows `%APPDATA%\nekode\usage-adapters`). An adapter folder there with a `usage-adapter.json` manifest is only listed in `Settings > Plugins` with a migration notice; it never runs. An account that used it shows `Usage plugin "<id>" is not installed.` followed by that notice. Rewrite such an adapter as a usage plugin to use it again.

### Removed JSON file and Claude snapshot services

NeKode no longer reads usage from a JSON file or from Claude Code session snapshots (spec L6). An account saved with the `Custom JSON file` (`usage-file`) or the snapshot `Claude Code` (`claude-code-snapshots`) service stays in the list, is never read, and shows "This service is no longer available. Remove the account and add it again with a supported service." Its cached values stay visible as old data and its pin is kept until you remove the account. NeKode does not convert it to another service. The ids `usage-file` and `claude-code-snapshots` cannot be used by an adapter.

## Observation time and intervals

`observedAt` is when the producer actually knew the allowance. Use `null` if that time cannot be established. `collectedAt` records collector receipt separately; main adds `receivedAt`. Repeated reads of an unchanged report and changed reset countdowns never make an observation fresh. Older observations cannot replace newer ones. Age-unknown values cannot replace dated values for the same period. An unavailable metric has a reason code and no numeric value; missing information is never represented as zero.

The panel shows fresh through five minutes, aging through sixty minutes, then stale. Expired reset windows need a new observation; NeKode never resets a provider's value locally. Seven-day windows have daily slices. Known monthly boundaries have four equal slices. Short or unknown intervals use a continuous bar. Pace is an elapsed-time planning comparison, not a provider restriction or prediction. Any open window gets pace advice, including stale and age-unknown observations, because usage within a window never decreases; expired windows get none. Unused allowance of past slices shows in red with the `up-arrow Npp` hint. Graphic fill stops at 100%; a provider's reported overage remains visible numerically. Nonpositive credit limits have no derived percentage.

Automatic polling reads each account no more often than every sixty seconds or the adapter's declared longer minimum (`minimumRefreshSeconds`), with a `usage/read` request. The closed panel's pinned metric continues updating. Hidden or minimized app windows pause automatic polling. Automatic polls back off after network, timeout, protocol or validation failures at 60, 120, 240, then 300 seconds, and a declared retry deadline overrides a shorter delay. Auth, configuration and unsupported-version failures of an automatic poll stop automatic polling until a configuration change or a manual refresh. A failed manual refresh does not stop or delay automatic polling: the account shows the refresh error until a later manual refresh succeeds or its configuration changes.

Each account and subscription group heading has a refresh menu, opened from its `⋯` button or by right-click, `ContextMenu` or `Shift+F10` on the heading. There is no inline refresh button on the surface and no action that refreshes every account at once. The account menu has `Refresh <account>`. Choosing it asks that account for a live read with a `usage/refresh` request: the adapter must fetch each value it returns from the provider during that request (spec L2-L3). A manual refresh reads an account when at least 60 seconds have passed since the start of its last manual refresh and no provider retry deadline (a `rate_limited` failure's `retryAfterSeconds`) is pending. Automatic polls never start this limit, because they only read data the source already stored. A choice during an automatic poll waits for it to finish and then starts the refresh. It ignores the adapter minimum, the growing backoff and the auth/configuration stop. An account inside that limit is reported as waiting, with the remaining time and the reason: the 60-second limit or provider backoff. After any completed read, the next automatic poll is due the adapter minimum after that read started.

Inside an account, rows are grouped by subscription under the label the adapter declares, in the report's order, for example `ChatGPT`, `Claude`, `Google AI` and `OpenCode Go`. NeKode never derives a heading from an id or from the reader application, so a hub that collects OpenCode Go through OpenCode shows `OpenCode Go`, never `OpenCode`. An account whose report declares subscriptions always shows these headings, also when it reports only one; a subscription without a metric gets no heading. Each metric label names its subscription, so a pinned meter stays unambiguous without its heading; when a retained label does not, NeKode puts the declared subscription label in front of it. When the adapter declares subscription refresh support, each subscription menu has `Refresh <subscription> in <account>`, which refreshes only that subscription's metrics; the other subscriptions keep their values, dates and pin. The 60-second limit then applies per subscription: a subscription may refresh 60 seconds after its own last manual refresh and after the account's last full refresh, and an account refresh asks only the subscriptions whose limit passed. Without subscription refresh support the headings have no menu and the account menu refreshes the whole account (spec amendments NEKODE-148 and NEKODE-191). A subscription the adapter does not list as refreshable shows a disabled `No refresh source for this subscription in the Hub` item, and an account with a known empty list shows `No refresh source in the Hub` instead of a dead action.

The status keeps the outcome of your last manual request, names its account or subscription, and reports a skip in the past tense. It includes failures that return no metric windows; earlier attempts stay in the source details and do not change a later request's outcome. Its countdown and readiness follow each account's current state, including later automatic reads and their new deadlines. A read in progress is shown as refreshing. Reaching a deadline does not start another manual request.

Current account errors, failed source and window details, cache/export errors and a rejected request appear in one `Usage errors` console. `Errors (N)` in the header shows it; the console closes automatically 60 seconds after it opens or after a new message, can be closed with `Close usage errors`, and reopens from the same button. Closing hides nothing permanently: the rows, status and stored result stay available. Successful source and window lines are not errors and do not appear there. Each refresh line starts with its account, or with `<subscription> in <account>` when all its windows belong to one subscription; an upstream source id is shown as `source <id>`, never as a subscription.

A usage cache written before protocol 3 (schema 1, or any `providerId`) is discarded, not converted; the panel shows `No usage data yet` and the source row in Settings shows `No reading yet` until the next successful read. Settings saved by NeKode 0.40 or earlier keep every account, secret and pin and are written back with `serviceId`.

Cached observations carry an opaque connection revision matched against durable settings at startup. An account or configuration change rejects the previous account's cache even if replacing that cache failed. Caches without matching identity metadata are ignored until a successful read rebuilds them.

## Optional local export

Export is off by default. Choose a distinct absolute output path and enable it. Replacing any existing newly selected output requires the explicit `Replace an existing file` setting. Main writes the complete schema 2 document (`schemaVersion: 2` with `reports`, each with `serviceId`, `subscriptions` and metrics carrying `subscriptionId`) using a temporary sibling and atomic rename. An export file written by NeKode 0.45 or earlier (schema 1) is not reimportable. Inputs, cache paths, junctions, symbolic links and Windows case aliases cannot be outputs. A write failure retains the previous file and appears independently from collection errors.

The `Write usage to a JSON file` section has its own `Save`. Export includes only enabled accounts, source states, timestamps and normalized values. It excludes secrets, executable configuration, account email and raw provider/session data. Turning export off retains the last file and stops writes. A hosted web/no-code consumer needs separately configured filesystem synchronization; NeKode uploads nothing and opens no server.

## Local plugin contract

A usage plugin is a plugin with host API 3 (`apiVersion: 3`) whose `capabilities` list `usage` and whose `plugin.json` has a `usage` section; the section and the capability require each other. The plugin's `id`, `name`, `description` (shown in settings whenever the source is selected, before it can be enabled; use it for required privileges) and `invocation` follow the plugin manifest. The `usage` section holds the former adapter fields with their former bounds:

- `sourceKind` (`api` or `cli`), `capabilities` (`window`, `credits`, `balance`) and `minimumRefreshSeconds` (1 to 86400) are required.
- `configSchema` is the account configuration, at most 50 fields of type `text`, `secret`, `boolean`, `choice` or `file`, each with an optional `description` (at most 512 characters) shown as help. It is separate from the plugin's own `configSchema` in `Settings > Plugins`.
- `serviceId` (same format as a plugin id; NeKode assigns it to every account of this plugin and checks it on each read; without it, accounts use the plugin id), `summary` (at most 160 characters, shown in `Choose an adapter`) and `experimental` (boolean, shown as `Experimental`) are optional service metadata.
- `errorActions`, `errorReasons` and `refreshOptions` are optional and described below.

An unknown key in the section, including the removed `providerId`, `protocolVersion` and `description`, makes the plugin invalid. Plugins are trusted, not sandboxed: enabling one permits its executable to run with your user permissions.

NeKode talks to the plugin's long-lived process over JSON-RPC 2.0 on stdio, as for every plugin. It sends `usage/read` for automatic polling and `usage/refresh` only for a manual refresh from the panel; every usage plugin must implement both. Requests can overlap, so answer each by its `id`. The parameters are the account configuration and id; a refresh adds the optional parameters below:

```json
{"jsonrpc":"2.0","id":7,"method":"usage/refresh","params":{"config":{"region":"default"},"connectionId":"example-account","capabilities":["partial-refresh-v1"]}}
```

A successful result holds the document in `data`:

```json
{"jsonrpc":"2.0","id":7,"result":{"data":{"schemaVersion":2,"reports":[{"id":"example-account","serviceId":"example-service","label":"Example","sourceKind":"api","status":"available","subscriptions":[{"id":"chatgpt","label":"ChatGPT"}],"metrics":[{"id":"chatgpt-weekly","label":"ChatGPT weekly","subscriptionId":"chatgpt","kind":"window","state":"available","observedAt":"2026-11-20T10:00:00Z","usedPercent":42}]}]}}}
```

For `usage/refresh`, the adapter obtains every value it returns from the provider during this request, never from its own cache or a file another program wrote; for `usage/read` it may use the same path. An adapter that cannot reach the provider fails with its typed error and never substitutes older values. Set `observedAt` to the time the provider response arrived, unless the provider reports an earlier observation time. Main rejects a `usage/refresh` result with any `available` metric whose `observedAt` is missing or earlier than the request start (compared in whole seconds) as `protocol` ("Usage adapter did not return a live refresh.") and keeps the previous observation; `unavailable` metrics are exempt.

For an actual read, `reports` must contain exactly one report with the account's id (`params.connectionId`) and a `serviceId`, which must equal the account's service id when the manifest declares `serviceId`. The report's `subscriptions` array declares every subscription its metrics reference, in display order, each with a unique id (same format as `serviceId`) and a label of 1 to 256 characters. Every metric requires `subscriptionId` naming a declared subscription, and its `label` must contain that subscription's label (for example `ChatGPT weekly`). A metric without a declaration, with a `providerId` field or with a label that does not name its subscription fails the read as `protocol` and keeps the previous values. Use the subscription's id, never the reader application (`opencode`, `codex`) as a subscription id. A typed failure is a JSON-RPC error whose `data` carries a usage `code` and an optional numeric `retryAfterSeconds`, for example `{"code":-32000,"message":"...","data":{"code":"auth"}}`. Supported codes are `validation_error`, `not_found`, `protocol`, `timeout`, `auth`, `network`, `rate_limited`, `unsupported`, `config`, `io`. NeKode never shows the JSON-RPC `message`: it shows `Usage source <code>.` plus the section's `errorActions` entry or a generic next action. An error without a valid `data.code`, `-32601` (method not found), a result over 1 MiB and a process that exits during the request fail as `protocol`. Limits: 30 seconds per request, 100 reports, 50 declared subscriptions and 50 metrics per report. On a timeout or cancellation NeKode sends `$/cancelRequest` for that request and the plugin keeps running; it should stop the request's work, and its answer is ignored. The normalized document is described by [schema.json](schema.json), with a sample in [example.json](example.json).

### Specific failure reasons

An adapter may add `reason` to its failure's `data`, for example
`data: {code: "config", reason: "catalog-empty"}`. Its `usage` section declares
`errorReasons: {"catalog-empty": {code: "config", message: "Configure quota sources in the Hub."}}`.
NeKode displays that fixed manifest message only when both the reason id and error code match.
The process's `message`, response bodies and unknown reason ids never become displayed text.
An absent, unknown or mismatched reason keeps the existing `errorActions` or generic next action.
Older hosts ignore `errorReasons` and retain their existing error handling.

A manifest may declare at most 50 reasons. Each id matches `[a-z][a-z0-9-]{0,63}`; its code is a
supported usage error code and its nonempty message is at most 256 characters, with no NUL.

### Partial refresh results (`partial-refresh-v1`)

A `usage/refresh` request carries `params.capabilities: ["partial-refresh-v1"]`. An adapter that
aggregates several upstream sources can use it to return a typed result for every source and window
instead of failing the whole account. An adapter without the extension ignores the field and keeps
the old behaviour. A successful result may add a `refresh` object next to `data`:

```json
{"jsonrpc":"2.0","id":7,"result":{"data":{"schemaVersion":2,"reports":[]},"refresh":{"status":"partial","requestId":"...","measurementId":"...","reportId":"...","sources":[{"sourceId":"upstream-a","status":"succeeded","windows":[{"metricId":"a-5h","status":"succeeded"}]},{"sourceId":"upstream-b","status":"rate_limited","errorCode":"rate_limited","nextAllowedAt":"2026-10-26T12:00:00Z","windows":[{"metricId":"b-weekly","status":"rate_limited","nextAllowedAt":"2026-10-26T12:00:00Z"}]}]}}}
```

Rules for authors:

- `status` is `success`, `partial` or `failed`. Every source and window uses one of `succeeded`,
  `failed`, `timed_out`, `unsupported`, `unavailable`, `rate_limited`, `stale_observation`; never
  `pending` or `running` in a final response.
- Only a `succeeded` window may have a metric in `data`. Every metric in `data` must appear as a
  succeeded window, and a failed window must not carry a value. Metric and source ids are unique.
- `errorCode` is one of the existing typed codes. `nextAllowedAt` is a full UTC deadline and may be
  later than one day; the whole-account `data.retryAfterSeconds` keeps its 86400 cap.
- Never put provider text, URLs or secrets in the result. NeKode builds user-facing messages from
  the closed status/error codes only.
- A missing `refresh` field stays valid. NeKode then keeps the L3 live-refresh check and the old
  error transport. A required capability may be refused with a typed `config` failure before any
  remote work; that refusal must send no request.

NeKode checks every succeeded metric with L3 before merging. A failed source or window keeps the
previous value and its original observation time, and a failed window without history becomes
explicit unavailable. Per-source `nextAllowedAt` is persisted with the usage cache. The next manual
refresh sends `params.refreshSources` with only the eligible source ids, while the account's
60-second minimum still applies. The export document never contains this attempt metadata.

### Subscription refresh (`refreshOptions`)

A `usage` section may declare `"refreshOptions": ["subscriptions"]`; `subscriptions` is the only
allowed value, and any other value or shape makes the plugin invalid. NeKode then offers one refresh menu
item per subscription, where a subscription is a metric's `subscriptionId`. A subscription refresh
sends `usage/refresh` with `params.refreshSubscriptions: ["claude"]` (1 to 20 unique subscription
ids) next to `capabilities` and an optional `refreshSources`; apply both filters when both are
present. Scheduled `usage/read` requests and adapters without the option never receive the
parameter.

```json
{"jsonrpc":"2.0","id":8,"method":"usage/refresh","params":{"config":{},"connectionId":"hub","capabilities":["partial-refresh-v1"],"refreshSubscriptions":["claude"]}}
```

The response may contain only metrics of the requested subscriptions; any other metric fails the read
as `protocol` and keeps the previous values. A subscription the adapter cannot refresh should fail
the request with a typed `config` error before any remote work.

An adapter with `refreshOptions` may also return `refreshableSubscriptions: string[]` next to `data`
in a successful `usage/read` or `usage/refresh` result. It lists the subscriptions that currently have a real refresh
source, in catalog order, with at most 50 unique subscription ids, each declared by the report. NeKode
stores the last list and shows a refresh action only for those subscriptions; an empty list means
"read works, refresh does not". A missing field is valid and keeps the previous list, so a transient
catalog failure does not erase the actions. The field is outside `data`, so it never appears in the
normalized document or export. NeKode sends only listed subscriptions in
`params.refreshSubscriptions`; a listed subscription with no metric is still eligible for an account
refresh. The Personal Data Hub adapter (owned by the Personal Data Hub repository) returns this field
and names its configuration field `Subscriptions` (key `subscriptions`, comma-separated subscription
ids such as `chatgpt, claude, opencode-go`).

Secret fields are write-only, stored encrypted through Electron safeStorage and delivered only in the request's `config` over stdin. Missing encryption or failed decryption blocks use with a configuration error. Leave the field blank to keep a saved secret or use its explicit clear action.

Fixture seam: the Claude Code plugin accepts `NEKODE_USAGE_TEST_BASE_URL` from the environment only when it is a loopback origin of the form `http://127.0.0.1:<port>`, so tests and the smoke can use a local fake server. Any other value is ignored and the documented provider URL is used. A packaged NeKode build removes the variable from every plugin process environment (on Windows also every variant of its name in another letter case), so the seam works only when NeKode runs unpackaged (development, tests, and the smoke).
