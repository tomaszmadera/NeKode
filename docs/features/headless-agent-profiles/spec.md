# Headless agent profiles

Status: Not delivered (contract updated after maintainer review on 2026-12-13 under NEKODE-241).
Path: `docs/features/headless-agent-profiles/spec.md`.

This document is the behavioral contract of the feature. It does not describe implementation progress.

## Goal

NeKode can run a configured agent CLI once, without a terminal, and read its response as text. An app feature (starting with AI Dictation in the Kanban new-task form, NEKODE-226 variant B) sends one prompt to a chosen agent profile and receives the response, without opening a chat and without storing a separate model provider API key in NeKode.

## Related requirements

- NEKODE-241: analysis and behavioral contract for headless mode on agent profiles and integration with global and project Agents settings.
- NEKODE-226: AI dictation in Kanban. Its variant B consumes this feature; its decisions on the UI, failure handling (show an error, keep both fields unchanged, offer `Insert transcript`, no silent fallback), and whether to also support a separate direct API source stay owned by NEKODE-226.
- [Global agent profiles](../global-agent-profiles/spec.md): the profile library, templates, project opt-in and the interactive-argument override this feature extends.
- [Product requirements](../../product/requirements.md): agents are CLI processes, the interface is English, and the app does not call model APIs directly. This feature keeps that rule: the CLI owns the model call, its login and its key.
- [Kanban adapter interface](../kanban-adapter-interface/spec.md#agent-profiles) and the [New Chat menu](../new-chat-agent-menu/spec.md): the interactive launch contracts that stay unchanged.

## Scope

- An optional headless definition on an existing agent profile: a complete non-interactive argv (`headlessArgs`) with exactly one `{prompt}`.
- One headless runner in main that starts the profile executable directly (no PTY, no shell), in the project working directory, with a 60 s timeout, cancellation and bounded output, and returns stdout as text.
- The same runner inside WSL and over SSH projects, reusing the existing environment boundaries.
- Template proposals for the known agents, each with a verified non-interactive argv before it ships, preferring read-only or no-tools flags when the CLI supports them.
- A default AI profile resolution for app features (project default with headless mode, else an explicit global AI profile in App Settings), and typed errors that callers surface to the user.

## Out of scope

- Replacing the interactive profiles, New Chat, Kanban Start/Resume or any terminal session.
- Direct LLM API calls (such as OpenRouter) or API key management inside `Agents` profiles. Direct API sources, if any consumer feature offers them, stay separate from agent profiles.
- Structured CLI JSON output parsing (`headlessOutput: "json"`): agent CLI JSON flags return CLI-specific envelopes rather than caller payloads, and streaming JSONL is not one JSON value. In v1 the runner returns raw stdout text and callers validate the text they expect.
- Passing the prompt over `stdin` (v1 delivers `{prompt}` as one argv element with `stdin` closed; `stdin` delivery can be added later if long-prompt consumers exceed Windows command-line limits).
- Streaming output to the UI, progress events, or attaching a headless run to a chat.
- Installing CLIs, logging in, or storing provider API keys in NeKode.
- Choosing or forcing a model inside a CLI. Templates use the CLI's own configuration and default model, as in the global profiles contract.
- Guessing headless flags from the agent name. A profile without `headlessArgs` simply has no headless mode.

## Behavior

### Profile data

1. A profile gains an optional `headlessArgs` field (`string[]`): the complete argv for a non-interactive run. It must contain exactly one whole `{prompt}` argument, following the same rules as `args` in the global profiles contract. The executable stays the profile `executable`; `headlessArgs` holds only arguments.
2. Absence of `headlessArgs` is valid and means the profile has no headless mode. Existing saved profiles stay valid without a migration of their definitions; the field is an optional addition to the same library document, like `interactiveArgs`.
3. Validation is identical in the IPC schema, the save service and the read path: `null`, a non-array value, a non-string element, NUL, zero or multiple `{prompt}` markers, and `{prompt}` as a substring of an argument are rejected before saving. A failed read of saved data is an explicit error, never an empty library.
4. The profile form in App Settings edits `headlessArgs` next to the interactive-argument override, with the same one-line argv grammar: quoting, literal backslashes, empty quoted arguments and the CR/LF encoding stay reversible, and unquoted shell operators are errors. Turning the headless option off and saving removes `headlessArgs`.
5. Editing a profile changes only future headless runs. Running processes and chats keep the parameters they started with.

### Templates

1. A template may propose `headlessArgs` next to its interactive command, for the agents the global profiles contract already covers: Codex CLI, Claude Code, OpenCode and Gemini CLI.
2. No template ships with `headlessArgs` until its argv and plain-text stdout output are verified against the installed CLI (a fixture smoke proves the argv NeKode sends; the specific CLI proves the output behavior). An unverified agent keeps no template `headlessArgs`, and the form explains that the headless fields are manual for it.
3. Candidate shapes to verify during implementation, not contract: Claude Code print mode, Codex `exec` subcommand, Gemini non-interactive prompt flag, OpenCode `run` subcommand.
4. Templates must prefer read-only or no-tools flags when the CLI supports them so text-only headless runs do not scan or modify project files or exhaust the timeout. Flags that widen permissions, approvals or sandbox defaults must not be added silently; a template that needs them stays manual so the user sees and chooses them.

### Execution

1. The runner starts the profile executable through argv (`execFile` family, `shell: false`), never through a shell, `cmd /c` or PowerShell text. The prompt replaces the one `{prompt}` argument as a whole; it is never concatenated into another argument.
2. On Windows, Node.js `execFile` with `shell: false` rejects `.cmd` and `.bat` files with `EINVAL`. For extensionless names resolved along `PATH` (native `.exe`/`.com` before `.cmd`/`.bat`, as in interactive launches) or explicit `.cmd` targets, if the resolved file is an npm-generated `.cmd` shim, the runner parses the shim to locate its target `.js` entrypoint and executes `node.exe` with that script and the profile argv directly without a shell. Any other `.cmd` or `.bat` file is rejected with a typed error; NeKode never falls back to `cmd /c`.
3. The working directory is the project directory, as for interactive launches. For a WSL project the executable runs inside the distribution through the existing `wsl.exe --exec` boundary and must resolve as a Linux executable inside the distribution, exactly as in `validateWslExecutable`. For an SSH project the runner reuses the SSH command path with its typed timeout and connection errors.
4. The run is bounded: a 60 s timeout owned by main (a named constant `60_000` ms next to the runner, revisited after the first real consumers), a maximum captured output size in the same spirit as the git runner's buffer limit, and cancellation when the caller aborts. Exceeding a bound kills the process and reports a typed timeout or overflow error; partial output is not returned as a result.
5. Tool and permission limits of the agent are expressed by the profile argv itself (each CLI's own read-only, no-tools or approval flags). NeKode does not add flags, does not strip flags from a saved profile, and does not promise confinement the CLI does not provide. The saved profile is the user's explicit configuration.
6. NeKode resolves the executable name at run time; a missing CLI is a typed `not_found`-style error, never a fallback to another profile or to a shell.
7. `stdin` is closed. The runner collects stdout as UTF-8 text, discards stderr beyond a bounded diagnostic tail, and logs neither the prompt nor the whole arguments. On Windows, prompt length is bounded by `CreateProcess` command-line limits (~32 KB); oversized prompts fail explicitly rather than truncating.

### Output and errors

1. The whole stdout is returned as a UTF-8 string. The caller owns parsing and validation of the text (for NEKODE-226: extracting and schema-validating `{title, description}`, not performed by NeKode).
2. A non-zero exit code is a typed error with the exit information and the bounded stderr tail. A spawn failure (missing executable, permission, unsupported `.cmd`/`.bat` shim) is a typed error. A timeout, output overflow or cancellation is a typed error. None of these silently fall back to raw input, to another profile, or to a direct LLM API path.
3. The renderer receives only the text result or the typed error through the typed bridge. Main validates the project, the profile id, the current definition and eligibility at run time; a definition supplied by the renderer instead of an id is rejected, as for launches today.

### Default AI profile

1. App Settings stores an optional global AI profile id (`globalAiProfileId: string | null`, default `null`). Only a profile that defines `headlessArgs` can be selected as the global AI profile. Clearing `headlessArgs` on that profile or deleting that profile clears or rejects the reference consistently (deleting a profile referenced as the global AI profile is rejected with an explanation, matching project-assignment deletion rules).
2. An app feature that uses headless mode resolves its profile in this order:
   1. The project's default profile, when it defines `headlessArgs`.
   2. Otherwise, the explicit global AI profile chosen in App Settings, when set and still defining `headlessArgs`.
   3. Otherwise, no headless mode (the feature disables itself with an explanation).
3. The explicit global AI profile applies across projects even when a project has not opted into that profile in its interactive `Agents` list.
4. A profile without `headlessArgs` is never chosen automatically, and an arbitrary selected profile is never substituted.

## Business rules

- The headless definition lives on the global profile. A headless run in a project is permitted only for a profile that defines `headlessArgs` and is either selected in that project's opt-in list or configured as the explicit global AI profile in App Settings.
- No headless definition is a valid state. Another profile must not be chosen automatically.
- One `{prompt}` rule applies to `args` and to `headlessArgs` independently.
- Killing by timeout, overflow or cancellation discards partial output.
- A headless run creates no chat, no terminal session and no project-file writes by NeKode itself. What the agent CLI does inside the project directory is governed by the profile argv the user saved.

## Authorization

A local single-user app, with no new roles. The renderer uses only the typed `window.app`; main validates the request, the project, the profile definition and whether the profile is either opted into the project or set as the global AI profile. Relying only on UI state is not allowed.

## Data and API

- The library document in `app_state` gains the optional `headlessArgs` field on profiles and the optional `globalAiProfileId` field inside the existing format version, alongside `interactiveArgs`. No new table, no SQLite schema migration, no per-project copies.
- The implementation adds a typed IPC operation for a headless run (project id, optional or resolved profile id, prompt, abort signal) and keeps `src/shared/ipc-contract.ts` as the only contract source, through preload, validators, registration and services. Exact channel names are set by the implementation.
- Profiles and `globalAiProfileId` survive a restart exactly as today. Deleting a profile that a project uses or that is set as `globalAiProfileId` is rejected with an explanation.
- Whole prompts, arguments and outputs are not logged.

### Migration

None for stored data: `headlessArgs` and `globalAiProfileId` are optional, and absence means no headless mode / no global AI profile. A saved document with invalid headless fields or a dangling `globalAiProfileId` fails validation at read with an explicit error and is not silently emptied.

## Edge cases

- The profile is edited, deselected, or unset as global AI profile while a feature prepares a run: main re-reads the definition and eligibility at run time and refuses if the profile no longer qualifies.
- The prompt contains quotes, new lines or shell characters: it travels as one argv element; nothing parses it again.
- The prompt exceeds OS argv length limits on Windows: spawn fails with a typed error; the prompt is not silently truncated.
- The profile executable on Windows is an npm-generated `.cmd` shim (for example `opencode.cmd`, `codex.cmd`, `gemini.cmd`): the runner resolves it to `node.exe` and the target `.js` script and runs without a shell.
- The profile executable on Windows is a custom or non-npm `.cmd`/`.bat` batch file: the runner rejects it with a typed error explaining that batch scripts are not executed through a shell in headless mode.
- The CLI writes progress lines or extra formatting on stdout: NeKode returns stdout unchanged; the caller owns interpretation.
- Empty stdout with exit code 0: the runner returns an empty string to the caller (the caller validates).
- The run is cancelled by the caller: the process is killed and the caller receives the cancellation error, not a partial result.
- A WSL project whose profile executable resolves to a Windows binary on a drive mount: the existing WSL boundary rejects it before the run.
- An SSH project disconnects mid-run: the existing typed SSH errors apply; no partial result.

## Errors

Typed `AppError` values for validation, missing project or profile, a profile without headless mode or not eligible for the project, unsupported `.cmd`/`.bat` shim on Windows, spawn failure, non-zero exit, timeout, output overflow and cancellation. The UI shows the message in the existing error surface. A failed headless run never modifies caller state by itself; NEKODE-226 owns the form behavior on failure.

## Acceptance criteria

1. A profile can save `headlessArgs` (argv with one `{prompt}`) in App Settings and edit or remove it; the interactive launch paths behave exactly as before.
2. A headless run for an eligible profile returns stdout as UTF-8 text, with the prompt delivered as one argv element and no shell involved.
3. On Windows, npm-generated `.cmd` shims run directly via `node.exe` + target `.js` without a shell, while non-npm `.cmd`/`.bat` files are rejected with a typed error.
4. Local, WSL and SSH projects each run through their existing environment boundary; a Windows binary in a WSL project is rejected before the run.
5. Missing CLI, unsupported shim, non-zero exit, timeout (60 s), output overflow and cancellation each produce a distinct typed error and no partial result; cancellation kills the process.
6. A profile without `headlessArgs`, or neither opted into the project nor set as the global AI profile, is refused in main even on a direct IPC request; no other profile is substituted.
7. A template ships `headlessArgs` only after its argv and plain-text output are verified against the real CLI, preferring read-only/no-tools flags when supported; unverified agents stay manual.
8. The default AI profile resolves in the documented order (project default with `headlessArgs`, else `globalAiProfileId` regardless of project opt-in, else disabled with an explanation).
9. Saved profiles without the new fields keep working after the change; reading, editing and copying preserve the exact `headlessArgs`.
10. The required tests, lint and typecheck pass, and an isolated-userData Windows smoke runs one headless fixture CLI end to end.

## Required tests

- Contract and validation: the `{prompt}` count rules for `headlessArgs`, NUL and type rejection, `globalAiProfileId` validation (must reference an existing profile with `headlessArgs`), in the IPC schema, the save service and the read path.
- Runner: argv delivery (prompt with spaces, new lines and shell characters as one element), cwd, closed `stdin`, 60 s timeout constant and timeout kill, output overflow, cancellation, non-zero exit, missing executable and UTF-8 stdout passthrough.
- Windows shim resolution: npm-generated `.cmd` shim unwrapped to `node.exe` + target `.js` with `shell: false`; non-npm `.cmd`/`.bat` rejected with a typed error; `.exe`/`.com` preferred over `.cmd` in the same PATH directory.
- Environments: WSL `--exec` argv shape and the Linux-executable rejection; SSH runner reuse with typed timeout and connection errors.
- Profiles service: optional-field round trip through save, restart, edit and copy; absent fields stay absent; deleting a profile referenced by a project or by `globalAiProfileId` stays refused; default AI profile resolution order including global AI profile working without project opt-in.
- Renderer: the headless field in the profile form (on/off semantics, reversible one-line editing, error states) and the global AI profile selector in App Settings, with no change to the interactive sections.
- IPC: pass-through by preload, validation of every new field, refusal of a foreign sender, refusal of an ineligible profile and refusal of a renderer-supplied definition.
- The real Windows app in an isolated userData: save a fixture profile with `headlessArgs`, run it from a feature surface or a test-only harness entry the implementation provides, and confirm the result and each typed error. Per-agent template compatibility needs a separate smoke of each specific CLI.

## Recorded decisions (2026-12-13)

Accepted by the maintainer on 2026-12-13 during NEKODE-241 review:

1. **Role of headless mode**: this contract covers headless mode on CLI agent profiles only, keeping `docs/product/requirements.md` intact (no direct LLM API calls in `Agents`). Direct LLM API sources, if offered by a consumer feature such as NEKODE-226, stay separate from agent profiles behind a consumer-level source choice.
2. **Data model**: `headlessArgs` lives on the existing global profile rather than a separate profile kind.
3. **Output format**: v1 is text-only (`stdout` UTF-8 string validated by the caller); `headlessOutput: "json"` is omitted to avoid leaking CLI-specific JSON envelopes into callers.
4. **Default AI profile and opt-in**: resolve project default profile (when it has `headlessArgs`), else explicit `globalAiProfileId` in App Settings (which works regardless of project opt-in), else disabled with an explanation.
5. **Windows `.cmd`/`.bat` handling**: unwrap npm-generated `.cmd` shims to `node.exe` + target `.js` without a shell; reject other `.cmd`/`.bat` files with a typed error.
6. **Prompt delivery, timeout and templates**: `{prompt}` in argv with closed `stdin` in v1 (acknowledging Windows ~32 KB argv limits for future `stdin` consideration), 60 s default timeout constant, and template preference for read-only/no-tools flags when supported by the CLI.

## Related SDD and ADR

[SDD: IPC boundary, Persistence, Terminal lifecycle](../../architecture/sdd.md#current-implementation-obligations). New ADR: none; the maintainer decisions above are recorded in this contract.
