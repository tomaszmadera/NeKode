# Session titles: terminal title and manual rename

Status: Delivered (NEKODE-215).
Path: `docs/features/session-titles/spec.md`.

## Goal

Let a session tile in the left navigation show a meaningful title instead of a static `Terminal`: the title a program sets through the terminal (OSC 0 / OSC 2), or a name the user gives the session.

## Related requirements

- Kanban card NEKODE-215.
- User decisions of 2026-12-07: the manual name outranks the Kanban ref; the manual name persists in SQLite; Rename is available in the Sessions view and in the project tree; the OSC title lives only in renderer memory.
- [Session labels and agent badges](../session-labels/spec.md) owns the Kanban-ref label, the `[shell]` prefix rule, and agent badges. This feature amends its Behaviour 1-2 with the priority order below and lifts its "Chat renaming controls" non-goal.
- [Left panel](../left-panel/spec.md) owns tile layout; [Chat terminal activity](../chat-terminal-activity/spec.md) and [Chat attention badge](../chat-attention-badge/spec.md) own the other passive stream signals.

## Scope

Title resolution for left-navigation session tiles (project tree and Sessions view), passive capture of OSC 0 / OSC 2 titles from chat terminals, a manual rename flow from the session tile context menu, and persistence of the manual name.

## Non-goals

- Bottom auxiliary terminals and action modal terminals: their labels do not change.
- Writing the window title or the center tab strip from OSC.
- Renaming the stored `[shell] profile` chat name, the task ref, or the agent identity.
- Persisting the OSC title across restarts.
- Detecting the running agent from the OSC title.

## Behaviour

1. Title priority. A session tile's main label is the first available of:
   1. the manual name, when set;
   2. the launch-time Kanban ref (`taskRef`);
   3. the cleaned OSC title, when the terminal has reported one in this app run;
   4. the session-name rule of [session labels](../session-labels/spec.md) Behaviour 2 (stored name without the `[shell]` prefix, or `Terminal`).
2. Tooltip. When the main label is not the Kanban ref and the session has one, the tile's hover text and accessible name include `Task <ref>`. When the main label is not the OSC title and a cleaned OSC title exists, the hover text includes `Terminal title: <title>`. Existing status, agent and attention information stays.
3. OSC capture. A chat terminal reports every OSC 0 and OSC 2 title change xterm.js parses (`onTitleChange`) for its chat. Capture is passive: it never consumes, blocks, or rewrites stream data. OSC 1 (icon name) is ignored.
4. Cleaning. A reported title is cleaned before use:
   - control characters are removed and surrounding whitespace trimmed;
   - leading spinner and status glyphs are removed: Braille patterns U+2800-U+28FF, `✳ ✶ ✻ ✽ ✢ · * ⠂ ⠐` and similar single dingbat glyphs from U+2700-U+27BF, followed by whitespace;
   - a title that is only an absolute filesystem path is discarded: a Windows drive path (`C:\...`) or UNC path (`\\...`) that does not contain the ` - ` separator programs use to append their own text, or a POSIX path starting with `/` without whitespace (for example `C:\Program Files\PowerShell\7\pwsh.exe`, `/usr/bin/zsh`). Titles such as `user@host: ~/src` or `C:\WINDOWS\system32\cmd.exe - claude` are kept;
   - the result is truncated to 120 characters.
   An empty cleaned title clears the OSC title of that session, so the label falls back per Behaviour 1.
5. Update rate. The renderer stores a session's OSC title only when the cleaned value changes, so spinner animation does not re-render navigation.
6. OSC lifetime. The OSC title belongs to the running terminal view. It is cleared when the chat closes or its terminal is replaced by a retry, and it is not persisted. After restart the label uses Behaviour 1 without an OSC title until the program reports one again.
7. Rename entry points. Every session tile has a context menu (right click, Shift+F10, ContextMenu key):
   - in the Sessions view, `Rename session` is added to the existing session menu;
   - in the project tree, a session tile opens a new session menu containing `Rename session`.
   Rename is available for every session, including Kanban sessions.
8. Rename flow. `Rename session` opens an inline editor in the tile (a text field prefilled with the current manual name, or with the current label when none is set, fully selected). Enter or blur saves; Escape cancels without a write. Saving trims the value; an empty value clears the manual name. Saving an unchanged value performs no write; clearing the field of a session without a manual name is unchanged too. Focus returns to the tile after save or cancel, and to the field after a failed save, only while focus is on nothing or inside that tile; when the user moved focus elsewhere (for example a blur-save into the terminal), focus stays there. A save result applies only to the editor that started it: a result arriving after that editor was cancelled, reopened, or replaced by another tile's editor changes no editor.
9. Clearing. A cleared manual name returns the label to the next source in Behaviour 1 (Kanban ref, then OSC title, then session name).
10. Persistence. A manual name survives restart and database reopen. It is removed with its chat. It is independent of `taskRef`, task progress, Start/Resume and context usage, which keep using the stored identity.
11. Other consumers. The chat close confirmation and the recovered-transcript label use the same resolved label as the tile.

## Business rules

- Main owns the stored manual name and validates it; the renderer never writes the chat row directly.
- Manual name: trimmed, 1-120 characters (Unicode code points), no control characters. A longer or invalid value is rejected, never silently truncated.
- The label is presentation only: chat ids stay the identity and duplicate labels stay valid.
- The OSC title never changes stored data.

## Authorization

None beyond existing trusted IPC sender validation. No new process execution or privilege.

## Data / API

- Migration 12 adds `chats.custom_name TEXT NULL CHECK (custom_name IS NULL OR length(trim(custom_name)) > 0)`. Existing rows get `NULL`; no row is renamed.
- `ChatInfo` gains optional `customName?: string`; create, list and get include it when set.
- New invoke channel `chats:rename(chatId: string, name: string | null) -> ChatInfo`, validated in the IPC validation table, exposed on the preload `window.app.chats` bridge. `null` or a trimmed-empty string clears the name.
- OSC titles: `ChatTerminal` gains an optional `onTitleChange(title: string)` prop carrying the cleaned title (empty string clears). The workspace keeps a per-chat title map in renderer state and passes it to navigation; no IPC is involved.

## Edge cases

- Programs that set titles on every prompt (zsh, bash with PROMPT_COMMAND) update the label each time the cleaned title changes.
- A program that sets only spinner glyphs produces an empty cleaned title and clears the OSC title.
- SSH sessions: titles set by the remote shell or agent arrive through the same stream and follow the same rules.
- Renaming a chat whose terminal exits during editing: the write fails with `not_found` and the editor closes without a substitute row.
- Long names truncate in the tile; the full name is in the hover text.

## Errors

- `chats:rename` with an unknown chat returns `not_found`; an invalid name returns `validation`; a database failure returns `sqlite`. For `not_found` the editor closes (the chat is gone). For any other failure the editor stays open with the error message beside it and the label keeps its previous value.
- No silent fallback: a failed write never updates the label locally.

## Acceptance criteria

- AC1: A plain shell session whose shell emits OSC 2 `user@host: ~/src` shows that title; a title that is only `C:\Windows\System32\cmd.exe` is ignored and the tile shows `Terminal`.
- AC2: A Claude Code title such as `⠂ Fix login bug` displays as `Fix login bug`; spinner frames alone cause no navigation re-render after the first cleaned value.
- AC3: A Kanban session shows its ref even when the terminal reports a title; the title appears in the hover text.
- AC4: Renaming any session (shell, agent, Kanban) from the Sessions view or the project tree shows the new name immediately and after restart; for a Kanban session the hover text still names `Task <ref>`.
- AC5: Clearing the manual name restores the ref, OSC title or session-name label in that order.
- AC6: Escape cancels, an unchanged value writes nothing, an over-long name is rejected with a visible error.
- AC7: Existing databases migrate with `custom_name` NULL and unchanged labels; bottom and action terminals are unaffected.

## Required tests

- Persistence (`chat-service`, `db` tests): migration 12 on an existing database; rename set, clear, unknown chat, invalid values; list/get round-trip of `customName`. Expected results from this spec's business rules.
- IPC validation and preload: `chats:rename` payload table and bridge shape, following the existing chats channel tests.
- Title cleaning (pure function unit test): spinner glyphs, Braille, control characters, path-only titles (Windows, UNC, POSIX, with `.exe`), `user@host: ~/path` kept, truncation, empty result.
- Label resolution (pure function): every priority combination from Behaviour 1 and the tooltip parts from Behaviour 2.
- `ChatTerminal`: an OSC 2 sequence written to the terminal reports the cleaned title once per change; OSC 1 is ignored; stream data is not altered.
- `LeftNavigation` / `SessionTile`: context menu in the project tree, Rename in both views, inline editor save/cancel/clear/error, hover text.
- Reuse existing session-labels and left-navigation tests as regressions. Final verification: recorded `changed` command (lint, typecheck) plus affected Vitest files.

## Relevant SDD / ADR

[SDD](../../architecture/sdd.md): main/preload/renderer boundaries and typed IPC. No new ADR.
