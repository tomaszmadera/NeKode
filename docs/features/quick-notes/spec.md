# Quick notes

Status: Approved for implementation in NEKODE-207, based on the NEKODE-204 draft.
Path: `docs/features/quick-notes/spec.md`.

## Goal

Let someone working in NeKode capture a thought, command or reminder without leaving the current chat, terminal or file tab. A saved note is available the next time they open the app.

## Related requirements

- NEKODE-204 drafted the interaction. NEKODE-207 covers delivery and verification on Windows and Linux.
- [Plugin system](../plugin-system/spec.md) owns plugin discovery, enablement, process lifecycle and title-bar placement.

## Scope

- One plain-text scratchpad per NeKode user profile, shared across every project and available before a project is selected.
- One bundled `Quick notes` plugin, disabled by default, with the `titleBar` placement. The plugin owns note persistence. NeKode renders its editor.
- Read, edit, save and clear text in the title-bar popover. To clear a saved note, empty the editor and select `Save`.

## Non-goals

Project or chat notebooks, multiple named notes, search, tags, Markdown preview, attachments, sync, export, automatic clipboard capture and sending notes to agents. An application-wide keyboard shortcut is outside this version.

## Behaviour

1. Enable `Quick notes` in App settings > `Plugins`. The `Quick notes` title-bar button opens a popover without changing the selected project, active tab or terminal session. The title bar shows the plugin name without exposing note text.
2. The popover has a labelled multiline editor and a `Save` button. Once the editor is ready, it takes focus. Enter adds a line. `Ctrl+Enter` saves when the editor has focus, except while an input method is composing text. `Save` is unavailable while the text equals the last saved value or a save is in flight.
3. While a save is in flight the editor is read-only. NeKode shows `Saving…` until the result, then `Saved` only after the plugin confirms the committed text. Saving an empty string is valid.
4. Escape, the close control and a click outside dismiss the popover. Reopening it in the same window restores the draft and its save state. Switching projects preserves the same saved note and draft. An unsaved draft is held for the life of the window, including through a plugin restart or temporary disablement. If closing the window or quitting NeKode could discard a draft or leave a save unconfirmed, include Quick notes in the app's quit confirmation before teardown starts. Keeping the window open preserves the draft. If terminals are also running, the same prompt names both consequences.
5. After an application restart the editor loads the committed text. The initial committed text is empty. Restarting or disabling and re-enabling the plugin preserves the committed note.

## Business rules

- The saved text is plain text limited to 16 KiB encoded as UTF-8. Preserve Unicode, line breaks and leading and trailing spaces. Over-limit input remains editable and is rejected as a whole with a message near the editor. Only the exact empty string clears the note.
- A save replaces the full scratchpad using the revision last seen by the editor. The plugin serializes writes and rejects stale revisions before changing storage. A saved value and its revision are committed together, so restart recovers either the previous record or the new one.
- While the draft differs from its saved base, incoming views must preserve the draft. An incoming view that confirms the submitted text at a newer revision reconciles an unconfirmed save. If the committed text changed to a different value, preserve the draft and show the conflict. Offer an explicit choice to use the saved text or to save the draft against the latest revision. A further revision change requires another check.

## Authorization

Only an explicit save from the current `Quick notes` editor can write the note. Main validates the renderer sender, enabled plugin instance, active editor/action and bounded payload. The plugin checks the text and revision at the write boundary. The note stays in the local app profile and is stored as ordinary local text. Its contents stay out of project files, agent input, clipboard automation, logs, status messages and network requests.

## Data / API

- The plugin stores one versioned record containing text and revision in a dedicated directory under NeKode user data. The host supplies the location when launching the bundled plugin. It must not pass that directory to a user plugin that overrides the bundled ID. The directory is separate from the plugin installation and is independent of every project root.
- Plugin API 2 adds an optional declarative multiline text editor in the title-bar popover. The editor view carries its committed text, revision and save action. The existing typed renderer-to-main action path carries a validated text and revision for that editor action. The host renders the control and sends the save to the owning plugin, which publishes the resulting committed value. The renderer never receives a filesystem path for the store.
- The host negotiates the version declared in each manifest. API 1 keeps its existing view schema and action payload, including Docker. Plugin-provided HTML, scripts and arbitrary renderer components remain outside the view contract.

## Edge cases and errors

- A missing note file starts with an empty note. An unreadable or malformed record shows a load error and prevents saving until loading succeeds. The existing record stays intact.
- A failed write keeps the last committed version and leaves the draft available for retry. A timeout or process exit before acknowledgement leaves the result unconfirmed. Reconcile against a view produced after the outstanding write has settled, or against the first valid view of the replacement instance, before allowing a subsequent save. Recovery may request a fresh view and never resubmits the write automatically.
- During startup or a restart the popover reports the plugin state. A reopened editor restores the draft after a valid view arrives. A late view from a stopped instance cannot replace the current editor state.
- Text resembling Markdown, HTML or a command stays literal. Notes remain available while offline and with local, WSL or SSH projects selected because they use the app profile on the machine running NeKode.

## Acceptance criteria

1. Enable the plugin in a profile with no selected project. Open the popover and verify keyboard focus is on the empty editor.
2. Paste a multiline note with Polish characters, emoji and trailing spaces. Save it with `Ctrl+Enter`, reopen the popover, switch projects and restart NeKode. The same text is present after each action. Clear it with `Save` and verify the empty value after restart.
3. Enter a draft, close the popover with Escape and reopen it. The draft is still editable and the saved value has not changed. Restart or temporarily disable the plugin and reopen it. The draft survives both. Closing the window with the draft prompts before discarding it, and canceling keeps the draft.
4. Submit 16 KiB of UTF-8 text and then try submitting 16 KiB plus one byte. The first fits. The second keeps the draft visible, reports the limit and preserves the earlier committed value.
5. Simulate a disk write failure and a lost acknowledgement. In both cases the editor preserves the draft and never claims `Saved` without confirmation. A late result or retry cannot overwrite a newer revision.
6. With Docker enabled alongside `Quick notes`, open its popover and invoke an existing action. Its API 1 view and action behavior continue to work.

## Required tests

- Persistence tests using a temporary profile directory. Cover first run, round-trip across a restart, empty saves, Unicode and whitespace, a failed atomic replacement, malformed data and stale writes. Use the record and text rules above as the expected results.
- Plugin host tests cover version compatibility, accepted editor saves and rejection of forged actions, invalid revisions and oversized payloads at the boundary. Reuse API 1 and Docker tests for the existing behavior.
- Renderer and quit-gate tests cover focus, `Ctrl+Enter` and IME behavior, draft retention through popover dismissal, plugin disablement and view updates, recovery after a failed save, and cancellation before teardown with a draft or unconfirmed save. Use the user flows above as the expected results.
- A real Electron smoke run on Windows and Linux exercises the title-bar popover and save/restart, including replacing an existing note. Unit tests alone cannot exercise native window focus and file replacement on both platforms.

## Relevant SDD / ADR

- [Plugin system contract](../plugin-system/spec.md#view-model) and [plugin author guide](../plugin-system/authoring.md#view) define the current declarative UI.
- [Plugin API version, view and action types](../../../src/shared/contracts/plugins-contract.ts#L9), [main action dispatch](../../../src/main/services/plugins/plugin-service.ts#L252) and [title-bar popover](../../../src/renderer/src/components/plugins/PluginTitleBar.tsx#L49) are the extension points. The existing action carries `actionId` and `targetId`; the current view has no editable field.
- On acceptance, update the plugin system contract with the new API version and author-facing schema alongside the implementation.
