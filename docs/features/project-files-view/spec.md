# Project Files: File Tree and Read-Only Preview

Status: Delivered (file tree and read-only Monaco preview). Behaviours 26 to 31 (user decisions 2026-12-27) extend it.
Path: `docs/features/project-files-view/spec.md`.

This file is the behavioral contract for the feature. Agents implement from it. Do not put execution progress, file checklists, or architecture history here.

## Goal

Let the user inspect a registered project's files without leaving NeKode: browse the project directory tree and read file content in a read-only Monaco preview in the center. Which slot shows the tree is `docs/features/workspace-layout/spec.md`. The user is a developer on Windows 11 working with CLI agents who needs project context next to the chat terminal.

## Related requirements

- `docs/product/requirements.md` §2 item 4 (project file tree; read-only Monaco preview).
- `docs/architecture/sdd.md` §7 (five-region layout), §12 (file tree), §13 (file preview), §6 (renderer owns no OS capabilities).
- `docs/UX-UI.md` §11 (left navigation modes), §18 (center surface — project), §19 (file tree and file preview), §69 (project files layout example), §73 (preserve spatial memory).
- Navigation decision (user, 2026-09-26): entering Project Files uses an explicit per-project "Files" action; clicking a project row keeps expanding the chat list only; project removal is reachable only from a row context menu.
- NEKODE-38 (user decision 2026-10-11): a file or directory row in the project file tree has a context menu. `Delete` moves that entry to the Windows Recycle Bin and does not ask for confirmation. The application is Windows-only for this action. There is no Linux trash and no distro trash.

## Scope

- Two-panel left-slot "Project Files" mode (`docs/features/workspace-layout/spec.md`): file tree of the project root with folder expand/collapse, file selection, a full-width labelled back affordance ("Back to Projects", NEKODE-103), and a header showing the project name (the application brand lives in the window title bar, user decision 2026-10-01).
- Read-only file preview in the center main surface (Monaco Editor): line numbers, syntax highlighting by extension where supported, scrolling. A markdown file (`md`, `markdown`) also has `Code` and `Preview` in the action row (user decision 2026-10-06): `Preview` is the default rendered Markdown, `Code` shows Monaco. The preview opens in a file tab of the tab strip (label = file name, tooltip = path relative to the project root); the breadcrumb and the `Files` view label are superseded by the tab model (`docs/features/center-layout-tabs-actions/spec.md`).
- Read-only context menu on the preview (user request 2026-10-01): right-click opens the application menu with "Copy" (enabled with a non-empty selection) and "Select All" instead of Monaco's built-in menu; no editing affordance is added.
- Per-project entry point: a "Files" action on the project row in Projects/Chats navigation (always visible; user decision 2026-09-29, previously hover-revealed).
- Project row context menu with the "Remove Project" action (the row-level remove control moves here and disappears from the row).
- Large-file and binary-file fallbacks with an "Open externally" action.
- Default excluded-directory filtering (SDD §12 list).
- Git status decoration on tree entries (NEKODE-31, user request 2026-10-10): per-entry color plus a letter badge, computed from one Git read per mode entry, with folder aggregation.
- Retaining file-tree expansion state and the last selected file per project for the duration of the app session.
- A Refresh control on the project-name row (user decision 2026-10-11). It re-reads the project root and every expanded directory, then reads Git status again. Re-entering the mode keeps the cached listings.
- Context menu on a file row and on a directory row (NEKODE-38): `Show in file explorer`, `Copy relative path`, `Copy absolute path`, and `Delete`.

## Non-goals

- Editing files of any kind; no save, no dirty state.
- Configurable exclusion patterns (the default list is fixed in this slice; configuration is later).
- The Kanban tab (post-MVP): no dead tab is rendered (the `Files` view label is superseded by the tab model).
- Creating, renaming, permanently deleting, moving, and drag and drop. `Delete` in the tree menu only moves the entry to the Windows Recycle Bin.
- A confirmation dialog for `Delete`, a Git-aware delete rule, and any trash other than the Windows Recycle Bin.
- File search, file icon themes.
- A Git watcher or any automatic re-read of file status while the mode stays open (the status is a snapshot taken on entry; NEKODE-31 keeps the application's no-watcher model). Refresh is a manual re-read (Behaviour 25), not a watcher. Staging, reverting, or committing from the preview, and comparing with anything other than the last commit.
- Persisting tree expansion or preview selection across application restarts.
- Showing the file tree in the two-panel left slot at the same time as Projects/Chats. Three-panel placement is `docs/features/workspace-layout/spec.md`.

## Behaviour

1. In the two-panel layout, Projects/Chats navigation shows a File tree control on each project row (always visible, user decision 2026-09-29; title "File tree"). Clicking it enters Project Files mode for that project. The action is independent of the row's expand/collapse click target. The three-panel layout does not use this control to open the tree (`docs/features/workspace-layout/spec.md`).
2. Clicking a project row itself never enters the two-panel Project Files mode. Its name selects the project and opens its home tab; its chevron and icon toggle the session list, under the 2026-11-08 [left-panel decision](../left-panel/spec.md). `Open project tasks` in the row context menu does the same as the name click. In the three-panel layout the tree follows that selection (`docs/features/workspace-layout/spec.md`).
3. The project row opens a context menu on right-click (and the keyboard context-menu key). The menu contains "Remove Project", which runs the existing removal flow unchanged. The row-level remove control is removed; no visible row button performs removal.
4. In the two-panel layout, entering Project Files mode replaces the left panel content with the project file tree (`docs/features/workspace-layout/spec.md` owns the right-panel slot): a back affordance on its own top row (a full-width button with the back icon and the visible label "Back to Projects", centered, user request NEKODE-103), then a row with the project avatar, the project name, and a Refresh control (Behaviour 25), then the tree of the project root (the application brand stays in the window title bar above, user decision 2026-10-01). The center keeps the tab strip and the main surface (`docs/features/center-layout-tabs-actions/spec.md`): the project context lives in the status bar and the `Files` view label is superseded by the tab model. Mode entry per project is idempotent.
5. The tree lists directories and files under the project root, directories first, then files, case-insensitive alphabetical order. Entries matching the default exclusions (`.git`, `node_modules`, `vendor`, `.idea`, `.vscode`, `dist`, `build`, `coverage` — matched as directory names at any depth) are absent. Dotfiles are shown (only the exclusion list filters).
6. Expanding a folder loads its children lazily (one directory read per expansion). Collapsing and re-expanding a folder keeps its children and nested expansion state for the session. A successful `Delete` replaces the parent cache, as Behaviour 24 describes. Refresh drops the cached listing of every directory that is collapsed when the refresh runs (Behaviour 25).
7. Clicking a file opens it in a file tab of the tab strip: the tab label is the file name and the tab tooltip is its path relative to the project root (e.g. `app / Services / Billing.php`). The preview opens in that tab's main surface as read-only Monaco with line numbers and syntax highlighting derived from the file extension where supported (plain text otherwise). When the active tab is a markdown file (`md` or `markdown`, any case), the action row shows `Code` and `Preview` before the settings control. `Code` shows the read-only Monaco preview. `Preview` is selected by default and renders the same text as Markdown in that tab: raw HTML is escaped and does not run, only `http` and `https` links are clickable and open through the external-URL allowlist, and remote or relative images show their alt text. A fenced `mermaid` code block renders as a diagram (NEKODE-76, contract in `docs/features/markdown-mermaid-diagrams/spec.md`); a block whose diagram cannot be drawn keeps its source and adds one error line. The choice is kept per project and path for the app session and is not written to the database. A too-large or binary markdown path keeps the Behaviour 10 fallback in both modes. Other files show a switch only with Git changes (Behaviour 26).
8. There are no editing affordances in the preview: no cursor editing, no save controls. Monaco is mounted read-only.
9. Before any file is opened the main surface stays on the active tab (the terminal-chat tab when no file tab is open); the tree remains interactive.
10. A text file larger than the preview threshold (2 MB) shows the fallback "This file is too large for preview." with an "Open externally" action. A binary file (NUL byte in the first 8 KB, or bytes not decodable as UTF-8) shows "Binary file" with "Open externally". A file exactly at the threshold previews normally.
11. "Open externally" asks the OS to open the file with its default application. It runs in the main process. Revealing a tree entry and moving a tree entry to the Recycle Bin are separate main-process actions (Behaviour 21 and 23).
12. The back affordance belongs to the two-panel left slot (`docs/features/workspace-layout/spec.md`). It exits the mode: the left panel returns to Projects/Chats navigation; the center keeps the tab strip and the active tab unchanged (tab model per `docs/features/center-layout-tabs-actions/spec.md`). Terminal sessions keep running while the user is in Project Files mode; typing resumes in the same session after the round-trip.
13. Selecting a chat from Projects/Chats navigation (after exiting the mode) shows that chat's terminal as today. The chat tree and its close/exit flows are unchanged by this feature.
14. Within one app session, each project retains its file-tree expansion state and last selected file: leaving and re-entering the mode restores them. The tree state is not persisted to the database.
15. While the mode is open for project P, the file tree shows P's files only; entering the mode for another project shows that project's tree with its own retained state. In the two-panel layout that entry is the project row's File tree control after leaving the mode. Three-panel project choice is `docs/features/workspace-layout/spec.md`.
16. Every tree entry also carries the project's Git status as a text color plus a non-color letter badge (the design system forbids carrying status by color alone): modified (a working-tree or staged change, rename, type change, or deletion) amber with `M`; staged addition green with `A`; untracked green with `U`; unmerged/conflict red with `C`; ignored dimmed with `I`. An entry with no status keeps the plain look. The status word is part of the entry's accessible name.
17. A directory entry shows the highest-precedence status among its own status and every change at any depth below it, in the order conflict > modified > added > untracked > ignored. The aggregation does not depend on the directory being expanded, so a collapsed folder with a modified file inside still shows amber `M`, and a folder whose only status comes from an ignored file shows the dimmed `I`.
18. Git reports a wholly untracked or ignored directory as one entry; that status decorates the directory and every listed descendant below it, so the files inside an untracked folder all show green `U`.
19. The statuses are read once when the mode is entered for a project, and again on re-entry; the application registers no Git watcher, so the tree shows the status of that read (the same snapshot model as the status bar, UX-UI §16). A failed read leaves every entry undecorated and shows no error. A successful `Delete` reads status once more (Behaviour 24). Refresh reads status once more (Behaviour 25). A rejected status read on Refresh keeps the decorations already shown. Each of those reads is a user action, not a watcher.
20. A file row and a directory row open a context menu on right-click, the ContextMenu key, and Shift+F10. The items, in order, are `Show in file explorer`, `Copy relative path`, `Copy absolute path`, and `Delete`, with a separator after `Show in file explorer` and another before `Delete`. A file row lists `Open in new window` first (`docs/features/file-preview-window/spec.md` Behaviour 1); a directory row does not. The menu uses the project-row dismiss pattern: backdrop click, Escape, or a second right-click. Opening the menu does not expand or collapse a directory and does not open a file. The back affordance and the project-name header do not open this menu. The project root is not a row, so this menu cannot target it.
21. `Show in file explorer` reveals the entry in the OS file manager (`shell.showItemInFolder`) on the contained lexical path, converted to a Windows path with backslashes. A file is selected in its parent folder. A directory is selected in its parent folder. This is separate from the project-row `Open in file explorer`, which opens the project root.
22. `Copy relative path` writes the entry `relativePath` (`/`-separated) to the clipboard. `Copy absolute path` writes the same absolute string as a file tab's Copy Absolute Path: the registered project path with trailing slashes removed, then `/`, then the relative path. The tree does not change. A clipboard failure shows a notice.
23. `Delete` does not ask for confirmation. It moves the entry to the Windows Recycle Bin (`shell.trashItem`) on the contained lexical path, converted to a Windows path with backslashes. The call has no fallback that removes the entry from the filesystem directly. A directory moves with its contents, including names the tree hides. The menu label stays `Delete`.
24. After a successful `Delete`, the trashed path is removed from the cached parent listing, expansion state at and under that path is dropped, and cached listings under that path are dropped. The parent listing is then read again. If that read fails, the locally updated cache stays and a notice is shown. The full-tree error state is not used for this failure. Every open file tab whose path is the trashed path, or is under a trashed directory, closes through the existing file-tab close flow, including its active-tab fallback. Git status is read once more and replaces the decorations only when that read resolves. A rejected status read leaves the decorations already shown. A failed `Delete` shows a notice and leaves the tree, expansion, tabs, selection, and decorations unchanged.
25. The project-name row carries an icon button named "Refresh" (user decision 2026-10-11). It sits above the tree. Activating it re-reads the project root and every directory that is expanded when the refresh starts, one `files:list` per directory, and reads Git status once more. The status bar rereads its branch and worktree status at the same time (UX-UI §16). The current tree stays visible while those reads run. The icon spins, and the button is busy, until every read settles. Expansion and the selected file stay. A collapsed directory's cached listing is dropped, so the next expansion reads it again. A failed root read shows the inline tree error and keeps the previous listings behind that error. A failed read of an expanded directory drops that directory's expansion, leaves the rest of the tree, and shows a notice. A failed Git read keeps the decorations already shown. Leaving and re-entering the mode does not run this refresh (Behaviour 14). A refresh reads only the open directories. It does not walk collapsed subtrees, so the cost follows the number of expanded directories, not the number of files in the project.

Behaviours 26 to 31 follow section `file-view` of the designs prototype `nekode` at `298485c973252a7bd00e4fcc2c6b84c734c66ad7` (user decisions 2026-12-27). They apply to file tabs of the main window. A preview window has only Behaviour 31 (`docs/features/file-preview-window/spec.md`).

26. A text file that differs from the last commit has a `Changes` view beside `Code` (rule `file-view.changes`). The button carries the numbers of added and removed lines, hidden when the window is at most 640 px wide; its accessible name is `Changes, N added, M removed` with only the parts above zero. Changes shows the whole file read-only with removed lines in their places, a `+` or `-` sign, new-file line numbers, syntax colors, and the changed part of a modified line emphasized. Every line of an untracked or newly added file is added. The view switch therefore also appears for a non-markdown file with changes, as `Code` and `Changes`; markdown has `Code`, `Preview` and `Changes`. A file without changes, an ignored file, a too-large or binary file, and a project without Git have no `Changes`.
27. In `Code`, a changed line has a mark beside its number (rule `file-view.git-marks`): a solid green bar for an added line, a broken amber bar for a modified one, and a red wedge where lines were removed. The shapes differ, so the marks do not depend on color. Clicking a mark opens `Changes` at that change. The marks are a mouse shortcut; the `Changes` button is the keyboard way to the same content.
28. In `Changes`, two or more neighbouring unchanged lines farther than 3 lines from every change are replaced by a button `Show N unchanged lines` (rule `file-view.changes-fold`). It expands them in place, then reads `Hide N unchanged lines` and folds them again. Focus stays on the button.
29. A file tab reads its content and changes again when it becomes the active tab and when the tree's Refresh runs while it is active (rule `file-view.reread`). The shown content, its view and its scroll position stay until the read settles. When the file no longer has changes, the marks and `Changes` disappear and an open `Changes` returns to `Code`. The visible tab does not refresh by itself.
30. `Wrap` wraps long lines of `Code` and `Changes` to the preview width (rule `file-view.wrap`). The line number stands at the first row of a line, and further rows keep the indent of their line. One choice applies to every file for the app session and starts off. The line at the top of the view stays there when the choice changes. `Wrap` is absent in rendered Markdown and for a file with no text preview.
31. A failed read shows its reason and `Try again`, which reads the file again (rule `file-view.read-error`). A missing permission is named as such and advises checking it.

## Business rules

- Listing and preview stay read-only. The renderer never touches the filesystem or the Recycle Bin directly. Every listing, read, reveal, and trash goes through typed IPC served in the main process (SDD §6).
- Path containment: every request is resolved against the registered project root, and any resolved path outside that root is rejected (including `..` segments and symlinks resolving outside the root). No channel returns content outside project roots. `Show in file explorer` and `Delete` run the shell call only after containment succeeds, and they pass the contained lexical path, not the symlink-resolved realpath.
- Excluded directories are unreachable by direct request as well: `files:list`/`files:read`/`files:openExternal`/`files:showInFolder`/`files:trash` on a path whose segment matches a default exclusion (case-insensitively) resolves as not-found (a same-named regular file still previews and can be trashed).
- Relative paths carrying `:` (NTFS alternate data streams) resolve as not-found at the file service.
- The exclusion list is a single constant in the main-process file service; renderer receives already-filtered listings.
- Decoration is presentation only: it adds no Git mutation, no new file affordance, and changes no listing or containment rule. Excluded directories stay hidden whatever their status; an ignored path that the exclusion list already hides is never rendered.
- The decoration maps onto the existing semantic theme tokens (`--color-warning` modified, `--color-success` added/untracked, `--color-error` conflict, `--color-ink-disabled` ignored); it adds no theme token, and the letter badge keeps the meaning readable without color.
- Git paths are project-root-relative, `/`-separated, and compared segment-wise with tree relative paths (`docs/../x` never matches `docsx`); a directory key also covers its whole subtree.

## Authorization

None (local single-user application). The path-containment rule above is the access boundary.

## Data / API

New typed IPC channels follow the existing `IPC_CHANNEL` / `AppApi` pattern (`src/shared/ipc-contract.ts`):

- `files:list(projectId, relativePath | null) -> FileEntry[]` — one directory level. `FileEntry = { name: string; relativePath: string; kind: 'file' | 'directory' }`.
- `files:read(projectId, relativePath) -> FilePreview` where `FilePreview` is one of:
  - `{ kind: 'text'; content: string; language: string | null }` (language derived from extension),
  - `{ kind: 'too-large'; size: number }`,
  - `{ kind: 'binary' }`.
- `files:openExternal(projectId, relativePath) -> void` — opens via the OS default application.
- `files:showInFolder(projectId, relativePath) -> void`: reveals the entry with `shell.showItemInFolder`. The service converts the contained lexical path to a Windows path with backslashes before the call. The Electron API returns no result. A thrown failure becomes a typed error. A silent OS miss has no notice.
- `files:trash(projectId, relativePath) -> void`: moves the entry to the Windows Recycle Bin with `shell.trashItem` on that same Windows path. Rejection becomes a typed error. The service does not call a direct remove when trash fails.
- `git:fileStatuses(projectPath) -> GitFileStatuses`: one read of `git status --porcelain=v2 --ignored=traditional` at the project path. `GitFileStatuses = Record<string, GitFileStatusKind>` keys the project-root-relative path (a directory key carries no trailing slash) to `GitFileStatusKind = 'modified' | 'added' | 'untracked' | 'conflict' | 'ignored'`. Deleted, renamed and type-changed entries read as `modified`. Any failure (not a repository, git missing, non-zero exit, rejected runner) resolves to the empty map `{}`. The argument is validated as an absolute path, exactly like `git:status`; that channel's own payload is unchanged.
- `git:fileChanges(projectId, relativePath) -> GitFileChanges`: the difference between the last commit and the working file. `GitFileChanges` is `{ kind: 'none' }`, `{ kind: 'added' }` (every line is new), or `{ kind: 'modified'; hunks: { start: number; removed: string[]; added: string[] }[] }`, where `start` is the first new-file line of the hunk, or the line before which lines were removed. Main reads `git diff HEAD` for that one path with a literal pathspec and no external diff or text conversion, so Git's own line-ending rules decide what changed. A path that diff does not report is `added` when Git status calls it untracked. The path passes the same containment and exclusion rules as `files:read`. SSH projects use the existing read-only remote runner. Any Git failure resolves to `{ kind: 'none' }`.

`files:trash` is the only mutating file channel. All inputs are validated with the existing IPC validation pattern; invalid input returns a typed error (`ipc-error`), never raw stack traces. Preview threshold (2 MB) and the exclusion list are constants in the main-process file service. The shell calls are injected into the file service so tests do not touch the real Recycle Bin or Explorer.

## Edge cases

- Project root missing or unreadable (deleted disk, permissions): the tree area shows an inline error naming the problem; the rest of the app keeps working; the back affordance still exits the mode.
- File deleted or renamed between listing and read: the preview shows an error state for that file; selecting another file works.
- Empty directory: renders as an expandable node with no children; no error.
- Empty file: previews as an empty text document.
- Unicode and spaces in names are displayed and passed through unchanged.
- A file exactly 2 MB previews; 2 MB + 1 byte falls back to too-large.
- Window resize keeps the tree and preview laid out (preview re-fits via Monaco automatic layout).
- The project is not a Git repository, or git is unavailable: the tree renders undecorated and the mode keeps working.
- A path whose name contains a quote, a backslash or non-ASCII characters: Git C-quotes it in the porcelain output and the read unquotes it before matching, so the entry still decorates (a plain space is not quoted and passes through).
- A directory deleted from disk is absent from the tree; a deletion is only visible through its parent folder's aggregated status.
- A rename decorates the new path as modified; the old path is gone from the tree.
- A file inside a not-yet-expanded untracked directory shows green once the directory is expanded.
- The file changes between the content read and the Git read: a hunk whose added lines do not match the content is stale. Both are read once more; if they still differ, the content shows without marks and `Changes`.
- A repository without a first commit: a file is `added` when Git status reports it, otherwise it has no changes.
- An entry whose status key is unknown (a Git status letter the mapping does not cover) is left undecorated rather than mis-colored.
- `Delete` on a symlink entry passes the link path the tree shows. A link whose real path leaves the project root is not-found, and the shell is not called.
- `Delete` on a directory whose contents include an excluded name still moves that directory. The excluded name stays hidden in the tree and stays unreachable as its own menu target.
- A WSL UNC project uses the same Windows shell calls. This feature does not call `gio trash` or write `~/.local/share/Trash`. If the Windows shell rejects the UNC path, the entry stays and the notice is shown.

## Errors

- IPC failures (unreadable directory, missing file, containment rejection, external-open failure) surface as a localized error state: inline in the tree or preview area where the failure occurred, or a notice for `Open externally` failure. No silent fallback; no crash; the user can always leave the mode via the back affordance.
- A failed changes read never hides the file: the content shows without marks and `Changes`.
- A local read refused by the operating system for lack of permission is a typed `io` error that says so. Containment rejections and SSH read failures stay "not found".
- A failed `Delete` or a thrown `Show in file explorer` shows a notice. `Delete` does not then remove the file directly. A failed parent refresh after a successful `Delete` shows a notice and keeps the cache that already dropped the trashed path.
- A failed Refresh of the project root shows the inline tree error. A failed Refresh of one expanded directory shows a notice, drops that directory's expansion, and leaves the rest of the tree. A failed Git read during Refresh keeps the decorations already shown.
- Containment rejections are indistinguishable from "not found" to the caller (same error), and never leak paths outside the root.
- A failed Git status read (not a repository, git missing, timeout, permission error) yields the empty status map: the tree renders undecorated, never an error banner, and the mode keeps working (the same degradation as the status bar, spec Errors).
- A malformed `git:fileStatuses` argument (missing, non-string, relative, `..`-bearing) is rejected by the existing IPC validation with the typed validation error, like every other channel.

## Acceptance criteria

1. In the two-panel layout, clicking the File tree control on a project row enters Project Files mode: the left panel shows the back affordance, the project name, and the project's file tree; the application brand stays in the window title bar; the center keeps the tab strip (terminal-chat tab first, then open file tabs). No "Files" view label and no preview empty state is rendered: clicking a file opens its tab. Three-panel placement is `docs/features/workspace-layout/spec.md`.
2. Clicking a project name still only selects the project and opens its home tab; the chevron and avatar expand/collapse its chat list; with no "Files" click the app never enters Project Files mode. "Remove Project" is reachable only via the row context menu and the row shows no remove button.
3. The tree shows the project's directories/files in the defined order with the default exclusions absent; expanding a folder loads and caches its children.
4. Clicking a text file opens it in a file tab (tooltip = path relative to the project root) and shows a read-only Monaco preview with line numbers and syntax highlighting for a known extension (e.g. TypeScript); there is no way to edit the content from the UI.
5. A file above the threshold shows the too-large fallback with "Open externally"; a binary file shows the binary fallback with "Open externally"; "Open externally" opens the file with the OS default application.
6. The back affordance returns to Projects/Chats navigation and the center keeps its tab strip and active tab; a terminal session that was live before entering the mode is still live after exiting (output produced in the meantime appears).
7. A `files:list`/`files:read` request whose path resolves outside the project root fails with the not-found error and returns no content.
8. With the project directory removed on disk, the mode still opens and shows the inline error state; the back affordance works.
9. Re-entering Project Files mode for the same project within one session restores folder expansion and the previously selected file preview.
10. With a markdown file tab active, the action row shows `Code` and `Preview`. `Preview` is selected by default and shows the rendered Markdown. `Code` shows the read-only Monaco preview. Switching to a non-markdown file hides the switch. Returning to the markdown file restores the mode chosen earlier in the session. A `mermaid` block shows a diagram in `Preview` and its source in `Code` (`docs/features/markdown-mermaid-diagrams/spec.md`).
11. With the project in a Git repository that holds a modified file, an untracked file, a staged addition and a conflicted file, each tree entry shows its category color and matching letter badge (`M`, `U`, `A`, `C`), and the folder holding them shows the highest-precedence color and letter while still collapsed.
12. An ignored file shows dimmed with `I`, and a file with no Git status renders exactly as before (no badge, no color change).
13. With the project outside a Git repository, or with git unavailable, the tree renders undecorated, the mode keeps working, and no error banner appears.
14. Right-click, the ContextMenu key, and Shift+F10 on a file row and on a directory row open a menu with `Show in file explorer`, `Copy relative path`, `Copy absolute path`, and `Delete`, in that order. The same gesture on a directory does not expand or collapse it. Backdrop click, Escape, and a second right-click close the menu.
15. `Copy relative path` writes the `/`-separated relative path. `Copy absolute path` writes the file-tab absolute path. A clipboard rejection shows a notice and leaves the tree unchanged.
16. `Show in file explorer` calls `files:showInFolder` with the project id and the entry relative path. `Delete` calls `files:trash` with the same arguments and does not open a confirmation dialog. A rejected call shows a notice and leaves the row in the tree.
17. A successful `Delete` removes the row, drops expansion under that path, re-reads the parent listing, closes an open file tab for that path and for any path under a trashed directory, and replaces Git decorations when the follow-up status read resolves. A rejected follow-up status read keeps the decorations already shown. A path outside the root, an excluded directory, and a symlink that leaves the root never reach the shell.
18. The project-name row shows Refresh above the tree. After a file appears on disk, activating Refresh lists it, re-lists each expanded directory, and spins the icon while the read is in progress. A failed root read shows the inline tree error. A failed expanded-directory read shows a notice and collapses that directory. Re-entering the mode does not list again.
19. A modified `.ts` file shows marks in `Code` and a `Changes` button with correct counts; `Changes` shows the removed and added lines, folds distant unchanged lines, and a mark opens its change. A CRLF file with one edited line shows one modified line.
20. After the change is committed, returning to the tab removes the marks and `Changes`, and an open `Changes` returns to `Code`.
21. `Wrap` applies to every open file, keeps the top line in place, and is off after an app restart.
22. A read that fails for lack of permission says so, and `Try again` shows the file after access returns.

## Required tests

- Main file-service unit tests: listing order and laziness (one read per call), exclusion filtering, dotfiles shown, containment rejection (`..`, absolute paths, symlinks leaving the root), text/binary/too-large classification boundaries (2 MB exact vs over, NUL-byte and invalid-UTF-8 detection), extension→language mapping, unreadable/missing paths.
- IPC handler tests: argument validation and typed errors for all three channels (same pattern as existing `ipc-handlers.test.ts`).
- Renderer tests (mocked `window.app`): "Files" action enters the mode and row click does not; context menu holds Remove Project and the row has no remove button; tree expand/collapse/select; file selection → tab preview; fallback rendering for too-large and binary; the back affordance keeps the center tab strip and active tab; per-project state retention across mode round-trips; a markdown file tab shows `Code` and `Preview` in the action row, `Preview` renders the text, a non-markdown tab hides the switch, and the chosen mode survives a tab switch.
- Regression: existing chat selection, chat close/exit, and remove-project flows stay green (the removal flow itself is unchanged).
- Main Git-service tests (NEKODE-31): the file-status parser against fixtures for a modified entry, a staged addition, an untracked file, an untracked directory (its trailing-slash entry covers the subtree), a conflicted entry, an ignored file and an ignored directory, a `2` rename line, a C-quoted path, CRLF output, empty/garbage output and the non-repository exit; and `GitService.getFileStatuses` running the recorded command in the project directory and degrading to `{}` on a non-zero exit or a rejected runner.
- IPC tests (NEKODE-31): the new channel's arity and absolute-path validation and its typed validation error, plus the handler dispatching to the service.
- Preload test (NEKODE-31): the new method routes to `git:fileStatuses` with the project path.
- Renderer tests (NEKODE-31): a decoration unit test for the status precedence, the folder aggregation, the descendant coverage of an untracked or ignored directory key, the segment-wise path match, and the letter/color mapping; and a tree test rendering a decorated file, a decorated folder, an ignored entry, and an undecorated entry, with the status in the entry's accessible name.
- Main file-service tests (NEKODE-38): `showInFolder` and `trash` pass the contained lexical path in Windows form (backslashes) to the injected shell functions; `..`, an absolute path, an NTFS alternate data stream, an excluded directory, a missing path, and a symlink that leaves the root do not call the shell; a symlink whose target stays inside the root passes the link path; a rejected trash call does not invoke a direct remove.
- IPC and preload tests (NEKODE-38): `files:showInFolder` and `files:trash` validate the same project-id plus relative-path shape as `files:openExternal`, return typed validation errors, and route to the service.
- Renderer tests (NEKODE-38): the menu items and gestures on a file and on a directory; a directory right-click does not toggle expansion; copy writes the relative path and the file-tab absolute path; clipboard failure shows a notice; `Delete` calls `files:trash` with no confirmation dialog; a rejected trash leaves the row; a successful trash drops the row, descendant expansion, and the matching file tab, then re-reads the parent and replaces Git decorations only when the status read resolves.
- Renderer tests (refresh, user decision 2026-10-11): Refresh sits above the tree; activating it lists a file that was absent from the cached root and re-lists an expanded directory; the icon spins and the button is busy until the reads settle; a failed root read shows the inline tree error; a failed expanded directory shows a notice and collapses that directory; leaving and re-entering does not list again.
- Main tests (file-view): the diff parser on modified, added, deleted-line, CRLF, no-newline and C-quoted fixtures; one run against a real temporary repository; containment; SSH through the remote runner; every failure resolves to `none`; a permission failure is a typed error.
- IPC and preload tests (file-view): argument validation and routing of `git:fileChanges`.
- Renderer tests (file-view): one test for each of Behaviours 26 to 31, with the expected result taken from the rule, including the stale-hunk case and focus on the fold button.

## Relevant SDD / ADR

- `docs/architecture/sdd.md` §6, §7, §12, §13.
- `docs/UX-UI.md` §11, §18, §19, §69, §73.
- NEKODE-31 decoration reuses the existing semantic theme tokens and follows the design system's "never communicate status by color alone" rule (`docs/references/NeKode-Design-System.md` §4.4, §25).
- `none` (no ADR required; reveal and trash use the typed IPC pattern already in force, with the shell calls injected beside `openExternal`).
- NEKODE-38 also adds a short statement of this menu to `docs/UX-UI.md` §50 and `docs/architecture/sdd.md` §12 so those documents describe the same tree.
