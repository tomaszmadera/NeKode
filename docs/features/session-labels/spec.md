# Session labels and app names

Status: Delivered (Kanban and session-name labels, agent badges and WSL project badges in left navigation; approved by the user on 2026-10-18). Amended by [project environment clarity](../project-environment-clarity/spec.md) on 2026-11-08: an SSH project shows an environment badge next to the WSL one. Amended by [session titles](../session-titles/spec.md) (NEKODE-215): a manual session name outranks the Kanban ref, a cleaned terminal title outranks the session-name rule of Behaviour 2, and chat renaming is no longer a non-goal. Amended by [SSH session tile format](../ssh-session-tile-format/spec.md) (NEKODE-221): the second line of an SSH tile in the flat session view comes from a configurable template, and the `SSH` badge appears where the template places `{badge}`. Amended on 2026-12-26 by the [left panel](../left-panel/spec.md#session-tile-and-groups) session tile: the agent badge left the first line, and the second line names the app.
Path: `docs/features/session-labels/spec.md`.

## Goal

Make left-navigation sessions identifiable by their Kanban task or session name, with the launched agent named on the second line. Identify WSL and SSH projects beside their names.

## Related requirements

- User request of 2026-10-18: replace shell prefixes in left-navigation session labels with agent badges, use the Kanban slug when available, and mark WSL projects.
- User decision of 2026-10-18: sessions outside Kanban retain their session name and receive an agent badge.
- User decision of 2026-12-26: the app name on the second line replaces the agent badge.
- [Chat creation](../../UX-UI.md#46-chat-creation), [New chat agent profile menu](../new-chat-agent-menu/spec.md), and [Project shell selection](../project-shell-selection/spec.md) own the existing stored naming and launch behavior. This feature changes navigation presentation and adds launch metadata; it does not rename existing stored chats.
- [Kanban task launch](../kanban-adapter-interface/spec.md) owns Start and Resume.
- [Project environment clarity](../project-environment-clarity/spec.md) owns the SSH badge and the shared environment resolver both badges read.

## Scope

Left-navigation labels, app names, WSL project badges, persisted launch identity, and existing launch/list/get responses needed to render them.

## Non-goals

Detecting agents manually started inside a shell, new agent profile settings, terminal lifecycle changes, new Kanban requests for rendering, and changes to bottom-terminal labels.

## Behaviour

1. A session launched through Kanban Start or Resume displays the work item's full `ref`, such as `NEKODE-42`, as its main label. Use the launch-time work-item ref, not its UUID, URL, title, or progress counter.
2. A session without a Kanban ref displays its session name without the generated leading `[shell]` prefix. A generated shell-only name displays `Terminal`. Preserve the remainder of the name verbatim apart from surrounding whitespace.
3. A session launched with an agent names it on the second line of its tile, as specified by the [left-panel contract](../left-panel/spec.md#session-tile-and-groups) rules 5 and 8. Identify the launched CLI, independently of the profile display name. Persist the conventional identity, such as `Codex`, `Claude`, `Grok`, `Gemini`, `Hermes`, or `AntiGravity`; the tile shows it as stored, except the short forms `Claude` for Claude Code and `AGY` for AntiGravity. For other executables use the executable's basename without a launcher suffix. Recognize script-backed Node launches from their explicit script argument rather than calling the agent `Node`. Do not run commands or inspect terminal output to derive the name.
4. A plain shell session shows `Terminal` as its app. The app name does not claim that an agent is currently running; it records the agent chosen at launch.
5. A project with a WSL or SSH project location displays a compact `WSL` or `SSH` badge immediately beside its name in the project list; a tile in the Sessions view shows the same badge at the start of its second line. The `WSL` tooltip identifies the distribution; the `SSH` tooltip is `SSH: [user@]host[:port]`, with the port shown only when it is not 22 and IPv6 brackets restored. Determine both from the stored project path through the shared environment resolver, not from a saved chat prefix or `runtimeLabel` ([project environment clarity](../project-environment-clarity/spec.md) Behaviour 7). Local projects receive no environment badge.
6. Preserve project expansion, close controls, attention/activity/status indicators, and existing task-progress display. A tile is active only while its session's terminal tab is visible. The context count comes from the session's own agent transcript as the [left-panel contract](../left-panel/spec.md) specifies; hide activity time until real session telemetry exists, because status-change time is not activity time. Long labels truncate; badges remain readable within the navigation width. Accessible session labels include the visible identity and app name. Hover exposes the full label and existing status information.
7. Save the task ref and agent identity with the chat at launch so listing sessions after restart produces the same labels. A profile rename, edit, deletion, or project deselection does not rewrite an existing session's identity.

## Business rules

- Main owns launch identity and derives it from the revalidated work item and selected profile.
- Display labels are not chat ids; duplicates remain valid.
- Task ref and agent identity are independent of optional task progress.
- Failed task launches that retain a chat for retry retain that chat's identity. Existing rollback and retry behavior stays unchanged.

## Authorization

None beyond existing trusted IPC and project/profile validation. No new privilege or process execution.

## Data / API

Add optional launch identity fields to `ChatInfo` and persist their nullable equivalents with the chat using a forward migration. Include them in create, list, and get results. Existing IPC operations remain the transport; no new channel is required. Store only the task ref and display identity of the agent, not prompts or full command arguments.

## Edge cases

- Existing chats have no recoverable launch identity. Keep their saved name, hide the generated shell prefix in navigation, and show `Terminal` as the app rather than guessing from a profile name. A shell-only legacy chat displays `Terminal`.
- A Kanban session without an available ref uses the same session-name rule.
- Multiple sessions for the same task may share a label and app name; existing ids and selection remain authoritative.
- Custom executable paths may use Windows or POSIX separators and launcher suffixes.

## Errors

Use the existing typed persistence and launch error paths. A failed identity write must not silently create an unlabelled substitute session. Navigation performs no asynchronous identity lookup or new network requests.

## Acceptance criteria

- AC1: Start and Resume render the full Kanban ref with the launched CLI on the second line.
- AC2: Non-Kanban agent sessions render their name without a shell prefix, plus the CLI name on the second line even when the profile has a different name.
- AC3: Plain shell sessions render `Terminal` as their app.
- AC4: WSL projects display `WSL` and SSH projects display `SSH`; Local projects display no environment badge. The tooltip names the distribution or the SSH destination.
- AC5: Identity survives database reopen and profile edits/deletion. Existing rows migrate without being renamed or assigned guessed metadata.
- AC6: Navigation actions and existing session indicators retain their behavior, including truncation and accessible labels.

## Required tests

- Persistence: forward migration of existing rows and create/list/get round-trip of optional launch identity.
- Launch services: agent identity differs from profile name; Kanban Start/Resume carry the ref; retries and spawn failures preserve existing behavior.
- Identity derivation: known CLIs, custom executable paths, Windows launcher suffixes, and explicit Node script entry points.
- Renderer: Kanban and non-Kanban labels, plain and legacy sessions, long names, accessible names, WSL/local projects, and navigation action regressions.
- Run existing affected tests before product edits, affected tests after edits, independent stage review, then recorded changed verification (lint and typecheck).

## Relevant SDD / ADR

[SDD](../../architecture/sdd.md): established main/preload/renderer boundaries and typed IPC. No new ADR.
