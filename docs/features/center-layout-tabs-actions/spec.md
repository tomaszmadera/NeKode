# Center Layout: Tab Strip, Action Row, and Status Bar

Status: Delivered (tab strip, action row, modal action terminal, and status bar).
Path: `docs/features/center-layout-tabs-actions/spec.md`.

This file is the behavioral contract for a feature. Agents implement from it. Do not put execution progress, file checklists, or architecture history here.

## Goal

Restructure the center column and the window bottom of NeKode per the user's layout decision (2026-09-26): a tab strip at the top of the center column (terminal-chat tab, open-file tabs, `+ New chat`), an action row below the tabs (fixed agent-communication groups plus configurable project actions), and a status bar at the very bottom of the window carrying the project context. The user is a developer on Windows 11 working with CLI agents who wants chat, files, and one-click commands in one workspace column.

## Related requirements

- `docs/product/requirements.md` §2 item 5 (project action bar; placement revised by user decision 2026-09-26 — not window-top, but under the tab strip in the center column), item 6 (persistence: action configuration), item 7 (UI).
- `docs/architecture/sdd.md` §7 (layout — to be revised), §9 (context content — moves to the status bar), §21–§25 (action bar, action definition, execution modes, action status, configuration UI), §34–§35 (persistence: `actions` table), §44 (IPC `actions:*`), §52 (security).
- `docs/UX-UI.md` §5 (global layout — to be revised), §7–§8 (action bar and interaction — placement revised), §14–§16 (context header content and presentation — moves to the status bar), §49 (action configuration), §50 (project file navigation), §65 (responsive context display), §68–§69 (layout examples — to be revised).
- Navigation and file-preview behavior inherited from `docs/features/project-files-view/spec.md` (where not superseded by the tab model here).
- Action grouping in the action row: `docs/features/action-groups/spec.md` extends Behaviour 9, 13, and 17 below.
- Configurable action row layout: `docs/features/action-bar-layout/spec.md` makes the Behaviour 9 order the default of an app-global layout template.
- Project actions stored in the repository file `.nekode/actions.json` (second storage, trust gate, live reload): `docs/features/project-actions-file/spec.md` extends the action model, persistence and execution rules below.

## Scope

- Tab strip at the top of the center column: one fixed terminal-chat tab, one tab per open file, and a `+ New chat` control at the right end of the strip.
- Read-only file preview surfaces become tabs (adaptation of the existing Project Files preview: Monaco, line numbers, syntax highlighting, large/binary fallbacks with `Open externally`).
- Action row below the tab strip: fixed groups `Handoff | Resume` and `Stop | Continue`, then configurable actions.
- Configurable actions include a definition model, SQLite persistence, configuration in a list and add/edit form, and execution in `background`, `new-terminal`, `current-terminal`, or `modal` mode with visible execution state. `docs/features/bottom-auxiliary-terminal/spec.md` owns `bottom-terminal`.
- Status bar at the very bottom of the window, full width: active project name, path, detected runtimes, Git branch and worktree status (the current context-header content, relocated).
- Removal of the center context header and of any window-top action band.
- Documentation revision (deliverable of this feature): `docs/architecture/sdd.md` §7/§9/§21, `docs/UX-UI.md` §5/§7/§8/§14/§49/§50/§65/§68/§69, `docs/product/requirements.md` §2.5/§2.7 wording, and `docs/features/project-files-view/spec.md` sections superseded by the tab model.

## Non-goals

- Bottom auxiliary terminal and the `bottom-terminal` run mode are owned by `docs/features/bottom-auxiliary-terminal/spec.md` (separate task, requirement 3); this contract only integrates the mode into the shared action form. The `current-terminal` run mode is part of this contract (Behaviour 22).
- The rich Handoff feature from `docs/UX-UI.md` §33-§41 (handoff form, structured handoff records, automatic resume flow, agent resolution). The `Handoff` / `Resume` buttons here are the action-row shortcuts. Their command text and paste-or-send delivery are owned by `docs/features/handoff-resume-flow/spec.md`.
- Repository-based action configuration (`.agentcode/actions.yaml`, SDD §26) — post-MVP.
- File editing, dirty state, or tab drag-and-drop reordering.
- Persisting open tabs or action execution logs across application restarts (tabs are per-session UI state).
- Multiple terminal tabs, terminal split views, command palette, new keyboard shortcuts.
- Output capture and log viewing for background actions (the error state reports the exit code only).
- Kanban, right-panel tools, icon themes.

## Behaviour

1. The center column is laid out top-down as: tab strip, action row, main surface. There is no window-top action band and no context header above the main surface.
2. The terminal-chat tab has no close control. It displays the selected chat's custom name when set and otherwise its saved automatic name. Selecting it shows the terminal surface of the active chat. With no chat in the project it shows the empty state with `Start new chat`. Midnight hides the tab strip and project actions when no project is selected. Global background actions with a configured working directory remain available through the configured action bar.
3. After the terminal-chat tab follow one tab per open file of the active project, in open order. A file tab's label is the file name; its tooltip is the path relative to the project root. Clicking a file in the project file tree opens its tab, or focuses it when already open; opening order is preserved and a file never has two tabs.
4. Each file tab has a close control. Closing the active tab selects the previously active tab; with no other file tab open it selects the terminal-chat tab. No confirmation is required (preview is read-only).
5. Within one app session, each project retains its open file tabs, their order, and the active tab: switching projects shows that project's own tab set. Tabs are not persisted across application restarts.
6. The active tab selects the main surface: the terminal surface (chat sessions stay alive in hidden views across tab switches and mode round-trips) or the file preview. The file preview is read-only Monaco with line numbers and syntax highlighting by extension; a markdown file adds `Code` and `Preview` per `docs/features/project-files-view/spec.md` Behaviour 7. The large-file (`> 2 MB`) and binary fallbacks with `Open externally` from that spec apply per tab. The breadcrumb and the `Files` view label are superseded by the tab model and are not rendered.
7. A file deleted or renamed while its tab is open shows an error state inside that tab; other tabs and the terminal are unaffected.
8. The `+ New chat` control sits at the right end of the tab strip and is always present. It runs the existing new-chat flow unchanged (immediate creation in the active project, compact shell code in the chat name, chat selected and its terminal shown).
9. The action row sits directly below the tab strip, full width of the center column. Order: the group `Handoff | Resume`, the group `Stop | Continue`, the group `Copy | Paste` (`docs/features/window-screenshot-terminal-clipboard/spec.md`), then configurable actions. When a file tab is active in Midnight, the file bar occupies this slot. It shows the path relative to the project root and the applicable `Wrap`, `Code`, `Preview` and `Changes` controls (`docs/features/project-files-view/spec.md` Behaviours 7, 26 and 30). Selecting the terminal tab restores the session and project actions. Running actions and pending terminal submissions continue across the switch. In other themes the file controls sit at the right of the action row. Buttons are compact per `docs/UX-UI.md` §8.
10. `Handoff` and `Resume` follow `docs/features/handoff-resume-flow/spec.md`. The command strings are English literals and are never localized: Handoff uses `Write a handoff`; Resume uses `Resume from handoff`, or `Resume from handoff <path>` when a file is selected. Auto-send off (the default) pastes that text into the active chat prompt and sends nothing. Auto-send on writes that text plus one CR (0x0D) to the active chat PTY. Resume opens the handoff picker instead of sending a fixed line on click. `Continue` writes `Continue` followed by one CR (0x0D).
11. `Stop` writes one interrupt key to the active chat's terminal: Escape (0x1B) when the active chat's launch identity names OpenCode, otherwise Ctrl+C (0x03). A plain shell chat has no agent name and gets Ctrl+C. It never sends 0x04 (Ctrl+D closes chats under the existing terminal contract).
12. The fixed buttons (`Handoff`, `Resume`, `Stop`, `Continue`, and `Copy` and `Paste` per `docs/features/window-screenshot-terminal-clipboard/spec.md` Behaviour 5) are enabled only when the active chat has a live (running) terminal session; otherwise they are disabled.
13. Configurable actions come from the action store: global actions plus the active project's actions, ordered by sort order. The set changes when the active project changes. Clicking an action executes it; an action with the confirmation flag shows a confirmation dialog first. Actions that share a group name render as one dropdown control per group, as owned by `docs/features/action-groups/spec.md`; everything else here is unchanged.
14. Execution in `background` mode runs the command in the main process with no visible terminal. The button shows state: idle, running, success, failed; hover details show the command, exit code, and completion time. When the command ends, a notification titled with the action's title gives the result: `success` with `Finished, exit code 0.` or `error` with `Failed, exit code <n>.` or the start error (`project-actions-bar.background`). Main sends it, so it also comes when the row is not shown. A run that was replaced, or stopped because its action or project was changed or removed, sends none. In a WSL project the action does not start and an `error` notification says `Background actions are unavailable for WSL projects. Use a terminal action.`; it replaces the notice banner. The command text never goes into a notification. An action that runs outside the bottom terminal is disabled, has the running glyph and gives the reason `<action> is running.` (`project-actions-bar.running`). Rules named `project-actions-bar` come from the designs prototype `nekode`, section `project-actions-bar` (NEKODE-273). Actions whose command starts with `/` stay visible in a session without an agent (`project-actions-bar.current-terminal`, user decision 2026-12-26), because NeKode does not know an agent the user started by hand.
15. Execution in `new-terminal` mode creates a new chat in the active project (existing new-chat flow), selects it, and writes the configured command + CR into its terminal once its shell is ready to take input (the same readiness as Behaviour 23, NEKODE-220); the configured working directory is the terminal's start directory (project root by default).
16. Nothing executes without a user click. Actions are never run at application or project open.
17. Project Settings → Actions (`docs/UX-UI.md` §49) shows a list with `Add Action` and an add/edit form with Title, Icon (optional), Group (optional, action-groups spec), Command, Working Directory (project root default), Run In (`Background` | `New terminal` | `Bottom terminal` | `Current terminal` | `Modal`), and an `Ask for confirmation` checkbox. Changes take effect in the action row immediately and survive application restarts.
    The page follows section `project-actions` of the designs prototype `nekode` at `53fb4f4f062cf0da2a861871393a6a5e09901250` (NEKODE-274). Rules of that section that are not listed here already hold; storage and trust stay in `docs/features/project-actions-file/spec.md`.
    - `project-actions.save`: a successful save closes the form, shows `Action saved: <title>` at that action and moves focus to its Edit. The message stays until the next action on the page.
    - `project-actions.ssh-mode`: in an SSH project a new action starts with Run in set to `Current terminal`. The user can still choose another mode, for example for a global action.
    - `project-actions.required`: Title and Command always carry `(required)`. Saving with either blank shows a message under each blank field, marks it invalid, moves focus to the first one and sends nothing. Editing a field clears its message.
    - `project-actions.icon`: a preview beside the icon list shows the chosen glyph or emoji and changes at once. None, and an empty emoji, show the Play glyph, as in the list.
    - `project-actions.folder`: a wrong Working directory shows its message under the field and moves focus there when no earlier field is wrong. The form and main apply the same rule for the target storage (file or database); main stays the authority. An empty field means the project root.
    - `project-actions.clone`: the copy goes to the end of the list, `Action cloned: <title>` stands at it and focus moves to its Edit.
    - `project-actions.clone-locked`: an untrusted file action shows the reason for the disabled Clone as text in its row, not only as a tooltip.
    - `project-actions.delete`: the question names the action, and for a global action also says that it disappears from all projects. After the deletion focus moves to Edit of the next action, else of the last one, else to Add action.
    - `project-actions.move`: after the move the page says how many actions went to `.nekode/actions.json`.
    - `project-actions.draft`: a changed form survives a change of settings section, closing Project Settings and a project switch, separately for each project, until the application closes. Opening the Actions page of that project shows it again. `Back to actions` asks `Discard changes?` when the form differs from its opening state; Cancel in that question keeps the form. The form's own Cancel button discards at once. A failed save keeps the form.
18. The status bar spans the full window width at the very bottom, below all other regions. When a project is active it shows: project name, path (truncated visually, full on hover; a path under the user's home directory, `USERPROFILE` on Windows and `HOME` elsewhere, shows that prefix as `~`, display only, and the Project Files subheader path uses the same form), runtime badges (`docs/UX-UI.md` §15, `+N` collapse), Git branch and worktree status (`docs/UX-UI.md` §16 forms, hover details). With no active project the project section is empty; the bar itself stays. The status bar's panel icons are `docs/features/workspace-layout/spec.md`. The project-context contents stay in this contract.

    In every theme, the Git status and its accessible name use `1 change` and `1 conflict` for single items. Conflicts take precedence over changes.
    In Midnight, the Git status shows a 12 px Lucide Check beside `clean`, the change count or the conflict count at rest. The refresh icon appears on hover, keyboard focus or during a manual refresh. Its space stays reserved. The `no git` state keeps its refresh icon visible. All states support manual refresh.
    The clean indicator, Project Settings on the tab strip and Wrap in the file header use Lucide Check, Settings and TextWrap respectively, as in Designs `4273912`.
    Designs `cf8faf8` also uses Lucide icons for terminal and file tabs, file tab close, Code, Preview, Git branch, screenshot, bottom terminal, left and right panels, and notifications.
    In Designs `937b3e9`, New session on the action bar uses Lucide MessageSquarePlus. The file tree uses Lucide File and FolderOpen for files and expanded folders.
19. The project file tree behavior (Files action, the back affordance, default exclusions, lazy loading, expansion retention, Remove Project context menu) is unchanged from `docs/features/project-files-view/spec.md`.
20. A file tab opens a context menu on right click, the ContextMenu key, or Shift+F10 (user decision 2026-10-01). Items: `Copy Relative Path` (the '/'-separated path relative to the project root, as in the tooltip), `Copy Absolute Path` (project root + '/' + relative path, native OS form of the registered project path), and `Close Tab` (the Behaviour 4 close flow). `Copy Absolute Path` is disabled while no project root is active; the other items are always available. The menu dismisses on backdrop click, Escape, or a second right-click, the same pattern as the project context menu.
21. Middle click on a file tab closes it through the Behaviour 4 close flow (the editor convention). The middle click never selects the tab; the tab's close control stays left-click-only and does not close twice.
22. Execution in `current-terminal` mode writes the configured command followed by one CR (0x0D) into the active chat's live terminal, through the same split-write delivery as `Continue`. It creates no chat, bottom tab, or background process, opens no panel, and reports delivery success with a null exit code. The confirmation flag applies as for every action. The action is disabled while the active chat has no live terminal; the mode is independent of the working directory setting.
23. A `Modal` action opens a centered dialog with the action title, a close control, and one interactive terminal. The modal overlays the current workspace and preserves the current chat, file selection, and bottom panel. The fresh terminal uses the active project's shell and the action's configured working directory, with the project root as the default. The confirmation flag applies before session creation. The terminal receives the configured command once, followed by one CR through the split-write helper, after its view is subscribed, the session exists, and the shell is ready to take input: bracketed paste enabled, or visible output followed by a 250 ms settle window, or a 5 s fallback (NEKODE-220). Input written earlier is echoed by the TTY before the prompt and drawn again after it.
24. Only one action terminal modal can be open at a time. Focus moves into the terminal and returns to the invoker when the dialog closes. `Esc` goes to the terminal while it has focus, and clicking the backdrop keeps the dialog open. The close control is reachable by keyboard. Closing the dialog stops its session, including if startup is still pending. If the shell exits first, its output stays visible until dismissal. Each later invocation starts a fresh session.
25. The tabs scroll sideways when they do not fit, without a scrollbar, by touchpad, Shift+wheel or a plain mouse wheel; Project Settings stays in place at the right end. The strip's edge fades out over 24 px on each side that has more tabs behind it, and only there (designs `tab-strip.more`).
26. In a narrow strip, also between two open side panels, the project and session tabs keep a part of their names: the session tab shrinks to 5 rem at the least, the project tab keeps its shortened name, and file and plugin tabs do not shrink (designs `tab-strip.narrow`). The project tab keeps its name in a window up to 640 px wide too, where the prototype allows the icon alone.
27. When the selected tab is out of view, the strip scrolls until the tab stands clear of the faded edge: on selection, when tabs open or close, and when the strip's width changes. A tab wider than the free space shows its start (designs `tab-strip.current`).
28. The session tab has the terminal icon before its name (designs `tab-strip.session-icon`). A file tab has the file icon before its name, the same one as in the file tree (designs `tab-strip.file-icon`).

## Business rules

- Terminal bytes from these buttons go through the existing typed IPC (`terminals:write`). The renderer never touches the OS (SDD §6). Exact bytes: CR is 0x0D; `Stop` is 0x03, or 0x1B for an OpenCode chat. Handoff and Resume paste into the prompt when auto-send is off, so that click itself writes no PTY bytes.
- Action execution is explicit user-triggered trusted local automation (SDD §52): no auto-run on open, no scheduled runs. Repository-supplied project actions (`.nekode/actions.json`) are specified in `docs/features/project-actions-file/spec.md` and never run before the user confirms their command.
- Actions persist in the SQLite `actions` table (SDD §35 shape: id, project_id nullable for global scope, scope, title, icon, command, cwd, run_mode, confirm, sort_order) added via the existing migration mechanism.
- `run_mode` accepts `background`, `new-terminal`, `bottom-terminal`, `current-terminal`, and `modal`. A forward migration adds `modal` and preserves existing action rows. `docs/features/bottom-auxiliary-terminal/spec.md` owns execution in `bottom-terminal` mode.
- `current-terminal` delivery is renderer-side like `new-terminal` and `bottom-terminal`: the main process validates and reports success with the command, and the renderer writes the command plus one CR through `terminals:write` and the split-write submit helper. The working directory and project location checks do not apply to this mode: a global action needs no project, and a project-scoped action still requires its project to be active. The mode requires a live active chat terminal.
- The fixed command strings (`Write a handoff`, `Resume from handoff`, `Continue`) and `Stop` semantics (the active agent's interrupt key per Behaviour 11) are contractual literals, independent of UI language (UI stays English per requirements §2.7). Handoff and Resume delivery is owned by `docs/features/handoff-resume-flow/spec.md`.
- Action command output is never rendered as markup; background failures report actionable state (command + exit code) per SDD §50.

## Authorization

None (local single-user application). The project-root boundary for file access and explicit user-triggered action execution are the access boundaries.

## Data / API

Typed IPC channels follow the existing `IPC_CHANNEL` / `AppApi` pattern (`src/shared/ipc-contract.ts`):

- `actions:list() -> ActionControl[]` — global actions plus the active project's actions (or all with scope metadata; the renderer filters per active project).
- `actions:create(input) -> ActionControl`, `actions:update(id, input) -> ActionControl`, `actions:delete(id) -> void`.
- `actions:execute(id, projectId, confirmed) -> ActionExecution` (`src/shared/ipc-contract.ts:807`). The returned `ActionExecution` carries the execution state (running / success / failed / exitCode).
- Existing `terminals:write` carries `Stop` (the interrupt key per Behaviour 11), `Continue` (text + CR), and Handoff/Resume when auto-send is on. Paste delivery writes nothing until the user submits.

`ActionControl` follows SDD §22 with `{ id, scope: 'global' | 'project', projectId?, title, icon?, command, cwd?, runMode: 'background' | 'new-terminal' | 'bottom-terminal' | 'current-terminal' | 'modal', confirm?, sortOrder }`. The existing IPC validation pattern returns a typed `ipc-error` for invalid input. The mode uses the existing terminal channels.

`actions:execute` for `current-terminal` returns an `ActionExecution` with `status: 'success'`, `exitCode: null`, `terminalCommand` set to the configured command, and `activeTerminal: true`. It returns no `chat` and no `bottomTabId`. The renderer writes that command plus one CR into the chat that was active when the button was invoked, using the same split-write helper as `Continue`. A terminal write failure surfaces as the existing notice and changes no state in the main process.

`actions:execute` for `modal` validates the action, its project context, and its working directory using the rules for project terminals. It returns delivery data for a fresh terminal session scoped to that project. The renderer owns session creation and cleanup through the existing terminal bridge. A successful dispatch has a null action exit code. The terminal itself displays shell output and an ended state if the shell exits.

## Edge cases

- No project selected: the status bar's project section is empty; project-scoped actions are hidden (global actions still shown); the tab strip works normally for chats/files of whatever is active.
- No live chat session (no chat, or the session exited/failed): the fixed buttons and every `current-terminal` action button are disabled; `+ New chat` remains available.
- The active chat changes while a `current-terminal` execution call is in flight: delivery targets the chat that was active when the action was invoked, and a chat that is no longer live produces the existing terminal write notice instead of silently writing elsewhere.
- Two open files share a file name: tab labels show the file name; tooltips (relative paths) disambiguate.
- Closing the last file tab leaves only the terminal-chat tab; closing a non-active file tab does not change the selection.
- An action whose command is empty or title is empty cannot be saved (form validation error).
- Deleting the configured working directory does not break the app: the action run fails with a failed state and an actionable hover (command + exit code / spawn error).
- A `Modal` action requires an active project, including when its definition is global. If action validation fails, the existing action error is visible and no modal opens. If terminal startup or initial delivery fails after the dialog opens, the error is visible in the dialog and closing it cleans up any session that started.
- Long paths truncate in the status bar and show fully on hover; many runtimes collapse to `+N` (UX-UI §15).
- A project without a Git repository degrades the Git section of the status bar the way the current git service degrades (no branch, neutral status), never an error banner.

## Errors

- A failed background action shows the `failed` button state with hover details (command, exit code) and an error notification; the user can re-run by clicking again.
- A `terminals:write` failure (session disappeared between enable-check and click) surfaces as a localized notice (existing notice mechanism); buttons disable on the next state refresh. For `current-terminal` this includes a missing live terminal, and no chat, bottom tab, or background process is created.
- A failed `actions:*` IPC call returns a typed `ipc-error` rendered in the settings form or as an inline notice; no silent fallback and no crash.
- The file-tab error state (file deleted) offers the existing `Open externally` attempt only where meaningful and never blocks other tabs.

## Acceptance criteria

1. The center column shows, top-down: tab strip, action row, main surface. The tab strip has the terminal-chat tab first (label = active chat name), file tabs in open order, and `+ New chat` at the right end. No window-top action band and no center context header remain.
2. Selecting the terminal-chat tab shows the active chat's terminal; switching chats via the left tree switches the tab's label and terminal content; sessions and scrollback survive switching to file tabs and back.
3. Clicking a file in the tree opens (or focuses) its tab with a read-only Monaco preview: line numbers, syntax highlighting for a known extension, tooltip with the relative path; large and binary fallbacks with `Open externally` work per tab; no editing affordances exist.
4. File tabs close via their close control; closing the active tab selects the previously active tab (terminal tab as fallback); each project's open tabs, order, and active tab survive project switching within the app session and are gone after restart.
5. The action row shows `Handoff | Resume`, then `Stop | Continue`, then `Copy | Paste`, then configurable actions in configured order.
6. `Handoff` pastes `Write a handoff`, or writes it plus one CR (0x0D) when auto-send is on. `Resume` opens the handoff picker; the plain fallback is `Resume from handoff`, and a selected file uses `Resume from handoff <path>`, pasted or sent with one CR under the same auto-send rule. `Continue` writes `Continue` followed by one CR (0x0D). `Stop` writes exactly one interrupt key (0x1B for an OpenCode chat, otherwise 0x03) and never 0x04. With no live session the fixed buttons are disabled. `docs/features/handoff-resume-flow/spec.md` owns the picker and the auto-send setting.
7. Project Settings → Actions lists actions and adds, edits, and removes them. Run In offers `Background`, `New terminal`, `Bottom terminal`, `Current terminal`, and `Modal`. Saved actions survive restart and appear in the action row immediately. Project-scoped actions switch with the active project.
8. Clicking a configurable action executes exactly its configured command with no prior auto-run: `background` runs headless with idle/running/success/failed button state and hover details including exit code; `new-terminal` creates and selects a new chat whose terminal receives the command + CR; a confirmation-flagged action asks first.
9. The status bar at the very bottom shows the active project's name, truncated path (full on hover), runtime badges with `+N` collapse, and Git branch + worktree status in the §16 forms with hover details; with no project the project section is empty.
10. The revised documents match the implemented layout: SDD §7/§9/§21, UX-UI §5/§7/§8/§14/§49/§50/§65/§68/§69, requirements §2.5/§2.7, and the superseded parts of the project-files-view spec.
11. Existing flows stay green: chat create/close/exit, chat selection and session survival, Remove Project, and the project file tree behaviors (exclusions, lazy loading, expansion retention).
12. A `current-terminal` action writes exactly its configured command plus one CR (0x0D) into the active chat's live terminal, creates no chat, bottom tab, or background process, honors the confirmation flag, and is disabled without a live terminal. Its selection appears in the add/edit form and the action list.
13. A saved `Modal` action opens one keyboard-accessible terminal above the current workspace, starts in the configured directory or the project root, and submits the command once. Cancelling the action confirmation creates no session. A missing project or invalid directory shows a visible error. Closing the modal, including during startup, leaves no modal session or pending write. Reopening starts a new session. Existing actions keep their saved execution modes across the migration.

## Required tests

- Renderer tests (mocked `window.app`): tab strip order and switching; file tab open/focus/close and previously-active fallback; per-project tab retention across project switches; `+ New chat` flow passthrough; file-tab context menu (right click / keyboard gesture) copying the relative and absolute path to the clipboard and the Close Tab item running the close flow; middle-click closing; fixed buttons writing the exact byte strings (text + 0x0D, `Stop` = 0x03, or 0x1B for an OpenCode chat) and disabled states; action row ordering (fixed groups then configurable); settings form validation (empty title/command) and CRUD reflection in the row; background action state transitions; `new-terminal` action creating/selecting a chat and writing command + CR; `current-terminal` action writing the configured command plus one CR into the active chat, disabled without a live terminal, targeting the chat active at invocation, and honoring confirmation; status bar rendering, truncation and no-git degradation.
- Main-process tests: actions service CRUD and persistence across an open/close cycle (SQLite `actions` table via migrations), background execution lifecycle (exit codes, failure states), confirmation enforcement, working-directory resolution, `current-terminal` execution returning delivery data without spawning a child, creating a chat, or requiring a working directory; migration 10 on empty and populated databases accepting `current-terminal` while keeping old rows unchanged; IPC handler tests for `actions:*` (argument validation and typed errors, same pattern as `ipc-handlers.test.ts`).
- Regression: existing chat selection, chat close/exit, remove-project, and file-preview flows (from `project-files-view` tests, adapted to the tab model) stay green.
- Modal regressions cover preservation of existing action rows during migration and execution through the renderer's action entry point, including confirmation, startup and close races, and command delivery. A Windows Electron smoke exercises the real PTY, interactive input, output after shell exit, and cleanup when closing a live session. Expected results come from Behaviour 23–24 and acceptance criterion 13.

## Relevant SDD / ADR

- `docs/architecture/sdd.md` §6, §7, §9, §10, §21, §22, §23, §24, §25, §34, §35, §44, §47, §50, §52.
- `docs/UX-UI.md` §5, §7, §8, §14, §15, §16, §19, §49, §50, §65, §68, §69.
- `none` (no ADR required; the feature follows the typed IPC and SQLite persistence patterns already in force; the accepted layout decision of 2026-09-26 is recorded publicly in Related requirements and Behaviour here).
