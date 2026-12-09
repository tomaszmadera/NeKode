# Project actions file

Status: Delivered (NEKODE-227).
Path: `docs/features/project-actions-file/spec.md`.

This file is the behavioral contract for a feature. Agents implement from it. Do not put execution progress, file checklists, or architecture history here.

## Goal

Let a project keep its action buttons in a file inside the repository, `.nekode/actions.json`, so that an AI agent working in the project can add or change an action and see it in the NeKode action row without the NeKode UI. The NeKode developer keeps editing the same actions in Project Settings, and NeKode never runs a command it got from the file before the user has seen and confirmed it.

Card: NEKODE-227. Accepted user decisions (2026-12-08), recorded in `.agents/tasks/nekode-227/task.md`, section `Decisions`:

- The channel is a project file, `.nekode/actions.json`. A local CLI or socket is not part of this feature.
- Trust is per action and keyed by a digest of the executable fields. The first run, and every run after those fields change outside NeKode, needs a confirmation that shows the command.
- Storage is per project. When the file exists, it is the home of that project's actions and the UI edits them in the file. An explicit `Move actions to .nekode/actions.json` command moves the project's database actions into the file. There is no automatic migration.
- Global actions and SSH projects stay on the database.

## Related requirements

- `docs/product/requirements.md` §2 item 5 (project action bar) and item 6 (action configuration persists).
- `docs/features/center-layout-tabs-actions/spec.md` (action model, action row, run modes, configuration form) and `docs/features/action-groups/spec.md` (group). Both stay in force; this spec adds a second storage for project actions.
- `docs/features/local-task-workflow/spec.md` and `src/main/services/kanban/local-task-file.ts`: the `.nekode/tasks.json` pattern (strict schema, revision check, temp file plus rename, containment check) that this file follows.
- `docs/features/ssh-projects/spec.md` Scope 3 and Behaviour 11 (remote files are read-only; `actions:execute` is `unsupported` except `current-terminal`).

## Scope

- A versioned, strictly validated document `.nekode/actions.json` at the project root for local and WSL projects.
- Merging file actions with database actions in `actions:list`, with one status per project file.
- Running file actions with every existing run mode, a working directory relative to the project root, and a trust gate.
- Creating, editing and deleting file actions from Project Settings, written back to the file with a revision check.
- The `Move actions to .nekode/actions.json` command for one project.
- Live reload: a change to the file reaches the action row without a restart or a UI edit.
- The file format in Business rules is the authoring contract for agents; the later agent-harness skill (project HARNESS) cites it.

## Non-goals

- A CLI, socket or other local API for actions.
- Global actions in a file. They have no project and stay in SQLite.
- Actions files in SSH projects. NeKode neither reads nor writes `.nekode/actions.json` over SSH; SSH project actions stay in SQLite.
- Automatic migration, and moving actions from the file back into the database.
- Local per-user overrides of file actions (hide, change mode).
- YAML, or any other path than `.nekode/actions.json`.
- Running any file action on repository open or on file change.

## Behaviour

### Storage selection

1. A project is file-capable when its stored path is a local or WSL path. SSH and malformed paths are not file-capable.
2. For a file-capable project, the presence of `.nekode/actions.json` selects where a new project action goes: into the file when it exists, into the database when it does not. Existing database actions of that project stay in the database until the user moves them (Behaviour 14).
3. Global actions always live in the database.

### Reading

4. `actions:list` returns every database action plus every action from the file of every file-capable registered project. Each returned action carries its source (`database` or `file`). A file action has scope `project` and the project id of the file's project.
5. `actions:list` also returns one file status per file-capable project: `absent`, `ok` (with the document revision), or `error` (with a message). A missing file is `absent` and is not an error. An invalid or unreadable file is `error`: none of its actions are listed, the database actions and the other projects' files are unaffected, and NeKode does not change the file.
6. The action row and Project Settings show the error message of the active project's file status next to the project actions, in the existing notice style.
7. Project Settings marks each project action with its source: `.nekode/actions.json` or `Stored in NeKode`.

### Running and trust

8. A file action runs through the same run modes and rules as a database action (`center-layout-tabs-actions` spec), except for the working directory (Behaviour 9) and the trust gate (Behaviour 10-12).
9. The working directory of a file action is `cwd` resolved against the project root. `null` means the project root. A relative `cwd` stays inside the project root after resolution; NeKode checks containment on the real path before running, as `.nekode/tasks.json` does. An absolute `cwd` may point anywhere; the trust dialog shows it before the first run (Behaviour 11). Accepted user decision 2026-12-08 (stage 1 review R1-1).
10. A file action is trusted when the trust store holds, for that project and action id, the digest of its current executable fields (`command`, `cwd`, `runMode`). Title, icon, group, `confirm` and sort order are not part of the digest.
11. Activating an untrusted file action opens a trust dialog instead of running it. The dialog shows the title, the full command, the resolved working directory and the run mode, says the action comes from `.nekode/actions.json` in the repository, and offers `Run` and `Cancel`. `Run` stores the trust for the digest shown in the dialog and then runs the action once. `Cancel` runs nothing and stores nothing. For an action with `confirm: true` the trust dialog replaces the ordinary confirmation for that run.
12. If the file changes between showing the dialog and pressing `Run` so that the digest differs, nothing runs and nothing is stored; NeKode reports a conflict and the next activation shows the dialog with the new command.
13. Saving a file action from Project Settings (create or edit) stores the trust for the saved digest, because the user wrote that command. Trust is stored after the file write; if storing it fails, the error is shown and the saved action stays untrusted until confirmed. A change made outside NeKode (agent, editor, Git checkout or pull) is never trusted automatically.

### Moving actions to the file

14. Project Settings → Actions shows `Move actions to .nekode/actions.json` for a file-capable project that has at least one database action. The command, after a confirmation that names the file and says it will appear in the repository's working tree, appends all of that project's database actions to the file (creating `.nekode` and the file when absent), keeps their ids unless an id is already used in the file (then a new id is generated), stores trust for each moved action, and deletes the moved rows from the database. Either everything moves or nothing changes.
15. A file-capable project with no file and no database actions offers `Create .nekode/actions.json`, which creates an empty document. This is the only other way NeKode creates the file.

### Editing

16. Creating a project action for a project whose file exists, and editing or deleting a file action, write the file. Every write carries the document revision the renderer last listed; a different current revision changes nothing and fails with `conflict`, after which the renderer reloads the list. A successful write increments the revision.
17. Changing an action's project or scope between global and project is not available for a file action; the form disables those fields and explains that the action is stored in the project file.

### Live reload

18. Main watches each file-capable local project's root and `.nekode` folder for changes to `.nekode/actions.json`. Changes are debounced (300 ms) and announced to trusted windows on the channel `actions:changed` with the project id. The renderer reloads the action list on that event.
19. WSL projects, and local projects whose watch fails, are polled every 10 s by comparing the file's modification time and size; a difference announces `actions:changed`. Watch failures are logged once per project, as task-progress does.
20. A successful read that no longer contains a file action, or a file that becomes invalid (validation error), stops a running background child of that action as deletion does today. A read that fails for another reason (IO error, read deadline) keeps running children. A changed command does not affect a run already in progress.
21. Watching starts for projects added at runtime and stops for removed projects and on quit. Adding a project announces `actions:changed` once for it, so a repository that already holds the file shows its actions without a restart.

## Business rules

- File format (schema version 1), stable key order, two-space indent, final newline:

  ```json
  {
    "schemaVersion": 1,
    "revision": 3,
    "actions": [
      {
        "id": "dev-server",
        "title": "Dev server",
        "command": "pnpm dev",
        "runMode": "bottom-terminal",
        "cwd": null,
        "icon": "play",
        "group": null,
        "confirm": false,
        "sortOrder": 0
      }
    ]
  }
  ```

- Required document fields: `schemaVersion` (exactly 1), `revision` (positive safe integer), `actions` (array). Unknown fields at any level are invalid, so a NeKode write never drops data it does not understand.
- Required action fields: `id`, `title`, `command`, `runMode`. Optional with defaults: `cwd` (`null`), `icon` (`null`), `group` (`null`), `confirm` (`false`), `sortOrder` (the action's index in the array). NeKode writes every field.
- `id`: 1 to 64 characters from `[A-Za-z0-9._-]`, unique within the file. Agents use readable ids such as `dev-server`; NeKode generates a UUID.
- `title` and `command`: non-blank after trimming. `group`: at most 60 characters after trimming, empty means `null`. `runMode`: one of the existing run modes. `icon`: a string or `null`, the same set the form offers.
- `cwd`: `null`, a relative path with `/` separators and no `..` segment, or an absolute path. A relative path cannot start with `/`, `\` or a drive letter, and contains no NUL. An absolute path follows the existing database rule (absolute, no `..`, no NUL); `Move actions` converts an absolute `cwd` inside the project root to a relative one.
- Trust digest: SHA-256 of the canonical JSON `{"command":...,"cwd":...,"runMode":...}` with `command` trimmed and `cwd` exactly as stored in the file.
- An action's identity across reloads is the pair (project id, file `id`). Its id in IPC is `file:<projectId>:<id>`, which cannot collide with database UUIDs.

## Authorization

- The renderer reaches file actions only through the typed `actions:*` IPC with the existing trusted-sender validation.
- Main enforces the trust gate in `actions:execute`; a renderer that skips the dialog gets an `untrusted` error, not a run.
- File operations stay inside the project root: the real path of `.nekode` and of `actions.json` must resolve inside the real project root (symlink escape is rejected). A relative working directory must too; an absolute one is covered by the trust gate instead.
- The `current-terminal` run mode writes text into the user's terminal; it is still gated, because the text is a command.

## Data / API

- `.nekode/actions.json`: as in Business rules.
- SQLite migration (appended, forward only): table `action_trust (project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, action_id TEXT NOT NULL, digest TEXT NOT NULL, trusted_at TEXT NOT NULL, PRIMARY KEY (project_id, action_id))`. The `actions` table does not change.
- `ActionControl` gains `source: 'database' | 'file'` and, for file actions, `fileRevision` and `trusted` (boolean).
- `actions:list` returns `{ actions: ActionControl[], files: ActionFileStatus[] }`, where `ActionFileStatus` is `{ projectId, state: 'absent' | 'ok' | 'error', revision: number | null, message: string | null }`.
- `actions:create`, `actions:update`, `actions:delete` accept an optional expected file revision; it is required when the target is the file.
- New `actions:trust(id, digest)`: stores trust only when `digest` equals the current digest of that file action; otherwise `conflict`. The renderer then calls `actions:execute`.
- `actions:execute` for an untrusted file action fails with `validation` and the detail `ACTION_UNTRUSTED`. The error's optional `data` field (string values only, kept by the IPC error transport) carries `digest`, `title`, `command`, `cwd` and `runMode` for the dialog.
- New `actions:moveToFile(projectId)` and `actions:createFile(projectId)`.
- New event `actions:changed` with `{ projectId }`.
- SDD §26 (repository-based action configuration) is updated to this contract; SDD §22 (action model) and §35 (tables) gain the source and the trust table.

## Edge cases

- The file exists but `.nekode` is a symlink pointing outside the project: `error` status, nothing read or written.
- An agent writes the file non-atomically and the watcher fires mid-write: the read fails validation, the status is `error`; the next change event reloads it. NeKode does not retry in a loop.
- Two file actions with the same `id`: the whole file is invalid.
- A file action and a database action of the same project with the same title: both are shown; titles are not unique today either.
- A project removed from NeKode: its trust rows are deleted by cascade; the file stays in the repository.
- The same repository registered twice (two project rows, same path): each row has its own trust rows.
- Git checkout replaces the file with another branch's version: the actions update; commands that changed need trust again.
- `revision` decreases after a Git checkout: NeKode treats the read value as current; no history is kept.
- A WSL project whose distribution is stopped: the read fails, the status is `error` with the read failure message.

## Errors

- Invalid document: `validation_error`, "The action file .nekode/actions.json is not valid: <detail>." The detail names the field path, never file content beyond it.
- Unreadable file or folder, symlink that cannot be resolved: `unknown`, "Could not read .nekode/actions.json." The original error goes to the main log.
- Path escape: `validation_error`, "The action file must stay inside the project folder."
- Relative working directory escape: `validation_error`, "The working directory of a file action must stay inside the project folder."
- Revision mismatch on write, or digest mismatch on trust: `conflict`, "The action file changed. Reload and try again."
- `Create .nekode/actions.json` when the file already exists: `conflict` with the same message; the file is untouched.
- A file write without the revision last read: `validation_error`, "A write to .nekode/actions.json needs the revision last read."
- A failed file write: `unknown`, "Could not write .nekode/actions.json." The original error goes to the main log; the temp file is removed.
- `Move actions` while that project's database actions change during the file write: `conflict`, "The actions stored in NeKode changed during the move. Reload and try again." The file is restored and the database keeps the changed rows.
- `Move actions` for a project with no database actions: `validation`, "This project has no actions stored in NeKode."
- `Move actions` whose database step fails and whose file restore also fails: `unknown`, "Could not move the actions, and .nekode/actions.json could not be restored."
- Untrusted run: `validation` with detail `ACTION_UNTRUSTED`; the renderer turns it into the trust dialog, never a toast.
- `Move actions` when the file is invalid: `validation_error` with the parse detail; the database stays unchanged.
- SSH project and a file request (`moveToFile`, `createFile`): `unsupported`.
- No silent fallback: an invalid file never falls back to database actions of the same project in its place, and a failed write never leaves a partially written file (temp file plus rename).

## Acceptance criteria

1. With a valid `.nekode/actions.json` holding one action, the action appears in the action row of its project and in Project Settings marked `.nekode/actions.json`, without restarting NeKode.
2. An agent edits the action's command in the file; within 1 s on a local project (10 s on WSL) the row shows the change, and the next activation shows the trust dialog with the new command.
3. `Cancel` in the trust dialog runs nothing; `Run` runs the action and the next activation runs without the dialog.
4. Editing the title only, outside NeKode, does not bring the dialog back.
5. A relative `cwd` of `web` runs in `<project>/web`; `../x` makes the file invalid; a relative `cwd` that is a symlink to a folder outside the project fails the run with a containment error; an absolute `cwd` outside the project runs after the trust dialog shows it.
6. An invalid file shows the error message for that project, hides only that file's actions and leaves the file byte-identical.
7. Creating, editing and deleting a file action from Project Settings changes the file with an incremented revision, and the saved action runs without the trust dialog.
8. An edit from Project Settings after the file changed on disk fails with the conflict message and the list reloads; the file is unchanged.
9. `Move actions to .nekode/actions.json` moves every database action of the project into the file, leaves the database without that project's actions, and the moved actions run without the trust dialog. A failure in either step leaves both stores as before.
10. SSH projects and global actions behave exactly as before.

## Required tests

- Document parse and serialize (Vitest, main): valid minimal and full documents, defaults, every invalid field case listed in Business rules, unknown fields, duplicate ids, `cwd` rules; expected results come from Business rules. Persists.
- File store (Vitest, main, temp directories): read/absent/error statuses, revision conflict, temp file plus rename, symlink escape for `.nekode`, the file and `cwd`, `createFile` never overwriting. Persists.
- Trust (Vitest, main): digest stability and field coverage (Behaviour 10), `execute` refusing untrusted actions, `trust` refusing a stale digest, UI save storing trust, cascade on project removal. Persists.
- Move (Vitest, main): full move, id collision, absolute-to-relative `cwd`, rollback when the database delete fails after the file write and when the file write fails. Persists.
- Migration (Vitest, main): empty and populated upgrade paths for `action_trust`, per `docs/architecture/sdd.md` migration rules. Persists.
- Watcher (Vitest, main, injected watch and timers): debounce, poll fallback for WSL and watch failure, start and stop with projects. Persists.
- Renderer (Vitest, components): trust dialog content and `Run`/`Cancel`, source labels, file error notice, conflict reload, list reload on `actions:changed`. Persists.
- IPC contract (Vitest): schemas for the changed and new channels, exact key sets. Persists.
- Real app (electron-e2e, temporary): one local project; write the file from outside, see the button, run it through the trust dialog. Evidence stays in the task record.

## Relevant SDD / ADR

- `docs/architecture/sdd.md` §22, §26, §35, §52 (security: repository action files never auto-run and are untrusted until the user triggers them).
- No new ADR: the storage choice follows SDD §26 and the `.nekode/tasks.json` precedent.
