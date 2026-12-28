# Dictation hotkey and Kanban new-task dictation

This file is the behavioral contract for a feature. Agents implement from it. Do not put execution progress, file checklists, or architecture history here.

Path: `docs/features/dictation-hotkey/spec.md`.

## Goal

The user starts and stops dictation from the keyboard with F8 on every surface where NeKode offers dictation, and can dictate the title or description of a new Kanban task. In the Kanban new-task form, Ctrl+Enter creates the task from any field.

## Related requirements

- Plane NEKODE-223 ("F8 uruchamia dyktowanie + Ctrl-Enter w Kanban triggeruje Create").
- User decision 2026-12-08: F8 works wherever dictation is possible; today that is a chat session prompt and adding a task in Kanban.
- Parent contracts: [OpenWhispr dictation](../openwhispr-dictation/spec.md) (desktop method, DFR-002 focus-before-dispatch), [dictation provider architecture](../dictation-provider-architecture/spec.md) (local controller), [Kanban adapter interface](../kanban-adapter-interface/spec.md) Behaviour 14 (New task form).

## Scope

- One application-wide F8 shortcut that toggles dictation on the dictation surface the user is working in.
- Dictation surfaces: the chat prompt (`PromptActions`), the Kanban new-task form, and the Quick notes panel (it already offers dictation, so the "wherever dictation is possible" rule covers it).
- A `Dictation` button in the Kanban new-task form and a new dictation destination for it.
- Ctrl+Enter submits the Kanban new-task form.

## Non-goals

- No configurable key binding; F8 is fixed.
- No dictation in the Kanban item edit form, settings dialogs, or other inputs.
- No change to the desktop (OpenWhispr) shortcut chord, the provider registry, post-processing, or the dictionary. The new destination uses the global dictionary, as Quick notes does.
- No Ctrl+Enter in other Kanban forms.
- No macOS Cmd+Enter variant.

## Behaviour

1. Shortcut. A plain F8 keydown (no Ctrl, Alt, Shift, or Meta) is the dictation shortcut. Only the first keydown of a held key acts; auto-repeat keydowns are consumed under Behaviour 4 but perform nothing. It is handled once at the window level in the capture phase, before xterm or any field sees it.
2. Target resolution. Each mounted dictation surface registers its root element. The target is the registered surface whose root contains the focused element. When the focus is inside no surface and is not in an editable element (input, textarea, select, contenteditable), the target is the only registered surface that is visible; with zero or several visible surfaces there is no target. A chat surface's root covers its console and its prompt actions, so F8 in a focused console targets that chat.
3. Action. F8 performs exactly what a click on the target surface's Dictation control performs at that moment: start, stop, or (desktop method) send the OpenWhispr shortcut. When that control is disabled or the surface is in a state where a click does nothing (for example transcribing), F8 does nothing and shows no new error. Esc keeps its existing cancel meaning.
4. Consumption. When F8 has a target, the event is prevented and stopped, so a chat console never receives the F8 escape sequence. When there is no target, F8 is not consumed.
5. Kanban Dictation button. The new-task form shows a `Dictation` button in its button row, after `Cancel`. It mirrors the chat button's labels and states (`Dictation`, `Recording (Ns)...` with the level meter, `Processing...`, `Transcribing...`) and is disabled with an explanatory title when dictation is unavailable, while the form is creating the item, or while AI Dictation fills in the fields. While another dictation runs it is inactive, and its title and a click or F8 say where to finish it first; the chat and Quick notes controls do the same ([Kanban AI dictation](../kanban-ai-dictation/spec.md), Task from the toolbar microphone, rule 6).
6. Kanban target field. The form remembers the last focused of its Title and Description fields; before either is focused the target is Title. With the local controller, the transcript text of a successful take is appended to the target field as remembered when the take started: when the field is non-empty and does not end with whitespace, one space separates it. With the desktop method, the form focuses the target field, places the caret at the end, and then sends the shortcut (DFR-002); OpenWhispr pastes into the focused field.
7. Kanban take lifetime. A take started from the form belongs to that form instance only. Closing the form (Cancel, Escape while the form is idle, a successful create) or otherwise unmounting it cancels an active take of that form. A board hidden by a project or tab switch keeps its form mounted; its take continues and its transcript still lands in that form. Escape while that take is busy cancels the take and keeps the form open. A result delivered after the form is gone is discarded; it is never inserted into a chat or another form.
8. Create while dictating. While the form's own take is recording or transcribing, Create is disabled and Ctrl+Enter does nothing.
9. Ctrl+Enter. In the new-task form, a Ctrl+Enter keydown (Ctrl only, no Alt, Shift, or Meta) from any element inside the form submits it exactly as the `Create` button does. When Create is disabled (empty title, no status, busy, own take busy) it does nothing. The event is prevented so the textarea gets no newline. Plain Enter keeps its current behavior (submits from Title, inserts a newline in Description).
10. Quick notes. F8 inside the Quick notes panel performs what its visible dictation control does: `Dictate note` when idle, `Stop dictation` while recording, nothing otherwise.
11. Discoverability. The chat and Kanban Dictation button titles mention `(F8)`.

## Business rules

- At most one take exists at a time (unchanged controller rule); F8 never starts a second take on another surface while one is busy, because the target's own control only says where the first take runs.
- A chat take keeps its target-loss protection and orphaned-transcript behavior unchanged. The Kanban destination is excluded from chat target-loss handling, as Quick notes is.

## Authorization

none

## Data / API

- `DictationDestination` gains `{ kind: 'kanban-task' }`. `isDictationDestination` accepts it with no other keys. A `DictationResult` with this destination has `chatId: ''`. Main validates it in `dictation:start` like `quick-notes` and resolves no chat project for the dictionary. Unlike Quick notes, a Kanban take uses the configured post-processing, including the external LLM mode, as a chat take does.
- [Kanban AI dictation](../kanban-ai-dictation/spec.md) adds the destination `{ kind: 'kanban-task-ai' }` for its own button in the same form. It is also excluded from chat target-loss handling, skips post-processing, and is never started or stopped by F8.
- No persistence change. Typed IPC channels are unchanged except the widened destination union.

## Edge cases

- F8 while a settings dialog field is focused: no target (editable element outside every surface); F8 passes through.
- F8 with the Kanban form open and focus on the form's Status select: the form is the target (focus inside its root).
- F8 on the Kanban board with the form closed: no Kanban surface is registered; with no other visible surface F8 does nothing.
- Two chats visible (split views): focus decides; with focus outside both, no target.
- Title emptied by the user while recording: the transcript still appends to the remembered field.
- A take with `no-speech`, `failed`, or `cancelled` inserts nothing; a failure shows its message in the form like the chat prompt.

## Errors

- Dictation errors and warnings of a Kanban take appear inside the form as `role="alert"` / `role="status"` text, using the existing dictation error messages. Create errors stay as today.
- No silent fallback between the desktop and local methods.

## Acceptance criteria

1. F8 with focus in a chat console starts dictation for that chat; a second F8 stops it; the console receives no input from either press.
2. F8 with a chat selected and focus on the page body starts dictation for that chat when it is the only visible surface.
3. F8 with modifiers, or F8 in an editable element outside every surface, does nothing and is not consumed. An auto-repeat F8 with a target is consumed and does nothing.
4. With the Kanban form open, F8 starts a take whose destination is `kanban-task`; a successful transcript is appended to the remembered field with the separator rule; a chat prompt does not receive it.
5. Desktop method: F8 or the button in the form focuses the target field with the caret at the end before the shortcut IPC call.
6. Closing the form, Escape while idle, a successful create, or unmounting cancels the form's active take; Escape while busy cancels only the take.
7. Ctrl+Enter in Title, Description, Status, or Priority submits a valid form once; it does nothing when Create is disabled, and the Description gets no newline.
8. F8 inside Quick notes toggles its dictation like its button.
9. `isDictationDestination` and main-side `dictation:start` validation accept `{ kind: 'kanban-task' }` and reject it with extra keys.

## Required tests

- Hotkey resolver unit tests (focus containment, visible-only fallback, editable-element exclusion, modifiers, repeat, consumption): expected results from Behaviour 1-4.
- `PromptActions`/`ChatTerminal` test: F8 toggles start/stop for the owning chat and xterm receives nothing (AC1, AC2).
- `KanbanCreateTaskForm` tests: Dictation button states, append and separator rule, desktop focus-before-activate order, cancel on close/escape/create/unmount, Create disabled while busy, Ctrl+Enter submit and no-op (AC4-AC7).
- Quick notes test for F8 (AC8).
- Contract tests for `isDictationDestination` and IPC validation (AC9); controller test that a `kanban-task` result bypasses chat target-loss.
- Existing dictation, Kanban, and Quick notes tests stay green unchanged except for intentional title text.

## Relevant SDD / ADR

none
