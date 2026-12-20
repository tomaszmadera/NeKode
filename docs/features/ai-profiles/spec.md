# AI profiles

Status: Not delivered (NEKODE-241; contract accepted by the maintainer on 2026-12-19, replacing `headless-agent-profiles`).
Path: `docs/features/ai-profiles/spec.md`.

This document is the behavioral contract of the feature. It does not describe implementation progress.

## Goal

You configure an AI application once, as an AI profile: the CLI (such as Codex CLI) and how NeKode uses it. Every place in NeKode that needs AI selects a profile explicitly in its own settings: an app feature, a project, or a plugin. The first consumer is AI dictation in the Kanban new-task form (NEKODE-226).

A profile has usage modes:

- **Chat**: an interactive terminal without a prompt (New Chat). Today's `interactiveArgs` override.
- **Task**: an interactive terminal that starts with a prompt (Kanban Start and Resume). Today's `args` with one `{prompt}`.
- **Headless**: one prompt in, plain text out, no terminal. New in this contract.

Out of scope:

- Direct model API profiles (such as OpenRouter), API keys in NeKode, choosing a model inside a CLI, and structured JSON output. A later contract can add an API kind of profile that offers only the headless mode; nothing in this contract may prevent that.
- Prompt delivery over `stdin`, streaming output, progress events, and attaching a headless run to a chat.
- Installing CLIs, logging in, and guessing headless flags from the agent name.
- Consumers themselves: AI dictation (NEKODE-226) and later features own their UI, prompts and parsing of the returned text.

## Related contracts

- [Global agent profiles](../global-agent-profiles/spec.md): the profile library, the one-line command grammar, templates, project opt-in and the chat override. This contract extends that library; its rules stay valid unless a rule below amends them.
- [New Chat menu](../new-chat-agent-menu/spec.md) and [Kanban agent profiles](../kanban-adapter-interface/spec.md#agent-profiles): chat and task launch, unchanged.
- [Plugin system](../plugin-system/spec.md): host API 5 below extends it.
- [Product requirements](../../product/requirements.md): agents are CLI processes and the app does not call model APIs directly. Headless mode keeps that: the CLI owns the model call, its login and its key.

## Invariants and contracts

### Library and modes

1. There is one profile library. App Settings shows it as `AI profiles` (renamed from `Agents`); a profile keeps its id, name, executable, task argv and optional chat override exactly as today. Stored identifiers (`agents.library`, `agentProfiles:*` channels) do not change.
2. A profile gains an optional `headlessArgs: string[]`: the complete argv of a headless run, with exactly one whole `{prompt}` element. Absence means the profile has no headless mode. Validation is identical in the IPC schema, the save service and the read path: `null`, a non-array, a non-string element, NUL, zero or several `{prompt}` elements and `{prompt}` inside another argument are rejected before saving. A failed read of saved data is an explicit error, never an empty library.
3. The profile form shows the three modes together. Chat and headless are optional switches; task stays required, as today. The headless field uses the same one-line argv grammar as `Command`; turning the switch off and saving removes `headlessArgs`. Saved profiles without the new field stay valid with no data migration.
4. The form offers `Test headless` for a saved profile with headless mode. It sends a fixed short prompt through the headless runner in the local environment and shows the returned text or the typed error. It never runs automatically, including on save.
5. Templates may propose `headlessArgs` only after their argv and plain-text stdout are verified against the real CLI. They prefer read-only or no-tools flags when the CLI supports them, and never silently add flags that widen permissions, approvals or the sandbox; such a template stays manual. Unverified templates propose no headless mode and the form says that the headless field is manual for them.

### Headless runner

6. Main starts the profile executable through argv with `shell: false`, never through a shell, `cmd /c` or PowerShell text. The prompt replaces the one `{prompt}` element as a whole.
7. On Windows, name resolution matches interactive launches (`.exe`/`.com` before `.cmd`/`.bat` along `PATH`). An npm-generated `.cmd` shim is unwrapped into `node.exe` plus its target `.js` script and run without a shell. Any other `.cmd` or `.bat` file is rejected with a typed error; there is no fallback to `cmd /c`.
8. The working directory is the project directory, or the user's home directory for a run without a project (rule 4). A WSL project, and a Local project whose terminal shell is WSL, run inside that distribution exactly like Kanban Start (the existing `wsl.exe --exec` boundary) and require a Linux executable inside the distribution. An SSH project runs through the existing SSH command path with its typed timeout and connection errors.
9. `stdin` is closed. The run is bounded by a 60 s timeout (a named constant in main), a maximum captured stdout size and caller cancellation. Exceeding a bound or cancelling kills the process tree and returns a typed error; partial output is never returned as a result.
10. The result is the whole stdout as a UTF-8 string, unchanged. The caller validates it. Stderr is kept only as a bounded diagnostic tail of an error. Prompts, arguments and outputs are not logged.
11. A headless run creates no chat, no terminal session and no file writes by NeKode. What the CLI does in the working directory is governed by the argv the user saved; NeKode adds or strips no flags.

### Selection by consumers

12. A consumer is a stable id for a place that needs headless AI. App features declare their consumer ids in shared code (id, English label, description); NEKODE-226 adds the first one. A plugin is a consumer through its own settings (rule 19).
13. App Settings > `AI profiles` stores a `Default AI profile` (`null` by default). A consumer's own settings page shows `AI profile` with `Use default (<name or none>)` and every profile that has headless mode.
14. Project Settings > `AI profiles` includes `Headless overrides` below the chat and task profiles. Here you can override the default headless AI profile and the selection of each registered app-feature consumer. An empty override inherits the app value.
15. Effective profile for consumer C in project P, first match wins:
    1. P's override for C.
    2. The app selection for C.
    3. P's default AI profile override.
    4. The app default AI profile.
    5. None: the consumer is disabled and shows why, with a link to the setting that fixes it.
16. Only profiles with headless mode can be selected or stay selected. The selections in `Chat and task profiles` are independent of this resolution. Selecting a profile for a consumer gives it permission to run the profile in that place.
17. Main resolves the profile and re-reads its current definition at run time from the consumer id and project id. The renderer never supplies a profile definition, and a direct IPC request for a consumer whose effective profile is none is refused.
18. Deleting a profile or removing its headless mode while any selection references it (app default, app consumer, project override, plugin field value) is refused with an explanation naming each place. Deleting a project deletes its AI overrides and its plugin overrides (`project.plugins:<id>`).

### Plugins (host API 5)

19. API 5 inherits API 4 and adds the config field type `aiProfile`. Its value is a profile id or empty (`Use default`); it supports `projectOverridable`. A plugin may declare at most one such field.
20. API 5 adds the plugin-to-host request `ai/run` with `{prompt}`. The host resolves the profile from the plugin's effective field value for the active project, then the project and app default AI profile, using rule 15 from step 3. It runs the headless runner in the active project's environment, or locally without an active project, and answers `{text}` or a JSON-RPC error carrying the typed error code. A plugin without an `aiProfile` field, or from API 1-4, gets a JSON-RPC method-not-found error (-32601); the plugin keeps running. `ai/run` honours `$/cancelRequest` and the plugin's exit cancels its runs.
21. At most one `ai/run` per plugin runs at a time; a second concurrent request is refused with a busy error, never queued silently. A cancelled run holds the plugin's slot until its CLI is gone, also across a plugin restart.

### Data

22. `headlessArgs` is stored on the profile inside the existing library document (version 1). The app selections are a separate `app_state` document `ai.selection` `{version: 1, defaultProfileId, consumers: {[consumerId]: profileId}}`; project overrides are `project.aiSelection:<projectId>` with the same shape. Plugin field values stay in the plugin settings documents. Selection documents are validated on read like the library; a dangling reference is an explicit error, not a silent reset.
23. IPC adds operations to read and save the app and project selections, list consumers with their effective profiles, run a headless request for a consumer, and test a profile. `src/shared/ipc-contract.ts` stays the only contract source; channel names are set by the implementation.

## Failure and edge behavior

- Typed errors, each with its own code: validation, missing project or profile, profile without headless mode, no effective profile, unsupported Windows batch file, executable not found, spawn failure, non-zero exit (with exit code and stderr tail), timeout, output overflow, cancellation, busy (plugins), and existing SSH or WSL errors. None falls back to another profile, a shell, raw input or a model API.
- A profile edited, deselected or deleted while a consumer prepares a run: main resolves at run time and refuses when nothing qualifies.
- A prompt with quotes, new lines or shell characters travels as one argv element. A prompt beyond the Windows command-line limit (about 32 KB) fails explicitly; it is never truncated.
- Empty stdout with exit code 0 returns an empty string; the caller decides.
- A CLI that prints progress lines on stdout: the text is returned unchanged.
- A WSL project whose executable resolves to a Windows binary: rejected before the run.
- An SSH connection dropping mid-run: the existing typed SSH error, no partial result.
- The active project changes during a plugin `ai/run`: the run keeps the project resolved at its start.

## Verification sources

Acceptance criteria:

1. A profile can save, edit, copy and remove `headlessArgs`; chat and task launches behave exactly as before; profiles saved before the change load unchanged.
2. `Test headless` on a fixture CLI returns its stdout; each typed error in the failure list above appears for its cause, with no partial result, and cancellation and timeout kill the process tree.
3. On Windows an npm `.cmd` shim runs through `node.exe` without a shell, and another `.cmd` or `.bat` is refused.
4. Local, WSL and SSH projects run through their environment boundary.
5. The resolution order of rule 15 holds for every step, including none, and does not depend on the selections in `Chat and task profiles`.
6. Deleting a referenced profile or removing its headless mode is refused and names every referencing place.
7. An API 5 plugin with an `aiProfile` field gets `{text}` from `ai/run`; API 1-4 plugins and plugins without the field get a JSON-RPC method-not-found error (-32601) and the plugin keeps running; a concurrent second call gets the busy error; cancellation and plugin exit kill the run.
8. Required tests, lint and typecheck pass, and a Windows smoke in an isolated userData runs a fixture CLI headless through `Test headless` and through the example plugin.

Tests that persist, by behavior:

- Contract and validation of `headlessArgs` and selection documents in the IPC schema, the save service and the read path.
- Runner: one-element prompt delivery, closed `stdin`, cwd, timeout, overflow, cancellation, non-zero exit, missing executable, UTF-8 passthrough; Windows shim unwrapping and batch refusal; WSL argv shape and Linux-executable check; SSH reuse.
- Resolution order and the deletion and headless-removal refusals.
- Renderer: the three-mode form with reversible one-line editing, `Test headless`, the default and consumer selectors, the project `AI` section.
- IPC: preload pass-through, field validation, foreign sender refusal, refusal of a consumer without an effective profile and of a renderer-supplied definition.
- Plugin host: the `aiProfile` field in API 5 only, `ai/run` resolution, the method-not-found error (-32601), busy, cancellation and exit.

Expected-result sources: this contract, the one-line grammar and launch rules of [global agent profiles](../global-agent-profiles/spec.md), and the transport rules of the [plugin system](../plugin-system/spec.md). Real CLI template compatibility needs a separate smoke per CLI; a missing CLI is reported as unverified. New ADR: none; the maintainer decisions of 2026-12-19 are recorded in this contract and the NEKODE-241 task record.
