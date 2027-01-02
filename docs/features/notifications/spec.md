# Notifications

Status: Delivered (NEKODE-248: toasts, session notification center, Quick notes copy result and plugin host API 4).
Path: `docs/features/notifications/spec.md`.

## Goal

NeKode gets one in-app notification system: short toasts and a session notification center behind a bell at the end of the status-bar icon row, after the remaining status-bar icons. Application code and plugins that use host API 4 report success, error and information events through it, with one look, one accessibility model and one secret policy.

NEKODE-281 applies sections `notification-center` and `notification-popup` of the designs prototype `nekode`. Their rule IDs stand in brackets at the rules below. The prototype also has notifications with a button, and Undo after such a notification is dismissed or cleared (parts of `notification-center.dismiss` and `notification-center.clear`). NeKode has no notification with a button, so that part does not apply yet.

Maintainer decisions from 2026-12-19 (task record `.agents/tasks/nekode-248/task.md`, section `Decisions`):
- v1 has toasts and an in-memory notification center. History is not persisted.
- Notifications stay inside the NeKode window. There are no native OS notifications, in line with [attention-alert-settings](../attention-alert-settings/spec.md).
- Plugins reach the system only through host API 4. API 1, 2 and 3 behavior stays unchanged.
- Only the Quick notes copy result moves to the system in v1.

Out of scope:
- Native OS notifications, sound, window flashing and tray.
- Persisted history, search, filters, grouping and per-source mute settings.
- Links inside notifications, and actions in plugin notifications.
- Replacing the workspace notice banner (`NoticeBanner`) or other messages that sit next to their controls. Those keep their current behavior.
- Notifications in the file preview window.

## Invariants and contracts

### Notification model

1. A notification has a `kind` (`info`, `success` or `error`), a `title`, a `message`, a creation time and a source (`app` or `plugin` with the plugin id). Main assigns a unique id and the creation time.
2. `title` is plain text of 1-80 characters. For an `app` notification the caller supplies it (for example `Quick notes`). For a `plugin` notification the host sets it to the plugin's manifest `name`. A plugin cannot choose or spoof the title.
3. `message` is plain text of 1-300 characters after trimming. A longer plugin message is cut to 299 characters plus `…`. A longer `app` message is a programming error and is rejected. NeKode renders `title` and `message` as plain text, never as HTML or Markdown.

### Ownership and lifetime

4. Main owns the session history. The history keeps at most 100 notifications and drops the oldest first. It lives for one app run: an app restart clears it, and a renderer reload keeps it. Main owns the history because plugin notifications can arrive before the main window has loaded.
5. The renderer reaches the system only through typed IPC in a new `notifications` domain with the existing trusted-sender validation: `show` (app notification input), `list`, `dismiss` (one id), `clear` and `markAllRead`. Main pushes `notifications:changed` with the full history and the unread count to trusted windows, like `plugins:changed`.
6. A notification starts unread. Opening the notification center marks every notification read. A notification that arrives while the center is open is read at once, stands first on the list, is announced to assistive technology and shows no toast; focus does not move (`notification-center.new-while-open`). Closing a toast does not remove the notification from the history. `dismiss` and `clear` remove notifications from the history.

### Toasts

7. A new notification shows a toast in the main window, in the bottom-right corner above the status bar. At most 3 toasts are visible, newest at the bottom. A fourth new toast removes the oldest visible toast; that notification stays in the history. Opening the notification center closes every toast (`notification-popup.open-center`).
8. `info` and `success` toasts close after 5 s. `error` toasts stay until the user closes them. Hovering a toast or moving keyboard focus into it pauses its timer, and leaving restarts the full 5 s.
9. Every toast has a labelled close button (`Dismiss notification`). Escape closes the toast that has focus. A toast never takes focus on its own. When a toast that has focus is closed by keyboard, focus goes to the next toast, and without one back to where it was before the toasts. Closing by mouse leaves the focus where it was, or returns it there from inside a toast. When the earlier element is gone, focus goes to the bell (`notification-popup.focus-return`).
   - Toasts do not cover the element with keyboard focus: they move above it and return to the corner when focus leaves it. An element taller than the toasts that is not a field stays partly visible and does not move them. The mouse never moves them (`notification-popup.make-room`).
   - Toasts follow a focused field that changes size while the user types, also a field focused by mouse (`notification-popup.field-grows`).
   - In a terminal the whole row of the cursor counts as the field. Its position is read on focus, on typing, when the terminal changes size and when the toasts change, not on program output alone.
   - Toasts stand above an open modal window and can be closed there, also above a native modal dialog (`Add project`, action terminal) (`notification-popup.over-window`).
10. `info` and `success` toasts sit in a `role="status"` live region (polite). `error` toasts use `role="alert"`. The kind is also shown by an icon and the design-system tone tokens, not by colour alone.

### Notification center

11. A bell button at the end of the status-bar icon row, after the remaining status-bar icons and styled like them, opens the notification center as a popover above the status bar. Its accessible name is `Notifications`, or `Notifications, <n> unread` with unread notifications. With unread notifications it shows a count badge, capped at `99+`; the name has the same text as the badge (`notification-center.bell`).
12. The popover lists the session history newest first. Each entry shows the kind icon, title, message, local time and a `Dismiss` button. An empty history shows `No notifications`. `Clear all` removes every notification.
    - An entry from before today has `Yesterday` or a short English date before the time, for example `Dec 22`, with the year when it is another year. The time keeps the system format (`notification-center.older`).
    - After `Dismiss`, focus goes to the next `Dismiss`, and after the last entry it stays in the center (`notification-center.dismiss`).
    - A failed history read shows `Cannot load notifications.` with an alert icon and `Try again`; the cause goes to the renderer console. `Try again` moves focus to the center, shows `Loading notifications…` and reads the history again (`notification-center.error`, `notification-center.retry`).
13. Escape, the close control and a click outside close the popover and return focus to the bell. Opening it moves focus into the popover. Tab reaches every control in it.

### Plugin host API 4

14. `PLUGIN_API_VERSIONS` becomes `[1, 2, 3, 4]`. API 4 inherits API 3 and adds the plugin-to-host notification `notification/show` with `{kind, message}`. `kind` is `info`, `success` or `error`.
15. `notification/show` follows the plugin-system rules for plugin messages: before `initialize` completes, or from a plugin with an API version below 4, it is a protocol error (the existing `unknown notification` path). Missing or wrongly typed fields, an unknown `kind` or unknown fields are protocol errors. An empty message after trimming is a protocol error.
16. A UI plugin and a headless domain plugin can both send `notification/show`. A plugin disabled for the active project (project override `Off`) still delivers notifications, because its process keeps running.
17. Rate limit: each plugin can create at most 5 notifications in any sliding 10 s window. Main drops the excess and logs the plugin id with the dropped count. The first drop at least 10 s after the previous notice adds one `info` notification titled with the plugin name: `Some notifications from this plugin were hidden because it sent too many.` That notice does not count toward the 5. The limit state belongs to the plugin id and survives crash restarts. The rate limit is not a protocol error.
18. After a plugin is disabled, removed or crashes, its notifications stay in the history with the title they were created with.

### Secrets and logs

19. Application code never puts secret values, tokens or full configuration objects into a notification.
20. Before main stores a plugin notification, it replaces every exact occurrence of that plugin's decrypted `secret` config values with `***`. The values are the stored global values, the active project's overrides of `projectOverridable` secret fields, and every secret value sent to the running plugin process since it started, so a token the plugin still knows after a settings or project change stays hidden. Values shorter than 4 characters are not redacted. Overlapping or nested occurrences are merged and replaced by one `***`. Redaction runs before the truncation of rule 3.
21. Main logs notification failures and rate-limit drops with the plugin id and kind, never with the notification text.

### Quick notes migration

22. The Quick notes copy result uses the system instead of its local popover message: success shows `success` with title `Quick notes` and message `Note copied`; failure shows `error` with title `Quick notes` and message `Copy failed` or `Copy failed: <reason>`. The local `Copied` / `Copy failed` text in the popover is removed. A note dictated while the popover is closed shows `success` with title `Quick notes` and message `Dictated note saved`; with the popover open, `Dictated note saved.` stands in it (`notification-popup.note-dictated`). Every other Quick notes message stays local.

### Background actions

23. The end of a `background` project action sends an `app` notification with the action's title and its result ([center layout](../center-layout-tabs-actions/spec.md) Behaviour 14). A title over 80 characters or a message over 300 is cut with `…`. A click on such an action in a WSL project sends the refusal as `error`.

### Action button

24. An `app` notification can have one button, for example `Open in New task` ([Kanban AI dictation](../kanban-ai-dictation/spec.md), Task from the toolbar microphone, rule 7). It shows in the toast and in the notification center, works once and then removes the notification. When it cannot do its job, the notification stays with its button. The button lives in renderer memory by the notification id, so a renderer reload leaves the notification without it; the IPC contract has no field for it.
25. `Dismiss` or `Clear all` in the center turns a notification with a button into a `Dismissed: <title>` row with `Undo`, and a `role="status"` message says so. The row is removed from the history when the center closes. Dismissing it moves focus to the center, not to the next `Dismiss`.

## Failure and edge behavior

- A failed `show` IPC call from application code rejects the caller's promise with the typed error. The caller decides how to report it; it never retries silently.
- A malformed `notifications:changed` payload is filtered in preload like malformed `plugins:changed` events.
- With no main window (startup, all windows closed), main still stores plugin notifications. The renderer reads the history with `list` when it loads and shows toasts only for notifications created after it subscribed.
- Toast timers use the toast's own visibility: a toast removed by rule 7 cancels its timer.
- When main cannot read or decrypt the plugin's secret settings, it drops the plugin notification and logs the plugin id, kind and error, never the text. This is not a protocol error, and the plugin keeps running.
- A notification flood from application code is not rate limited; it is bounded by the 100-entry history and the 3 visible toasts.

## Verification sources

Acceptance criteria:
1. Copying a Quick note shows a `success` toast `Quick notes` / `Note copied` that closes after 5 s, and the entry stays in the notification center. A failed copy shows an `error` toast that stays until closed.
2. The bell shows the unread count. Opening the center marks everything read, lists entries newest first, and `Dismiss` and `Clear all` remove entries. Escape returns focus to the bell.
3. A fourth toast removes the oldest visible one, and hover or focus pauses the 5 s timer.
4. An API 4 plugin that sends `notification/show` produces a toast titled with the plugin name. The same message from an API 1, 2 or 3 plugin is a protocol error, and the Docker (API 1), Quick notes (API 2) and domain (API 3) plugins behave as before.
5. A plugin message containing one of its secret config values shows `***` instead of the value.
6. A plugin that sends 8 notifications within 10 s produces 5 notifications and one rate-limit notice.
7. Restarting NeKode clears the history; reloading the renderer keeps it.

Expected results come from this contract and the [plugin-system](../plugin-system/spec.md) protocol rules. Permanent tests:
- Main notification store: id and time assignment, 100-entry bound, unread and read state, `dismiss`, `clear`, input validation and plugin message truncation.
- Plugin host: API 4 `notification/show` routing, protocol errors for API 1-3, before `initialize`, unknown fields and bad kinds, secret redaction, rate limit with one notice per window.
- IPC and preload: trusted-sender checks for every `notifications` channel and filtering of malformed push payloads.
- Renderer: toast roles, timers with pause on hover and focus, the 3-toast limit, Escape and close button, bell label and badge, center list, `Dismiss`, `Clear all` and focus return.
- Quick notes: copy success and failure create the specified notifications and no local copy message.
- The plugin author guide (`docs/features/plugin-system/authoring.md`) documents API 4 and `notification/show`. The unshipped example plugin under `plugins/example` uses API 4 and sends a notification from one action.
- One Electron smoke run built from `HEAD` with an isolated `NEKODE_USER_DATA` (`.agents/skills/electron-e2e/SKILL.md`) covers criteria 1, 2 and 4.
