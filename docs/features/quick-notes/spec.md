# Quick notes

Status: Delivered (multiple notes and in-app dictation).
Path: `docs/features/quick-notes/spec.md`.

## Goal and scope

People can capture several independent notes from the Quick notes title-bar popover without leaving the current chat, terminal or file tab. The same delivery includes manual capture and a microphone action that saves each completed dictation as its own note. Notes belong to the local NeKode user profile and are available across projects, including with no project selected.

- NEKODE-204 drafted the interaction. NEKODE-207 covered the single-note version and verification on Windows and Linux.
- The [plugin system](../plugin-system/spec.md) owns plugin discovery, enablement, process lifecycle and title-bar placement.

## Behaviour

- Enable the bundled plugin in App settings > `Plugins`. It starts disabled. The title-bar button shows the plugin name and opens the popover without changing the selected project, active tab or terminal session. A microphone icon beside that button starts or stops the same dictation without opening the popover; its tooltip and disabled state explain unavailable and busy states.
- The popover opens to a list ordered by creation time, newest first. Each row shows the first non-blank line of its plain-text note and a creation date. Selecting a row opens the note for editing. A fresh profile shows an empty list with the capture actions available.
- `New note` opens a blank draft. `Save` and `Ctrl+Enter` create or update the selected note. A confirmed `Save` or `Ctrl+Enter` save returns to the notes list with the status `"Note saved."`, and a new note appears first (`quick-notes.save`); a failed or unconfirmed save keeps the draft in the editor for recovery. When the editor is empty or contains only whitespace, `Save` is disabled, `Ctrl+Enter` does nothing, and leaving an empty new note drops it from the list (`quick-notes.save-empty`). Existing notes and unsaved drafts can be deleted after confirmation. A save, edit or deletion applies to one note. Editing leaves its creation date and position unchanged.
- Right-clicking a saved note or unsaved draft opens a context menu with `Copy content` and `Delete`. A middle click on a note or draft copies its content. Copying a note with a local unsaved draft copies that draft text. The copy result is a global notification ([notifications](../notifications/spec.md) rule 22): a successful copy shows a `success` toast `Quick notes` / `Note copied`; a failed copy shows an `error` toast `Copy failed` or `Copy failed: <reason>`. The popover shows no local copy message. Deleting from the context menu or from an open note asks for confirmation with the first non-blank line (truncated to 60 characters with an ellipsis), states `"This cannot be undone."`, and focuses `Cancel` (`quick-notes.delete`). When the note has an unsaved draft, the prompt says `"the note and its draft"`; for a never-saved draft it says `"the draft"`; when there is no draft, the prompt omits any mention of a draft (`quick-notes.delete-draft`).
- Opening the list focuses `New note`. The labelled multiline editor takes focus when it opens. Enter adds a line. During input method composition, `Ctrl+Enter` leaves the composition active. The editor is read-only while a save is in flight and shows `Saving…` until the result.
- Each draft belongs to its own note or new-note editor. Leaving a note with unsaved text preserves the text and shows a `Draft` badge on its row in the list (`quick-notes.draft`). Closing the popover, moving between notes, switching projects, and restarting or temporarily disabling the plugin preserve drafts in the window. Keep the existing quit warning for any draft or unconfirmed write that could be lost.
- Escape, the close control and a click outside dismiss the popover. Keeping NeKode open from the quit prompt preserves drafts. When terminals are also running, the same prompt names both consequences.
- The title-bar microphone icon or `Dictate note` starts recording. Stopping submits the recording for transcription. A successful non-blank transcript creates one separate note, adds it to the top of the list and opens it for editing when the same popover is still open. The user sees recording, transcription, save and error states. An existing draft remains available.
- Completing dictation after the popover closes keeps the result in Quick notes and confirms the save with a global notification; in an open popover the confirmation stands in the popover ([notifications](../notifications/spec.md) rule 22). Finishing while another note or a newer draft is selected keeps that selection. New dictation and chat recording share the app's single in-app recording session.
- When dictation is unavailable, the microphone control explains the reason. Automatic capture uses the configured in-app speech-to-text provider and works independently of chat selection. OpenWhispr Desktop shortcut mode lacks an app-owned completion result, so automatic capture is unavailable in that mode.

## Storage, authorization and recovery

- Import an existing non-empty single-note record once, preserving its exact text. A missing file or an empty saved text starts with no notes. The original file stays intact through migration. Repeated starts, deletion of the imported note and interrupted migration must never duplicate or resurrect it. On an unreadable or invalid record, show the error and keep the original file.
- The bundled plugin owns local storage. Use stable note IDs, creation dates and revision checks for edits and deletes. Preserve the existing 16 KiB UTF-8 limit per note, literal text and Unicode. Apply atomic writes and bounded validation. List transfer carries previews and metadata, and loads full text on selection. A plugin that overrides the bundled ID has no access to the store or capture controls.
- The host supplies the storage directory under the user's profile to the bundled plugin. `notes.json` holds the collection and marks migration complete. The legacy single-note record lives in `note.json`. The renderer receives note data through the typed API and has no path to either file.
- Preserve over-limit input for editing and show the limit near the editor. When a write fails or the result is unconfirmed, preserve the draft and read the current note before retry. A confirmed match reconciles the previous write. On a conflict, keep the draft and offer to use the saved text or save against the current revision. A stale revision must be checked again before writing.
- Manual writes require an explicit action. Starting and stopping `Dictate note` authorizes creation of one note from that take. A take stays associated with Quick notes through chat and project changes. Discard canceled or stale results. A repeated result or retry after uncertainty must reconcile the previous creation before allowing a second write.
- Cancellation, failed transcription and blank results create no note. A non-blank transcript that exceeds the limit or fails to save remains editable as a draft. Prompt before quitting when an outstanding capture or write could lose text. Show confirmation only after the plugin confirms the committed note.
- Saved note text stays in the profile. A new recording goes only through the user's configured speech-to-text provider, with the existing local or cloud disclosure. Quick notes sends no saved note text or project context to the provider and applies no external transcript post-processing. Audio follows the existing dictation cleanup rules. Keep contents and audio out of logs.
- Preserve existing plugin API 1 and 2 behavior and normal chat dictation. Keep the Quick notes collection operations on a typed bundled-only boundary with sender, active instance, payload, note ID and revision validation. Keep microphone ownership in NeKode.

## Acceptance and verification

1. Reopen an upgraded profile twice. The original text appears once with Unicode and whitespace intact. Create two notes, edit one and delete one. Verify the list, text and ordering after restart and project switching. Verify an empty legacy record and a failed migration, including retry and recovery.
2. Switch between two drafts without losing text. Force a stale revision, a failed write and a lost acknowledgement. Check each outcome and the quit warning against the affected note, including after a plugin restart.
3. Use a configured in-app provider to dictate two notes. Each successful take appears at the top after one save, survives restart and leaves existing notes and drafts intact. Repeat with no project selected and while switching chats and projects. Check canceled, blank, oversized, late and duplicate results, including a failed save that leaves an editable draft.
4. Verify unavailable control behavior, including the desktop shortcut mode. Exercise normal chat dictation, concurrent start attempts, and an ordinary action in a plugin using API 1 or 2.

Keep regression tests for migration, revision and retry safety, target routing, and the bundled-only boundary. Use a Windows Electron smoke check with an isolated profile for the popover, restart persistence and target focus. Run a Linux smoke check when requested or when a concrete platform difference puts a changed behavior at risk. Exercise recording and result routing with a local test fixture or provider.

## Out of scope

Project or chat notebooks, titles as separate fields, search, tags, Markdown preview, attachments, sync, export, automatic clipboard capture, sending notes to agents, a global shortcut and a new transcription provider.

## Implementation references

- The [collection contract](../../../src/shared/contracts/quick-notes-contract.ts) defines the typed actions and response limits. The [note store](../../../plugins/quick-notes/src/note-store.ts) owns the migration and write logic.
- The [dictation contract](../../../src/shared/contracts/dictation-contract.ts) defines the typed `DictationDestination` (`{ kind: 'quick-notes' }`). The [dictation service](../../../src/main/services/dictation/dictation-service.ts) transcribes Quick notes takes without chat or project context and without external LLM post-processing, and returns `DictationResult` with the owning destination.
- The app-level [dictation controller](../../../src/renderer/src/lib/dictation/controller.ts) and [dictation hook](../../../src/renderer/src/hooks/useDictation.ts) share one in-app recording session between chat prompts and Quick notes. [Quick notes state](../../../src/renderer/src/components/plugins/useQuickNotes.ts) reconciles one note creation per authorized take and disables automatic capture when [desktop dictation](../openwhispr-dictation/desktop-integration.md) shortcut mode is selected.
- The [plugin system contract](../plugin-system/spec.md#bundled-quick-notes) describes access to the private boundary. The [plugin author guide](../plugin-system/authoring.md#view) defines the API for other plugins.
