# Terminal file links

Status: Not delivered (NEKODE-289).
Path: `docs/features/terminal-file-links/spec.md`.

## Goal

The person reading a local or WSL terminal can click an absolute path or a file link and open that file. A file inside that terminal's project opens in the NeKode preview. An existing file outside that project is underlined, the click asks the confirmation the terminal already uses, and the operating system then opens the file.

User decision 2026-12-29: preview is only for a file inside the terminal's project, with no confirmation. An existing file outside that project stays a link, but it opens in the operating system after the existing confirmation. A file in another project on the same machine counts as outside.

Related: [file preview window](../file-preview-window/spec.md) (the window and a source position), [SSH projects](../ssh-projects/spec.md) Behaviour 11 (no preview window for a remote project), `src/shared/safe-url.ts` (only `http:` and `https:` leave the app through `window.open`).

Out of scope:

- A relative path, including one that names a file in the project.
- SSH projects and a malformed project path. Those terminals keep today's OSC 8 handler and underline no path.
- A directory. Only a regular file is a link.
- A line written as a URL fragment (`#L12`) or as `(line, column)`.
- Bare `http:` or `https:` text. Only an OSC 8 link of those schemes is a web link, and it stays as it is today.
- A path wrapped in backticks.
- Looking for the file in a WSL distribution other than the terminal's project.
- Editing the file, or opening a preview of a file that is outside the project.

## Invariants and contracts

1. Surfaces. The rules below apply to every chat terminal of a local or WSL project: the chat, the bottom panel, and the action-terminal dialog. The project is that terminal's project. An SSH or malformed project is unchanged: OSC 8 still asks `window.confirm` and then calls `window.open`, and plain text is not underlined.
2. Web links. An OSC 8 link whose URL is `http:` or `https:` keeps today's confirmation and then `window.open`. Main still allows only those two schemes through (`src/shared/safe-url.ts`). The confirmation text stays `Do you want to navigate to ${url}` followed by a blank line and `WARNING: This link could potentially be dangerous`.
3. Where a file link may start. The search runs on one logical line: one buffer line plus every following buffer line that the terminal marks as wrapped. A newline the program printed ends the logical line. A candidate starts at a `file:` URL, a Windows drive path (`E:\` or `E:/`), a WSL UNC path (`\\wsl$\`, `\\wsl.localhost\`, or the same with `//`, the server name compared case-insensitively), or a Linux absolute path (a single leading `/`). When a matching `"` or `'` pair encloses that text, the path is the inside of the pair and the underline does not include the quotes. An unmatched quote is not part of the path. A backtick is not a quote.
4. Source position. A trailing `:line` or `:line:column` is a position when `line` and `column` are integers of at least 1 and the path without that suffix is an existing file. A missing column means column 1. When the longer text, suffix included, is itself an existing file, the suffix is part of the name and there is no position. `:0` is not a position.
5. Which span is underlined. From a start in rule 3, the link is the longest prefix that main confirms is an existing regular file, after rule 4. A directory is not a link. Text that names no existing file is not a link. When two starts overlap, the one that begins first wins, and its longest file is the link. Nothing is underlined until main has confirmed the file. An OSC 8 range is not also underlined by the plain-text search; OSC 8 uses rules 2 and 6.
6. OSC 8 file link. The path is the percent-decoded `file:` URL. The host is ignored. A malformed percent sequence is not a file link, and that OSC 8 link then follows rule 2 (confirm, then `window.open`, which main denies). A position suffix on the URL applies. When the URL has none, a position suffix on the visible label applies. A file URL that resolves uses rules 7 to 9, not `window.open`.
7. One file, several spellings. `E:\a.md`, `E:/a.md`, and `/mnt/e/a.md` are the same path: `/mnt/<letter>/` maps to `<letter>:\` for a single letter. For a WSL project, a Linux path is resolved only in that project's distribution, and both `\\wsl$\<distro>\` and `\\wsl.localhost\<distro>\` are files of that distribution. Two spellings that project containment accepts as the same file inside the project open one preview window, the window already keyed by project id and project-relative path.
8. Inside the project. The file is inside when it passes the same containment as `files:read`: the project is registered, the canonical file is under the project root, and a symlink that leaves the root is not inside. A click opens the preview with no confirmation and passes a position from rule 4. For `.html` and `.htm`, the click follows the HTML preview destination in App Settings. The source position applies only to the NeKode window. The window applies that position as [file preview window](../file-preview-window/spec.md) Behaviour 15. A failed open shows the notice the main window already shows for a failed `files:openInWindow`.
9. Outside the project. An existing regular file that rule 8 does not accept is still underlined. A click shows the confirmation from rule 2, with the clicked text in place of the URL. Cancel opens nothing. Confirm asks main to open that canonical file with the operating system's default application. Main does that with `shell.openPath` on the canonical path. It does not use `window.open` or `shell.openExternal`: a `file:` URL never passes `isSafeExternalUrl`. Main opens the path only when it is an existing regular file and rule 8 says it is outside this project. A directory, a missing path, and a file inside the project are refused, and no operating-system open runs. A refused or failed open shows the same main-window notice as a failed `files:openInWindow`.

## Failure and edge behavior

- The file disappears after the underline and before the click. Inside the project, the existing not-found result of `files:openInWindow` applies and no window appears. Outside, the operating-system open fails and the notice in rule 9 appears.
- A symlink whose target leaves the project root is outside. When the canonical target is an existing file, rule 9 applies.
- A path with spaces uses rule 5, so `E:\My file.md` is one link when that file exists.
- A path split only by terminal wrapping is one link. The same characters split by a newline the program printed are not one link.
- A line past the end of the file, and a column past the end of the line, are applied by the preview contract, not by a second rule here.
- A binary or too-large file still opens the preview fallback. The position is ignored there, as the preview contract says.
- An existence check that cannot read the path (access denied, or a Linux path that this project cannot resolve) leaves the text without an underline and shows no notice.
- Hovering or clicking before the check returns does nothing, because there is no link yet.

## Verification sources

Expected results are this contract and the file-preview Behaviour 15. Permanent tests protect the rules below. `src/renderer/src/components/terminal/ChatTerminal.test.tsx` already protects rule 2 for an `https:` OSC 8 link and must keep that result. `src/shared/safe-url.test.ts` must keep rejecting `file:`.

- AC1. A table of candidates classifies Windows drive paths with both slashes, `/mnt/<letter>/`, both WSL UNC forms, a percent-encoded `file:` URL, a quoted path with a space, a `:line` suffix, a `:line:column` suffix, a longer path that exists and therefore keeps the suffix in the name, and `:0` as not a position (rules 3, 4, 6).
- AC2. The underline appears only after main reports an existing regular file. A directory and a missing path stay plain text (rule 5).
- AC3. A click on a file inside the project calls the preview open with the project-relative path and the position, and does not call `window.confirm` (rule 8).
- AC4. A click on an existing file outside the project calls the confirmation. Cancel opens nothing. Confirm asks main to `shell.openPath` the canonical path. Main refuses that call for a file inside the project, a directory, and a missing path (rule 9).
- AC5. `E:\a.md` and `/mnt/e/a.md` that fall inside one local project produce the same project-relative path and therefore the same preview window (rule 7).
- AC6. A Linux path and both UNC forms resolve only in the WSL project's distribution, and a path in another distribution is not a link (rules 6 and 7).
- AC7. An OSC 8 `file:` link to a project file opens the preview and does not call `window.open`. An OSC 8 `https:` link still confirms and then calls `window.open` (rules 2 and 6).
- AC8. A chat terminal of an SSH project does not underline a Linux path (rule 1).
- AC9. A path wrapped onto a second terminal row is one link. The same path split by a printed newline is not (rules 3 and 5).
- AC10. Opening with a position follows file-preview Behaviour 15, including Markdown starting in `Code` only when a position is present.
