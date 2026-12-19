# SSH terminal image paste

Status: Delivered (NEKODE-251).
Path: `docs/features/ssh-terminal-image-paste/spec.md`.

This file is the behavioral contract for pasting a clipboard image into a terminal of an SSH project. Agents implement from it. Do not put execution progress, file checklists, or decision history here.

## Goal

A developer works in an SSH project and runs an agent CLI (for example Claude Code) in its terminal on the remote host. The image is in the clipboard of the local machine, which the remote program cannot read. When the terminal pastes and the clipboard holds an image and no text, NeKode uploads the image to the remote host over the project's SSH target and pastes the remote file path into the terminal. The agent then reads the file from that path.

Out of scope:

- Writing to the remote clipboard. A remote SSH session usually has no `DISPLAY`, so a remote `xclip` cannot serve the image.
- Terminals the user connected by typing `ssh` in a local shell. NeKode does not know their target.
- Local and WSL projects. Their paste behavior stays unchanged.
- The action-row `Paste` button. It stays text-only, as [Window screenshot and terminal clipboard buttons](../window-screenshot-terminal-clipboard/spec.md) defines.
- Image formats other than PNG, image editing, and multiple images per paste.

## Related requirements

- NEKODE-251, the work item this contract implements.
- [SSH projects](../ssh-projects/spec.md) owns the transport, the target resolution and the typed SSH errors. This contract adds one write to a NeKode-owned cache directory outside the project. The SSH projects non-goal about writing remote files still applies to project files.
- [Window screenshot and terminal clipboard buttons](../window-screenshot-terminal-clipboard/spec.md) keeps its action-row non-goal "Image paste into the terminal".

## Invariants and contracts

1. Scope. The feature applies to chat terminals and bottom terminals whose project path is an `ssh://` path. It works on every paste path that pastes the clipboard through NeKode: `Ctrl+V` when NeKode handles it (setting on, or the normal buffer), `Ctrl+Shift+V`, and the terminal context menu `Paste`. A raw `Ctrl+V` forwarded to a full-screen program (setting off) is unchanged.
2. Text wins. When the clipboard holds non-empty text, the paste inserts the text exactly as today and uploads nothing. The image path runs only when the clipboard text is empty and the clipboard holds an `image/png` item.
3. Target. Main resolves the project from the terminal id through the same project lookup and launch resolver as `terminals:create`. The renderer supplies the terminal id and the PNG bytes only. It never supplies a host, a user, a port, a remote path or a file name. A terminal whose project is not an SSH project is rejected with `unsupported` and nothing is spawned.
4. Upload. Main runs one non-interactive SSH invocation with the SSH projects rules (`BatchMode=yes`, `RemoteCommand=none`, `ConnectTimeout=10`, no remote TTY, the per-call marker, the fixed `sh -c '<script>' nekode <args>` form). The PNG bytes go to the remote script on stdin. The remote file name is positional data, never script text. The upload invocation has a 120-second timeout instead of the 20-second script timeout, so a large image over a slow uplink can finish.
5. Remote location. The file is written as `$HOME/.cache/nekode/paste/<name>` with `umask 077`. Main generates `<name>` as `clip-<UTC yyyyMMdd-HHmmss>-<8 lowercase hex>.png`. The remote script prints the absolute path it wrote, and that path is the result.
6. Pasted text. On success the absolute remote path is pasted through the same xterm paste call as text (bracketed paste when the program enabled it). No CR is added and nothing is submitted.
7. Size. An image larger than 20 MiB is rejected before any SSH invocation. Main validates the size again at the IPC boundary.
8. Cleanup. Each upload first removes `clip-*.png` files older than 24 hours from the paste directory. Cleanup uses POSIX `find -mtime +0`, not `-maxdepth`. A cleanup failure does not fail the upload, and the upload result does not report cleanup.
9. Feedback. While the upload runs, the terminal shows a notice `Uploading image...`. On failure, including the size limit, it shows the typed error message for 8 seconds instead of the 2 seconds of the copy notice. A second image paste in the same terminal while an upload is in flight is ignored.
10. Privacy. The PNG bytes, the remote path and the raw ssh stderr are not written to logs. Errors reach the renderer only as the sanitized SSH projects messages or the messages below.

## Failure and edge behavior

- Empty clipboard, or a clipboard with neither text nor PNG: nothing is pasted and nothing is uploaded, as today.
- Clipboard read failure: nothing is pasted, as today for text.
- Image over 20 MiB: `validation`, "The image is too large to paste (limit 20 MiB)."
- Non-SSH project or unknown terminal id: `unsupported`, "Image paste is only available in SSH project terminals."
- Upload slower than 120 seconds: the SSH projects timeout error. A partially written remote file stays until cleanup.
- Connection, authentication, host key and timeout failures: the SSH projects typed errors. An authentication failure carries the existing message that asks for a key or agent, because the upload runs with `BatchMode=yes`.
- Remote directory creation or write failure (disk full, read-only home, missing `HOME`): `unknown`, "The image could not be saved on the SSH host." A partial file is removed.
- Missing marker (non-POSIX remote shell): the SSH projects POSIX-shell error.
- The terminal closes or the chat switches while the upload runs: the path is pasted only if the same terminal is still mounted. Otherwise the result is dropped and the remote file stays until cleanup.

## Verification sources

Acceptance criteria:

1. In an SSH project chat terminal with an image and no text in the clipboard, `Ctrl+V` produces a file under `~/.cache/nekode/paste/` on the remote host with the same bytes, and the terminal receives its absolute path without Enter.
2. With text in the clipboard, every paste path inserts the text and starts no SSH invocation.
3. In a local or WSL project, an image-only clipboard pastes nothing, as before this feature.
4. A host that requires a password shows the authentication message, and nothing is pasted.
5. An image over 20 MiB shows the size message, and no SSH invocation starts.

Tests that persist:

- SSH client: the upload argv uses the script form, passes the file name as a positional argument and the bytes on stdin, maps a missing marker and exit 255 as the existing calls do, and maps a non-zero script exit to the save error. Expected values come from this contract and the SSH projects Business rules.
- Fake SSH harness: the remote script, run by a local `sh`, writes the stdin bytes to `$HOME/.cache/nekode/paste/<name>` with mode 600, prints the absolute path after the marker, and removes a file older than 24 hours.
- Main service: the terminal id resolves through the launch resolver, non-SSH projects and unknown ids are `unsupported`, the size limit applies before any invocation, and the generated name matches the pattern.
- IPC: payload validation (string id, `ArrayBuffer` within the limit), sender guard, preload mapping and `AppApi` stub.
- Chat terminal: text wins, image-only clipboard in an SSH project calls the API and pastes the returned path, non-SSH project pastes nothing, an in-flight upload ignores a second paste, and a failure shows the notice.
- Real check: one `Ctrl+V` of a screenshot in an SSH project terminal of a running NeKode build, with the remote file checked on the host. When no SSH host is reachable from the test machine, the missing evidence is recorded.
