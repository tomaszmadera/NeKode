// biome-ignore-all lint/suspicious/noTemplateCurlyInString: these strings are shell script text, where ${...} is shell parameter expansion

// Remote login-shell launch with working-directory reporting (spec
// ssh-session-cwd Invariants 1-3). The script runs as `sh -c '<script>'
// nekode <path>` on the remote host: it changes to the project directory,
// then starts the user's login shell with a hook that writes OSC 7 before
// every prompt. No file of the user is touched: bash and zsh get temporary
// init files under $TMPDIR that load the user's own startup files, fish gets
// an init command. Any other shell, or a failed mktemp, starts exactly as
// before.
//
// The script is one line (no newline), so a remote login shell of any family
// parses the quoted command word the same way. Lines written into init files
// are single-quoted printf arguments and therefore never contain `'`.

/** Exit status of a failed remote `cd`; see ssh-client SSH_CD_FAILED_EXIT. */
const CD_FAILED_EXIT = 111

/** Single-quotes a line that contains no `'` (checked, never escaped). */
function quoted(line: string): string {
  if (line.includes("'")) throw new Error(`init line must not contain a single quote: ${line}`)
  return `'${line}'`
}

/** `printf` of the given lines into `target`, as a shell command. */
function writeLines(lines: readonly string[], target: string): string {
  return `printf "%s\\n" ${lines.map(quoted).join(' ')} > ${target}`
}

/**
 * Bash init file, read by `bash --rcfile <file> -i`. It deletes itself first,
 * then reproduces login startup: /etc/profile and the first readable of the
 * three personal profiles, then prepends the hook to PROMPT_COMMAND. The hook
 * returns the status it found, so the user's own PROMPT_COMMAND entries still
 * see the last command's `$?`.
 */
export const BASH_INIT_LINES = [
  'rm -f -- "${BASH_SOURCE[0]}"',
  'if [ -r /etc/profile ]; then . /etc/profile; fi',
  'for __nekode_f in ~/.bash_profile ~/.bash_login ~/.profile; do if [ -r "$__nekode_f" ]; then . "$__nekode_f"; break; fi; done; unset __nekode_f',
  '__nekode_osc7() { local __nekode_s=$?; printf "\\033]7;file://%s%s\\007" "$HOSTNAME" "${PWD//\\%/%25}"; return "$__nekode_s"; }',
  'PROMPT_COMMAND="__nekode_osc7${PROMPT_COMMAND:+;$PROMPT_COMMAND}"',
] as const

const ZSH_STARTUP_FILES = ['.zshenv', '.zprofile', '.zshrc', '.zlogin'] as const

/** Sources the user's copy of one zsh startup file, keeping its ZDOTDIR change. */
function zshSourceUser(name: string): string[] {
  return [
    'ZDOTDIR="${NEKODE_USER_ZDOTDIR:-$HOME}"',
    `if [[ -r "$ZDOTDIR/${name}" ]]; then source "$ZDOTDIR/${name}"; fi`,
    'NEKODE_USER_ZDOTDIR="$ZDOTDIR"',
    'ZDOTDIR="$NEKODE_ZDOTDIR"',
  ]
}

/** Lines of each file in the temporary zsh ZDOTDIR. */
export const ZSH_INIT_FILES: Readonly<Record<(typeof ZSH_STARTUP_FILES)[number], string[]>> = {
  '.zshenv': zshSourceUser('.zshenv'),
  '.zprofile': zshSourceUser('.zprofile'),
  '.zshrc': [
    ...zshSourceUser('.zshrc'),
    '__nekode_osc7() { printf "\\033]7;file://%s%s\\007" "$HOST" "${PWD//\\%/%25}"; }',
    'autoload -Uz add-zsh-hook && add-zsh-hook precmd __nekode_osc7',
  ],
  '.zlogin': [
    ...zshSourceUser('.zlogin'),
    'rm -rf -- "$NEKODE_ZDOTDIR"',
    'if [[ "$NEKODE_USER_ZDOTDIR" == "$HOME" ]]; then unset ZDOTDIR; else ZDOTDIR="$NEKODE_USER_ZDOTDIR"; fi',
    'unset NEKODE_ZDOTDIR NEKODE_USER_ZDOTDIR',
  ],
}

/**
 * Fish init command. Inside the sh script it is a double-quoted word, so `$`
 * and the backslash are escaped for sh; fish then reads it in double quotes.
 */
export const FISH_INIT_COMMAND =
  'function __nekode_osc7 --on-event fish_prompt; printf \\"\\\\e]7;file://%s%s\\\\a\\" \\$hostname (string replace -a \\% \\%25 -- \\$PWD); end'

const TEMP = '"${TMPDIR:-/tmp}"'

const BASH_BRANCH = [
  `bash) if f=$(umask 077 && mktemp ${TEMP}/nekode-bash.XXXXXX); then`,
  `if ${writeLines(BASH_INIT_LINES, '"$f"')}; then exec "$SHELL" --rcfile "$f" -i; fi;`,
  'rm -f -- "$f";',
  'fi;;',
].join(' ')

const ZSH_BRANCH = [
  `zsh) if d=$(umask 077 && mktemp -d ${TEMP}/nekode-zsh.XXXXXX); then`,
  `if ${ZSH_STARTUP_FILES.map((name) => writeLines(ZSH_INIT_FILES[name], `"$d/${name}"`)).join(' && ')}; then`,
  'NEKODE_USER_ZDOTDIR="${ZDOTDIR:-$HOME}"; NEKODE_ZDOTDIR="$d"; ZDOTDIR="$d";',
  'export NEKODE_USER_ZDOTDIR NEKODE_ZDOTDIR ZDOTDIR;',
  'exec "$SHELL" -l;',
  'fi;',
  'rm -rf -- "$d";',
  'fi;;',
].join(' ')

const FISH_BRANCH = `fish) exec "$SHELL" -l -C "${FISH_INIT_COMMAND}";;`

/** The remote login shell form (spec ssh-projects Behaviour 6, ssh-session-cwd Invariant 1). */
export const LOGIN_SHELL_SCRIPT = [
  `cd "$1" || exit ${CD_FAILED_EXIT};`,
  'if test -z "$SHELL"; then exec /bin/sh -l; fi;',
  `case "\${SHELL##*/}" in ${BASH_BRANCH} ${ZSH_BRANCH} ${FISH_BRANCH} esac;`,
  'exec "$SHELL" -l',
].join(' ')
