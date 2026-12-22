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
3. The button stays visible but disabled, with the reason in its title, when no AI profile applies, when OpenWhispr desktop dictation is the selected method, when dictation is unavailable or busy elsewhere, and while the form creates the item. The method and profile are current when the form is shown again after a settings change.
4. An AI take uses its own dictation destination, `{ kind: 'kanban-task-ai' }`, with no other keys. Main skips all dictation post-processing for it, both `provider_native` and `external_llm`. It uses the global dictionary, like `kanban-task`.
5. The AI receives the current title, the current description and the new transcript as data, separate from the instruction. The result replaces both fields. Status, priority and parent never change, and nothing is saved before `Create`.
6. The prompt has two parts: the editable instruction and a fixed part added by NeKode that carries the data and the required output format. The default instruction asks for the language of the recording, a concise and faithful text, and no content the user did not say.
7. The answer is valid only when the whole trimmed output is one JSON object, optionally inside a single Markdown code fence, with exactly the keys `title` (a non-blank string on one line) and `description` (a string).
8. While the AI works, Title, Description and `Create` are locked, Ctrl+Enter does nothing, and the button shows progress. While the take is recording or transcribing, `Create` is disabled, as for plain dictation.
9. After a successful result the form shows `Undo`. It restores the title and the description from just before the AI replaced them, and disappears after use, after the task is saved, and when another take of either kind starts.
10. The instruction is one app-wide setting in App Settings > `Dictation`, with a reset to the default. A blank stored value means the default.
11. A take and its AI run belong to the form instance that started them. Closing or unmounting the form cancels both, and a late result is discarded.

## Failure and edge behavior

- Esc while recording or transcribing cancels the take. Esc while the AI works cancels the run, leaves both fields unchanged and offers `Insert transcript`. In both cases the form stays open.
- An AI error, a timeout (60 s, AI profiles rule 9) or an invalid answer shows a message in the form, leaves both fields unchanged and offers `Insert transcript`. There is no automatic insertion and no other fallback.
- `Insert transcript` appends the transcript to the field that was last focused when the take started, with the separator rule of plain dictation, and then disappears. A new take also removes it.
- A take with `no-speech`, `failed` or `cancelled` starts no AI run. A failure shows the existing dictation message.
- The profile is removed between recording and the run: main refuses the run, and the form shows that error with `Insert transcript`.
- Transcripts, prompts and answers are not logged.

## Verification sources

Expected results come from the rules above. Permanent tests, by the behavior they protect:

- Main: a `kanban-task-ai` take is transcribed without post-processing in both modes, while `kanban-task` still uses it; destination validation accepts the new kind and rejects extra keys.
- Shared: answer validation (table of valid, fenced and invalid answers) and prompt composition with quotes, newlines and marker-like text in the data.
- Form: disabled reasons, replacement of both fields only, locks, Esc in each phase, `Undo`, `Insert transcript`, late results after unmount, F8 during an AI take.
- Settings: saving and resetting the instruction, and the profile selection for the consumer.
- One end-to-end run in real Electron with isolated `NEKODE_USER_DATA` and a fixture CLI. Output quality of real AI CLIs is checked by a person and is not covered by tests.
