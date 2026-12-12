# Window screenshot and terminal clipboard buttons

Status: Draft (NEKODE-238).
Path: `docs/features/window-screenshot-terminal-clipboard/spec.md`.

This file is the behavioral contract for a feature. Agents implement from it. Do not put execution progress, file checklists, or architecture history here.

## Goal

Give the user one-click clipboard tools in the main window: a `Screenshot` button in the status bar that copies an image of the whole app window to the system clipboard, and `Copy` and `Paste` buttons in the action row that copy the active chat terminal's selection and paste clipboard text into it. The user is a developer who shares app state with agents and people and moves text in and out of agent terminals with the mouse.

## Related requirements

- User decisions 2026-12-12 (NEKODE-238): Screenshot lives in the status bar; Copy and Paste sit directly after `Stop | Continue`; the target terminal is the active chat terminal; the screenshot is the window content without the system frame.
- `docs/features/center-layout-tabs-actions/spec.md` Behaviour 9 (action row order) and the status bar section; this spec extends both.
- Terminal copy/paste semantics already owned by the chat terminal (`Ctrl+Shift+C`, `Ctrl+Shift+V`, right-click menu) in `src/renderer/src/components/terminal/ChatTerminal.tsx`.
- Follow-up: NEKODE-239 (configurable action row layout) will place `Copy` and `Paste` through its template; this spec fixes their default position.

## Scope

- One new typed IPC channel `window:copyScreenshot` that captures the main window's web contents and writes the image to the system clipboard.
- A `Screenshot` button in the status bar with success and failure feedback.
- A fixed action-row group `Copy | Paste` directly after `Stop | Continue`, acting on the active chat terminal.

## Non-goals

- Screenshots of a region, of other windows, of the screen, or including the OS window frame; saving a screenshot to a file.
- Copy and Paste for bottom terminals, modal action terminals, file editors, or the prompt field.
- Image paste into the terminal; Paste handles text only.
- A configurable layout of the action row (NEKODE-239).
- Keyboard shortcuts for the new buttons.

## Behaviour

1. The status bar shows a `Screenshot` button (camera icon, accessible name `Copy window screenshot`) on every view, with or without an active project. It is the first icon of the right-side icon row, flush with the bottom terminal toggle and the panel toggles and the same size; the theme switcher stays left of that row (user decision 2026-12-12).
2. Clicking `Screenshot` captures the full content area of the main window at its current device pixel ratio, as it looks at the moment of capture, and writes it to the system clipboard as an image. It replaces the previous clipboard content. The button does not hide itself or any UI before capture.
3. On success the button shows a short confirmation (`Copied`) for about 1.5 s and then returns to its idle look. A second click while a capture is in flight is ignored.
4. The action row shows the group `Copy | Paste` directly after the group `Stop | Continue` and before configurable actions. Both buttons are icon-only (copy and clipboard-paste glyphs, user decision 2026-12-12); `Copy` and `Paste` are their accessible names and tooltips. The Kanban view, which suppresses the fixed groups, suppresses this group too.
5. `Copy` and `Paste` are enabled exactly when `Stop` and `Continue` are: an active chat with a live terminal. Otherwise they are disabled.
6. `Copy` copies the active chat terminal's current selection as plain text to the system clipboard, with the same text the terminal's own copy chord produces. With no selection it leaves the clipboard unchanged and shows the notice `Select text in the terminal to copy.`
7. `Paste` reads plain text from the system clipboard and pastes it into the active chat terminal through the terminal's paste path (bracketed paste when the program enabled it), then focuses that terminal. It never adds a CR and never submits. An empty or non-text clipboard writes nothing.
8. `Copy` and `Paste` act on the chat that is active at click time. A chat that is mounted but hidden never receives a paste addressed to another chat.

## Business rules

- The screenshot covers the main window only; the file preview window and dialogs rendered as separate OS windows are not captured.
- `Paste` must not bypass the terminal's existing paste semantics: it uses the same xterm paste call as `Ctrl+Shift+V`, so the Ctrl+D prompt-base tracker and attention input delivery see it like keyboard input.

## Authorization

none. `window:copyScreenshot` follows the IPC sender guard: only the trusted main frame of the main window may invoke it.

## Data / API

- `IPC_CHANNEL.windowCopyScreenshot = 'window:copyScreenshot'`, `AppApi.window.copyScreenshot(): Promise<void>`. No arguments. Main resolves the window from the invoking web contents, calls `webContents.capturePage()` and writes the PNG bytes with the async `clipboard.write([new ClipboardItem({ 'image/png': Blob })])` (Electron 44 has no `clipboard.writeImage`). No persistence.
- `Copy` and `Paste` use the renderer clipboard (`navigator.clipboard`) as the terminal already does; they add no IPC. The renderer reaches the active chat terminal's copy and paste functions through a registry keyed by chat id that each mounted chat terminal fills on mount and clears on unmount.

## Edge cases

- Window minimized or zero-sized at capture: an empty image is a failure (Errors), never an empty clipboard write.
- Active chat changes between click and clipboard read: `Paste` delivers to the chat active at click time if it is still live, otherwise writes nothing.
- The active terminal runs a full-screen program: `Paste` still uses the terminal paste path; `Copy` copies the xterm selection.
- Rapid repeated `Screenshot` clicks: one capture at a time.

## Errors

- Capture or clipboard write failure in main: the call rejects with a typed `AppError` (`unknown`, sanitized message `Failed to copy the window screenshot.`); the renderer shows it as the existing notice and the button returns to idle. Nothing is written to the clipboard on failure.
- Empty capture: typed `AppError` with the same message; the original reason is logged in main.
- Renderer clipboard read or write failure for `Copy` / `Paste`: the existing notice shows `Failed to copy from the terminal.` or `Failed to paste into the terminal.`; no silent swallow.

## Acceptance criteria

1. Clicking `Screenshot` puts an image of the main window content on the clipboard; pasting it into an image editor shows the current app state.
2. `Screenshot` shows `Copied` after success and the notice after a failure.
3. The action row order is `Handoff | Resume`, `Stop | Continue`, `Copy | Paste`, then configurable actions; Kanban shows none of them.
4. With a selection in the active chat terminal, `Copy` puts exactly that text on the clipboard; without one it shows the notice and the clipboard is unchanged.
5. `Paste` inserts clipboard text into the active chat terminal without Enter; the agent or shell receives it as a paste.
6. With no live active chat, `Copy` and `Paste` are disabled.

## Required tests

- IPC: positive routing for `window.copyScreenshot` in `src/preload/app-api.test.ts`; validator rejection of extra arguments in `src/main/ipc/ipc-validation.test.ts`. Expected results: this spec's Data / API.
- Main service: capture then one PNG clipboard write on success; typed error and no clipboard write for an empty image and for a capture rejection (mocked Electron). Source: Errors.
- Status bar: button renders, calls the API once per click while in flight, shows `Copied`, reports failure through the notice callback. Source: Behaviour 1-3.
- Action row: `Copy | Paste` group position and disabled state (Behaviour 4-5); `Copy` and `Paste` call the registered terminal functions of the active chat only (Behaviour 6-8).
- Chat terminal: registry registration on mount and removal on unmount; copy without selection returns false; paste uses `terminal.paste` and adds no CR.
- Manual check in the running app (temporary, recorded in the task record): image actually on the OS clipboard on Linux; Windows remains to be checked by the maintainer.

## Relevant SDD / ADR

- `docs/architecture/sdd.md` §6 (renderer never touches the OS directly) and §44 (typed IPC).
