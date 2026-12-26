# SSH session working directory

Status: Draft.
Path: `docs/features/ssh-session-cwd/spec.md`.

## Goal

The second line of an SSH session tile can show the directory the remote shell is in now, not only the project directory, so the user can tell sessions apart by directory. A template with `{cwd}` or `{cwdpath}` shows it; since 2026-12-26 the default template does not. NeKode makes the remote login shell report its directory with OSC 7 for the life of the session, without changing any file of the user on the remote host. The renderer reads the report and the SSH tile template gains two placeholders.

Related contracts: [SSH projects](../ssh-projects/spec.md) Behaviour 6 (terminal launch), [SSH session tile format](../ssh-session-tile-format/spec.md) (template, placeholders, default), [left panel](../left-panel/spec.md#session-tile-and-groups) (tile layout), [session titles](../session-titles/spec.md) Behaviour 6 (lifetime of terminal-reported state).

Out of scope:

- Local and WSL projects: their tiles have no template. The renderer accepts OSC 7 from any terminal, but only SSH tiles display it.
- The directory an agent changes to inside its own tool calls. An agent session (launched without a shell) keeps the project directory, because the agent process runs there.
- Polling the remote host, `/proc` reads, extra SSH connections, and title or prompt parsing.
- Shells other than bash, zsh and fish: they start exactly as today and report nothing.
- Persisting the directory across restarts.

## Invariants and contracts

1. Shell launch. The SSH login-shell launch keeps `cd "$1" || exit 111` first (SSH projects Behaviour 8). It then picks the shell by the basename of `$SHELL`:
   - `bash`: writes a temporary init file and runs `exec "$SHELL" --rcfile <file> -i`. The file reproduces bash login startup: it sources `/etc/profile` when readable, then the first readable of `~/.bash_profile`, `~/.bash_login`, `~/.profile`, then installs the hook and deletes itself.
   - `zsh`: writes a temporary `ZDOTDIR` with `.zshenv`, `.zprofile`, `.zshrc` and `.zlogin`. Each sources the same file from the user's original `ZDOTDIR` (default `$HOME`) with `ZDOTDIR` set to that directory during the source, and keeps any `ZDOTDIR` change the user's file makes. `.zshrc` installs the hook after the user's `.zshrc`; `.zlogin` restores the user's `ZDOTDIR` and deletes the temporary directory. The shell runs as `exec "$SHELL" -l`.
   - `fish` (3.0 or newer): runs `exec "$SHELL" -l -C "<hook>"` and writes no file.
   - Any other value, an empty `$SHELL`, or a failed `mktemp`: the launch is exactly today's (`exec "$SHELL" -l`, or `exec /bin/sh -l`).
2. No user file on the remote host is created, changed or deleted. Temporary files live under `${TMPDIR:-/tmp}` and are created with `mktemp`, owner-only.
3. Hook. Before every prompt the shell writes `ESC ] 7 ; file://<host><path> BEL`, where `<host>` is the shell's host name and `<path>` is `$PWD` with every `%` written as `%25`. Bash uses `PROMPT_COMMAND` (prepended, user entries kept; the hook returns the `$?` it found, so later entries still see it), zsh a `precmd` hook through `add-zsh-hook`, fish a `fish_prompt` event function. The hook prints nothing visible.
4. Agent launch (SSH projects agent form `cd "$1"; shift; exec "$@"`) is unchanged.
5. Renderer parsing. A chat terminal registers an OSC 7 handler. A report is accepted when it starts with `file://`, the part after the host (up to the first `/`) decodes with `decodeURIComponent`, and the result is an absolute path of at most 4096 characters without C0 control characters or DEL. The host is ignored. A rejected report changes nothing.
6. Lifetime. The accepted directory is renderer memory per chat, like the terminal title (session titles Behaviour 6): cleared when the chat closes, exits, or its terminal view is replaced or evicted; never persisted. Bottom-panel terminals do not store it.
7. Placeholders added to the SSH tile template:
   - `{cwd}`: the reported directory shown against the project: the project folder (`{folder}`) when it equals the project path; `{folder}/<rest>` when it is inside the project path; the full reported path otherwise. Without a report it equals `{folder}`. A trailing `/` of the report is ignored for the comparison.
   - `{cwdpath}`: the full reported path; without a report, the project path (`{path}`).
   Path comparison is segment-wise, so `/home/tomekx` is not inside `/home/tomek`. The project path is canonical (SSH projects: absolute, never `/`, no trailing slash).
8. The default template is `{badge} {project} | {app}` (user decision of 2026-12-26) and shows no directory. The former default `{destination}:{cwd} {badge}` still works as a saved template; with no report it renders as `{destination}:{folder} {badge}`. `{folder}` and `{path}` keep their meaning.
9. When the template uses `{cwd}` or `{cwdpath}` and a report exists, the tile's text segments carry a hover title with the full reported path. The tile's accessible name is unchanged.
10. Template rendering stays a pure function of the template, the SSH target, the stored path and the optional reported directory.

## Failure and edge behavior

- `mktemp` or writing the init files fails: the shell starts as today; the tile shows the project directory.
- The user's startup file fails or exits: behavior is the same as in a plain login shell, except that bash is not a login shell (`logout` refuses, `~/.bash_logout` is not run). This is the accepted cost of `--rcfile`.
- The user's startup files replace the shell (`exec tmux`, `exec fish`): the hook is never installed; the zsh temporary directory may remain under `$TMPDIR`. No error is shown.
- `/etc/zshenv` sets `ZDOTDIR`: zsh reads the user's files directly, no hook is installed, the temporary directory remains under `$TMPDIR` and `NEKODE_ZDOTDIR`/`NEKODE_USER_ZDOTDIR` stay in the environment. NeKode does not sweep old temporary directories, because one may belong to a session that is still starting.
- A user `.zshenv` that sets `ZDOTDIR` without `export`: after startup `ZDOTDIR` is exported, so child processes inherit it.
- Bash: the hook keeps `$?` but not `PIPESTATUS` for later `PROMPT_COMMAND` entries.
- A directory name containing ESC or BEL ends the sequence early; the report is rejected or truncated by the terminal parser and the tile keeps the last accepted value.
- A malformed percent sequence (`%zz`): the report is rejected.
- A program other than the hook sends OSC 7 (for example vte.sh or a nested SSH): it is accepted under rule 5, so the tile can show a directory on another host.
- The user runs `cd` and starts an agent: the last report before the agent starts stays on the tile while the agent runs.

## Verification sources

Acceptance criteria:

- AC1: For an SSH project `ssh://tomek@laptop/home/tomek` with the saved template `{destination}:{cwd} {badge}`, a new shell session shows `tomek@laptop:tomek`; after `cd Workspace/NeKode` it shows `tomek@laptop:tomek/Workspace/NeKode`; after `cd /srv` it shows `tomek@laptop:/srv`.
- AC2: The remote launch for bash, zsh and fish sources the same user startup files as a login shell and installs the hook; another `$SHELL` gets today's command.
- AC3: After the session started, no file under `$HOME` changed and the bash init file and zsh temporary directory no longer exist.
- AC4: OSC 7 parsing accepts encoded and plain absolute paths and rejects non-`file://`, relative, too long and malformed-percent reports (rule 5).
- AC5: `{cwd}` and `{cwdpath}` render every case of rule 7, including a sibling prefix and a trailing slash; the settings legend lists both.
- AC6: Closing, exiting or evicting a chat clears its directory; an agent session and Local and WSL tiles are unchanged.

Tests (expected results come from this spec):

- Unit, `ssh-tile-template`: `{cwd}` and `{cwdpath}` cases, default template, validation list (AC5).
- Unit, new OSC 7 parser module (AC4).
- Main, `ssh-client`: launch script shape per shell and the unchanged agent form (AC2).
- Fake SSH harness with real `bash` and `zsh` when present on the test machine, using a temporary `HOME`: startup files are sourced in login order, the first prompt emits the OSC 7 sequence, temporary files are gone, `HOME` is unchanged (AC2, AC3). Fish runs when installed, otherwise the test reports it skipped.
- Renderer: `ChatTerminal` reports OSC 7 to its host and clears on dispose; `SessionTile` renders the reported directory and its hover title; `AppSettings` legend (AC5, AC6).
- Real app against an SSH host: AC1, when one is available; otherwise reported as unverified.

No new ADR; the change follows the SDD renderer/main split and the existing OSC handling.
