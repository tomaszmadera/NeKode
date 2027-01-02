# Kanban AI dictation

Path: `docs/features/kanban-ai-dictation/spec.md`.

This document is the behavioral contract of the feature (NEKODE-259, decisions from the NEKODE-226 analysis). It does not describe implementation progress.

## Goal

In the Kanban new-task form the user speaks and an AI profile fills in the title and the description. The user reviews both fields and saves the task with `Create`.

Out of scope: AI dictation in the item edit form, chats and Quick notes; a keyboard shortcut; a per-project instruction; choosing status, priority or parent by voice.

Related contracts: [AI profiles](../ai-profiles/spec.md) (selection and headless run), [Dictation hotkey and Kanban new-task dictation](../dictation-hotkey/spec.md) (plain `Dictation`, F8, take lifetime), [Kanban adapter interface](../kanban-adapter-interface/spec.md) Behaviour 14 (the form).

## Invariants and contracts

1. The new-task form shows an `AI Dictation` button next to `Dictation`. No other form shows it. Plain `Dictation` and F8 keep their behavior; F8 never starts or stops an AI take.
2. The feature is the first entry of `AI_CONSUMERS`, id `kanban-ai-dictation`, label `AI Dictation`. Its profile is selected in App Settings > `Dictation` and in Project Settings > `AI profiles` > `Headless overrides`. The run uses the board's project.
3. The button stays visible but disabled, with the reason in its title, when no AI profile applies, when OpenWhispr desktop dictation is the selected method, when dictation is unavailable, and while the form creates the item. While another dictation runs it is inactive and a click says where (rule 6 of the last section). The method and profile are current when the form is shown again after a settings change.
4. An AI take uses its own dictation destination, `{ kind: 'kanban-task-ai' }`, with no other keys. Main skips all dictation post-processing for it, both `provider_native` and `external_llm`. It uses the global dictionary, like `kanban-task`.
5. The AI receives the current title, the current description and the new transcript as data, separate from the instruction. The result replaces both fields. Status, priority and parent never change, and nothing is saved before `Create`.
6. The prompt has two parts: the editable instruction and a fixed part added by NeKode that carries the data and the required output format. The default instruction asks for the language of the recording, a concise and faithful text, and no content the user did not say.
7. The answer is valid only when the whole trimmed output is one JSON object, optionally inside a single Markdown code fence, with exactly the keys `title` (a non-blank string on one line) and `description` (a string).
8. While the AI works, Title, Description and `Create` are locked, Ctrl+Enter does nothing, and the button shows progress. While the take is recording or transcribing, `Create` is disabled, as for plain dictation.
9. After a successful result the form shows `Undo`. It restores the title and the description from just before the last AI replacement; further clicks go back one AI Dictation at a time to the user's own text, and then `Undo` disappears. Text dictated or inserted after an AI Dictation is also added to the texts that `Undo` restores, so `Undo` never removes it. Starting or cancelling a take of either kind keeps `Undo`; while a take or an AI run is active it is inactive and gives the reason in its tooltip and on click. A kept draft keeps `Undo` and `Insert transcript` (`task-board.ai-undo`, NEKODE-277).
10. The instruction is one app-wide setting in App Settings > `Dictation`, with a reset to the default. A blank stored value means the default.
11. A take and its AI run belong to the form instance that started them. Closing or unmounting the form cancels both, and a late result is discarded.

## Failure and edge behavior

- Esc while recording or transcribing cancels the take. Esc while the AI works cancels the run, leaves both fields unchanged and offers `Insert transcript`. In both cases the form stays open.
- An AI error, a timeout (60 s, AI profiles rule 9) or an invalid answer shows a message in the form, leaves both fields unchanged and offers `Insert transcript`. There is no automatic insertion and no other fallback.
- `Insert transcript` appends the transcript to the field that was last focused when the take started, with the separator rule of plain dictation, and then disappears. Starting or cancelling a new take keeps it, inactive under the same conditions as `Undo`; a later run without a result adds its transcript after the one still waiting.
- A take with `no-speech`, `failed` or `cancelled` starts no AI run. A failure shows the existing dictation message.
- The profile is removed between recording and the run: main refuses the run, and the form shows that error with `Insert transcript`.
- Transcripts, prompts and answers are not logged.

## Verification sources

Expected results come from the rules above. Permanent tests, by the behavior they protect:

- Main: a `kanban-task-ai` take is transcribed without post-processing in both modes, while `kanban-task` still uses it; destination validation accepts the new kind and rejects extra keys.
- Shared: answer validation (table of valid, fenced and invalid answers) and prompt composition with quotes, newlines and marker-like text in the data.
- Form: disabled reasons, replacement of both fields only, locks, Esc in each phase, `Undo` step by step and through a cancelled take, `Insert transcript`, late results after unmount, F8 during an AI take.
- Settings: saving and resetting the instruction, and the profile selection for the consumer.
- One end-to-end run in real Electron with isolated `NEKODE_USER_DATA` and a fixture CLI. Output quality of real AI CLIs is checked by a person and is not covered by tests.

## Task from the toolbar microphone (NEKODE-277)

Rules named `task-board` come from the designs prototype `nekode`, section `task-board`. The form rules above change only in `Undo` and `Insert transcript` (rule 9 and Failure and edge behavior); this path adds a task without the form and without a review of the AI text.

1. The microphone beside `New task` starts recording without opening the form. While recording it shows the live audio level meter with the elapsed time and stops the recording on click, and `Cancel dictation` appears beside it (`task-board.voice`, NEKODE-327).
2. Stop shows `Adding…`. The AI writes the title and description, and the task is created in Todo without a priority or parent. A `success` notification `Task added to Todo in <project>` gives its ref and title. Focus, search and an open form do not change (`task-board.voice-add`).
3. `Cancel dictation`, or Escape on the dictation buttons, prevents the task until the request goes to the tracker. After that Cancel is inactive and gives the reason in its tooltip and on click, because the request cannot be withdrawn (`task-board.voice-cancel`).
4. Switching to another tab or project ends the recording, and the task goes to the project where it started. Opening task details does not end it; stop stays in the toolbar (`task-board.voice-leave`).
5. The microphone is inactive and gives the reason in its tooltip and on click when no AI profile applies to `AI Dictation`, the board has no Todo column, dictation is unavailable (turned off, or its provider is not configured), or OpenWhispr desktop dictation is the selected method (`task-board.voice-off`).
6. While the form, the toolbar, a chat or Quick notes dictates, another dictation does not start, and a message says where the first one runs and to finish it (`task-board.voice-one`). While the Quick notes panel is open, its refusal appears inside the panel. On the board the message stands at the bottom, clear of the search; on other tabs it stands below the action row and an open Task progress panel. Clicks pass through it.
7. When the task cannot be added (recording, transcription, AI or tracker failure, or a changed task source of the project), an `error` notification `Task not added in <project>` gives the reason and stays until closed (`task-board.voice-failed`). With a transcript it says `Your words are kept.` and has `Open in New task`, also in the notification center. The button opens New task in the project where the recording started and appends the transcript to Description; text already in the form stays, `Undo` of an earlier AI Dictation keeps the transcript too, and an open New subtask is kept as a draft. After Dismiss or Clear all in the center, such a notification becomes a `Dismissed` row with `Undo` until the center closes, announced to screen readers, so the transcript is not lost by accident. When the form cannot open or a dictation runs in it, a message gives the reason, visible above any open window, and the notification stays. The action works once and lives in renderer memory: after a reload the notification remains without the button and that sentence.
8. The task never goes to another tracker than the one selected when the recording started. The source is compared again just before the create request.
9. Notification texts keep the limits of the [notifications](../notifications/spec.md) contract: a long project name or task title is shortened with an ellipsis, so the notification is never rejected.
