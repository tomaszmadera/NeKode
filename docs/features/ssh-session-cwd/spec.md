# Session working directory (SSH, local and WSL)

Status: Draft.
Path: `docs/features/ssh-session-cwd/spec.md`.

## Goal

A chat terminal reports the directory its shell is in now, not only the project directory. Two surfaces use that report:

- The Projects list (`docs/features/left-panel/spec.md`, rule 30) resolves each session's Git worktree branch from its reported directory, across Local, WSL and SSH projects.
- An SSH session tile template with `{cwd}` or `{cwdpath}` displays the reported directory; since 2026-12-26 the default SSH template does not.

NeKode makes interactive chat shells report their directory with OSC 7 before every prompt, without changing any startup file of the user and without leaving temporary files behind after startup.

Related contracts: [SSH projects](../ssh-projects/spec.md) Behaviour 6 (terminal launch), [SSH session tile format](../ssh-session-tile-format/spec.md) (template, placeholders, default), [left panel](../left-panel/spec.md#session-tile-and-groups) (tile layout and project row rule 30), [project shell selection](../project-shell-selection/spec.md), [session titles](../session-titles/spec.md) Behaviour 6 (lifetime of terminal-reported state).

Out of scope:

- The directory an agent changes to inside its own tool calls. An agent session (launched without a shell) keeps the project directory, because the agent process runs there.
- Local projects using a `wsl:<distro>` shell choice (the Windows project path does not match Linux `/mnt/<drive>/...` paths in `branchOfFolder`).
- Bottom-panel terminals: they do not store or display a reported working directory, so shell integration is not injected into them.
- Polling the host, `/proc` reads, extra SSH or WSL connections, and title or prompt parsing.
- Shells other than PowerShell (`powershell`, `pwsh`), `cmd`, `bash`, `zsh` and `fish` (local) or `bash`, `zsh` and `fish` (WSL and SSH): they start exactly as today and report nothing.
- Persisting the directory across restarts.

## Invariants and contracts

1. SSH login-shell launch. The SSH login-shell launch keeps `cd "$1" || exit 111` first (SSH projects Behaviour 8). It then picks the shell by the basename of `$SHELL`:
   - `bash`: writes a temporary init file and runs `exec "$SHELL" --rcfile <file> -i`. The file deletes itself first, reproduces bash login startup (`/etc/profile` when readable, then the first readable of `~/.bash_profile`, `~/.bash_login`, `~/.profile`), and installs the hook.
   - `zsh`: writes a temporary `ZDOTDIR` with `.zshenv`, `.zprofile`, `.zshrc` and `.zlogin`. Each sources the same file from the user's original `ZDOTDIR` (default `$HOME`) with `ZDOTDIR` set to that directory during the source, and keeps any `ZDOTDIR` change the user's file makes. `.zshrc` installs the hook after the user's `.zshrc`; `.zlogin` restores the user's `ZDOTDIR` and deletes the temporary directory. The shell runs as `exec "$SHELL" -l`.
   - `fish` (3.0 or newer): runs `exec "$SHELL" -l -C "<hook>"` and writes no file.
   - Any other value, an empty `$SHELL`, or a failed `mktemp`: the launch is exactly today's (`exec "$SHELL" -l`, or `exec /bin/sh -l`).
2. Local chat-shell launch. Interactive chat terminals for Local projects (not agent launches and not bottom-panel tabs) inject OSC 7 reporting by the shell executable basename when only standard interactive/login flags are present:
   - `powershell` / `pwsh`: appends `-NoExit -Command <init>` to the shell arguments and writes no file. Because `$PROFILE` runs before `-Command`, the init command captures the existing `$function:prompt` and wraps it in `function global:prompt`: it invokes the original prompt first (preserving `$?` and `$global:LASTEXITCODE`), emits OSC 7 via `[Console]::Write` when the current location provider is `FileSystem`, restores `$global:LASTEXITCODE`, and returns the original prompt output. It does not pass `-NoProfile` and does not alter `ExecutionPolicy`.
   - `cmd`: sets `PROMPT` in the PTY environment to `$E]7;file://<host>/$P$E\` prepended to any existing `PROMPT` value (default `$P$G`), using the ST terminator (`ESC \`), without `/K` and without temporary files.
   - `bash`: writes an owner-only temporary init file in the OS temp directory. For a login launch, `bash --posix -i` reads it through `ENV`. The init file restores `ENV`, leaves POSIX mode, and loads `/etc/profile` and the first readable user login profile. For a non-login launch, `bash --rcfile <file> -i` loads the init file after any system bashrc that Bash reads automatically. The init file then loads `~/.bashrc`. In either case the file deletes itself and installs the hook. On Windows (Git Bash / MSYS2 / Cygwin), the hook reads the Windows path via `pwd -W` or, if that fails, `cygpath -m -- "$PWD"` and emits `/<drive>:/...`.
   - `zsh`: writes an owner-only temporary `ZDOTDIR` in the OS temp directory with `.zshenv`, `.zprofile`, `.zshrc` and `.zlogin` (same forwarding rules as Invariant 1) and passes `NEKODE_USER_ZDOTDIR`, `NEKODE_ZDOTDIR` and `ZDOTDIR` in the PTY environment. Login launches (`-l`) restore `ZDOTDIR` and delete the temporary directory in `.zlogin`; non-login launches do so at the end of `.zshrc`.
   - `fish`: appends `-C <hook>` to the shell arguments and writes no file.
   - Any other shell, unexpected arguments (such as `-Command` or `-c`), or a failure creating temporary files: the launch is exactly today's `{ file, args }` and `env`.
3. WSL chat-shell launch. Interactive chat terminals for WSL projects (`\\wsl$\<distro>\...`, not agent launches and not bottom-panel tabs) keep `--distribution <distro> --cd <linuxPath>` and inject OSC 7 reporting inside the distribution:
   - Distribution default shell (`wsl.exe` with no args): runs `--exec /bin/sh -c <script> nekode`, which resolves `$SHELL`. Bash uses the login startup sequence in Invariant 2. Zsh and fish use the login integration in Invariant 1. The script runs `exec "$SHELL" -l` (or `exec /bin/sh -l`) for any other shell or a failed `mktemp`.
   - Explicit Linux shell with no args whose basename is `bash`, `zsh` or `fish`: keeps `--exec bash -lc <script> bash <shellPath>` to load the Bash login environment. The script applies the non-login integration in Invariant 2 to the selected shell and runs `exec "$1"` if temporary-file preparation fails.
   - Any other Linux shell or any command with arguments: the launch is exactly today's (`--exec bash -lc 'exec "$@"' bash <file> <...args>`).
4. No user file on the local host, WSL distribution or remote host is created, changed or deleted. Temporary files live under `${TMPDIR:-/tmp}` (POSIX/WSL/SSH) or the OS temp directory (local) and are created owner-only.
5. Hook and URI format. Before every prompt the shell writes `ESC ] 7 ; file://<host><path> BEL` (or `ST` for `cmd`), where `<host>` is the host name and `<path>` is the absolute directory path with every `%` written as `%25` (except `cmd`, which emits raw `$P`). For Windows drive paths, `<path>` uses RFC 8089 form `/<Drive>:/...` with forward slashes (PowerShell and Git Bash) or `/<Drive>:\...` (`cmd`). Bash uses `PROMPT_COMMAND` (prepended, user entries kept; the hook returns the `$?` it found), zsh uses `add-zsh-hook precmd`, fish uses `--on-event fish_prompt`, PowerShell wraps `$function:prompt`, and `cmd` uses `PROMPT`. The hook prints nothing visible.
6. Agent launches (SSH `cd "$1"; shift; exec "$@"`, WSL agent wrapper, and local agent profiles) are unchanged.
7. Renderer parsing. A chat terminal registers an OSC 7 handler. A report is accepted when it starts with `file://`, the path part decodes with `decodeURIComponent`, and the result is an absolute path of at most 4096 characters without C0 control characters or DEL. Both standard `file://<host>/<path>` (including `file://<host>/C:/...` and `file:///C:/...`) and hostless Windows drive form `file://C:/...` (normalized to `/C:/...`) are accepted. The host is ignored. A rejected report changes nothing.
8. Lifetime. The accepted directory is renderer memory per chat, like the terminal title (session titles Behaviour 6): cleared when the chat closes, exits, or its terminal view is replaced or evicted; never persisted. Bottom-panel terminals do not store it.
9. Placeholders added to the SSH tile template:
   - `{cwd}`: the reported directory shown against the project: the project folder (`{folder}`) when it equals the project path; `{folder}/<rest>` when it is inside the project path; the full reported path otherwise. Without a report it equals `{folder}`. A trailing `/` of the report is ignored for the comparison.
   - `{cwdpath}`: the full reported path; without a report, the project path (`{path}`).
   Path comparison is segment-wise, so `/home/tomekx` is not inside `/home/tomek`. The project path is canonical (SSH projects: absolute, never `/`, no trailing slash).
10. The default SSH template is `{badge} {project} | {app}` (user decision of 2026-12-26) and shows no directory. The former default `{destination}:{cwd} {badge}` still works as a saved template; with no report it renders as `{destination}:{folder} {badge}`. `{folder}` and `{path}` keep their meaning.
11. When the SSH template uses `{cwd}` or `{cwdpath}` and a report exists, the tile's text segments carry a hover title with the full reported path. The tile's accessible name is unchanged.
12. Template rendering stays a pure function of the template, the SSH target, the stored path and the optional reported directory.

## Failure and edge behavior

- `mktemp` or writing the init files fails (SSH, WSL or local): the shell starts as today; the session works in the project directory for branch display and SSH tiles.
- The user's startup file fails or exits: behavior is the same as in a plain shell, except that the Bash login integration sources the profiles from a non-login shell (`logout` refuses and Bash does not run `~/.bash_logout`).
- The user's startup files replace the shell (`exec tmux`, `exec fish`): the hook is never installed; the zsh temporary directory may remain under the temp directory. No error is shown.
- `/etc/zshenv` sets `ZDOTDIR`: zsh reads the user's files directly, no hook is installed, the temporary directory remains under the temp directory and `NEKODE_ZDOTDIR`/`NEKODE_USER_ZDOTDIR` stay in the environment. NeKode does not sweep old temporary directories, because one may belong to a session that is still starting.
- A user `.zshenv` that sets `ZDOTDIR` without `export`: after startup `ZDOTDIR` is exported, so child processes inherit it.
- Bash: the hook keeps `$?` but not `PIPESTATUS` for later `PROMPT_COMMAND` entries.
- PowerShell: a non-FileSystem provider (such as `HKLM:\` or `Env:\`) skips OSC 7 emission and keeps the last accepted directory. A user `$PROFILE` that sets `Set-StrictMode -Version Latest` does not fail in the wrapper.
- `cmd.exe`: `$P` cannot percent-encode `%`, so a directory name containing a literal `%` followed by invalid hex is rejected by the OSC 7 parser and the session keeps its last accepted directory. A user `AutoRun` registry script that overwrites `PROMPT` takes precedence.
- A directory name containing ESC or BEL ends the sequence early; the report is rejected or truncated by the terminal parser and the session keeps the last accepted value.
- A malformed percent sequence (`%zz`): the report is rejected.
- A program other than the hook sends OSC 7 (for example vte.sh or a nested SSH): it is accepted under rule 7, so the tile can show a directory on another host.
- The user runs `cd` and starts an agent: the last report before the agent starts stays active while the agent runs.

## Verification sources

Acceptance criteria:

- AC1: A new chat session in a Local project with PowerShell (`powershell` or `pwsh`), `cmd`, `bash`, `zsh` or `fish` reports its directory via OSC 7 before every prompt.
- AC2: A new chat session in a WSL project with `bash`, `zsh` or `fish` (whether distribution default or explicitly selected) reports its directory via OSC 7 before every prompt.
- AC3: User startup files (`$PROFILE`, bash/zsh/fish profiles, `PROMPT`) run as before, none of them is modified, and temporary files are removed after startup.
- AC4: Any other shell, agent launch, bottom-panel tab, or failed temporary-file preparation starts the session unchanged.
- AC5: After changing to a Git worktree on a non-main branch in a Local or WSL session, the Projects list shows that branch.
- AC6: OSC 7 parsing accepts POSIX paths and Windows drive paths (`file://<host>/C:/...`, `file:///C:/...`, `file://<host>/C:\...`, `file://C:/...`) and rejects non-`file://`, relative, too long, control-char and malformed-percent reports (rule 7).
- AC7: Existing SSH session CWD behavior (`{cwd}`, `{cwdpath}`, SSH login-shell hook, chat clear on close/exit/evict) remains unchanged.

Tests (expected results come from this spec):

- Unit, `osc7-cwd`: POSIX and Windows drive `file://` URI forms and rejection cases (AC6).
- Unit, `local-shell-integration`: command/env preparation for PowerShell 5/7, `cmd`, `bash` (login/non-login, Windows/POSIX), `zsh` (login/non-login), `fish`, unsupported shells, unexpected args, and temp-dir failure fallback (AC1, AC3, AC4).
- Unit, `wsl` and `terminal-service`: WSL default and explicit `bash`/`zsh`/`fish` shell integration, unchanged other shells, unchanged agent launches and bottom-panel tabs (AC2, AC4).
- Real shell integration tests (skipped when a shell is absent on the host): PowerShell (`powershell.exe` / `pwsh.exe` preserving custom `$function:prompt`, `$?`, `$LASTEXITCODE`, StrictMode), Git Bash (`bash.exe` with `pwd -W`, profile sourcing, temp file cleanup), `cmd.exe` (`PROMPT` emitting OSC 7 with ST), and WSL (`wsl.exe` when available) (AC1, AC2, AC3).
- Renderer / shared: `parseOsc7Cwd` + `branchOfFolder` integration and `LeftNavigation` showing a non-main worktree branch for a Local/WSL session that reported its worktree folder (AC5).
- Existing SSH regressions: `ssh-shell-integration`, `ssh-tile-template`, `ChatTerminal`, `SessionTile`, `useChatStore` (AC7).

No new ADR; the change extends the existing OSC 7 shell integration and main/renderer split.
