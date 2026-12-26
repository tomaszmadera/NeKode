# SSH session tile format

Status: Delivered (NEKODE-221). Default changed and `{project}` and `{app}` added on 2026-12-26 with the [session tile](../left-panel/spec.md#session-tile-and-groups).
Path: `docs/features/ssh-session-tile-format/spec.md`.

## Goal

The second line of an SSH session tile in the session view is configurable. The default shows the same line as other sessions: the `SSH` badge, the project and the app (for example `[SSH] blog | Claude`). A user who wants the machine, the account or the folder on the tile sets a template with placeholders.

## Related requirements

- User decision of 2026-12-08: a configurable template for the second line of SSH session tiles, placed in Settings > General > Session tiles. The field is prefilled with the default, has a placeholder legend and Restore default, and used the default `{destination}:{folder} {badge}`. The first line stays unchanged.
- User decision of 2026-12-26: the default takes the form of the prototype, `{badge} {project} | {app}`, and a template the user saved keeps working.
- [Session labels](../session-labels/spec.md) Behaviour 5 and [project environment clarity](../project-environment-clarity/spec.md) Behaviour 7 own the `SSH` badge and its tooltip. This feature moves the tile badge into the template and keeps its look and tooltip.
- [SSH projects](../ssh-projects/spec.md) own the `ssh://[user@]host[:port]/path` location the placeholders read.

## Scope

- One app-global template for the second line (meta line) of session tiles in the flat session view for projects whose environment is `ssh`.
- A settings field with a legend, validation and Restore default.
- Persistence in `app_state`.

## Non-goals

- The first tile line (label, progress, context).
- Local, WSL and malformed-path tiles: the [left-panel contract](../left-panel/spec.md#session-tile-and-groups) owns their second line.
- The project-tree `SSH` badge in left navigation, the non-flat tile, and per-project templates.
- Remote lookups: no placeholder runs a command or reads the remote host; `{cwd}` and `{cwdpath}` use what the shell already wrote to the terminal.

## Behaviour

1. A session tile in the flat view whose project resolves to `kind: 'ssh'` through `projectEnvironment` renders its second line from the effective SSH tile template. The first line is unchanged.
2. Placeholders, read from the parsed `SshTarget` and the stored path unless stated otherwise:
   - `{user}`: SSH user, empty when the location has no user.
   - `{host}`: host as `sshDestination` prints it (IPv6 in brackets).
   - `{port}`: port number, always shown (22 included).
   - `{destination}`: `[user@]host`, that is `sshDestination(target)`.
   - `{folder}`: last segment of the remote path.
   - `{path}`: full remote absolute path.
   - `{cwd}` and `{cwdpath}`: the working directory the shell reported, defined by [SSH session working directory](../ssh-session-cwd/spec.md) Invariant 7.
   - `{project}`: the project name.
   - `{app}`: the short agent name of the session, or `Terminal` without an agent.
   - `{badge}`: the existing `SSH` environment badge element, with its look and its `SSH: [user@]host[:port]` tooltip.
3. Text outside placeholders is rendered literally. Placeholders are case-sensitive and may repeat. `{badge}` may appear anywhere, any number of times, or not at all; without it the tile shows no SSH badge.
4. The default template is `{badge} {project} | {app}`. Missing or blank stored value means the default. The default renders with the tile's own layout: the `|` is the vertical rule, the app shortens before the project name, and a home project has a third line `~` ([left panel](../left-panel/spec.md#session-tile-and-groups) rules 5-7). Any other template, including a saved copy of the former default `{destination}:{cwd} {badge}`, renders its text and badge segments on one line and has no third line.
5. Settings > General has a "Session tiles" group with a single-line field "SSH tile second line", prefilled with the effective template, a legend listing every placeholder with a one-line description, and a "Restore default" button.
6. Saving happens with the Save button or Enter in the field, following the existing instruction editors. A valid value is persisted and tiles update without a restart. Restore default sets the field to the default and stores the empty value.
7. Leading and trailing whitespace of the rendered text is trimmed. Text truncates with an ellipsis within the navigation width; the badge stays readable, as session labels Behaviour 6 requires.
8. The template does not change the tile's accessible name and hover text, which the [left panel](../left-panel/spec.md#session-tile-and-groups) rule 9 owns; the rendered second line stays visible text only.

## Business rules

- Valid template: one line (no `\n` or `\r`), at most 200 characters after trimming, and every `{...}` token is one of the eleven placeholder names. A `{` or `}` that does not form a known placeholder is invalid.
- The template is app-global, not per project.
- Rendering is a pure function of the template, `SshTarget`, the stored path, the project and app names and the optional reported directory; it does not throw for any parsed target.

## Authorization

None. The value is a non-secret renderer preference written through the existing generic `state:set` IPC.

## Data / API

- New `APP_STATE_KEY.sshSessionTileTemplate = 'sessionTiles.sshTemplate'`. The stored value is the template text; empty or missing means the default.
- Shared pure module (renderer `lib`): template validation, parsing into text and badge segments, and default constant.
- The settings store gets `sshTileTemplate`, `sshTileTemplateError`, `setSshTileTemplate(next): string | null` and `resetSshTileTemplate()`, the same shape as the instruction settings.
- No IPC channel, migration or main-process change.

## Edge cases

- No user in the location: `{destination}` is `host`; `{user}@{host}` renders `@host`, which the user chose explicitly.
- IPv6 host: `{host}` and `{destination}` show it in brackets.
- Non-default port: `{destination}` excludes the port; the badge tooltip keeps `:port`.
- A template that renders to only whitespace shows an empty second line (the line keeps its height).
- Malformed `ssh://` path: the project is `malformed`, not `ssh`, and shows the second line of a local project.

## Errors

- Saving an invalid template writes nothing, keeps the previous effective value, and shows the validation message under the field (for example `Unknown placeholder {hostname}. Use {user}, {host}, {port}, {destination}, {folder}, {path}, {cwd}, {cwdpath}, {project}, {app} or {badge}.`).
- An invalid stored value (edited outside the app) renders tiles with the default and shows a warning under the field naming the problem, as the instruction settings do.
- A failed load or save reports through the existing settings error banner; the tiles keep the previous effective template. No silent fallback beyond the defined default.

## Acceptance criteria

- AC1: With no stored value, the tile of a Claude Code session in the project `blog` at `ssh://tomek@laptop/srv/blog` shows the `SSH` badge, `blog`, a vertical rule and `Claude` on its second line, and the badge tooltip is `SSH: tomek@laptop`.
- AC2: Setting `{user}@{host} {path}` and committing updates tiles to `tomek@laptop /home/tomek` without a badge, and the value survives an app restart.
- AC3: Each placeholder renders the documented value, including no user, IPv6 and non-default port.
- AC4: An unknown placeholder, an unpaired brace, a newline or over 200 characters is rejected with a message and nothing is stored.
- AC5: Restore default puts `{badge} {project} | {app}` in the field, stores the empty value, and tiles show the default.
- AC6: The template changes neither Local and WSL tiles nor the first line of any tile.
- AC7: The legend lists all eleven placeholders.

## Required tests

- Unit, template module: validation rules (AC4), rendering of each placeholder and edge case (AC3), badge segment placement, trimming. Expected results come from this spec.
- Store: hydrate missing, blank, valid and invalid stored values; set valid and invalid; reset writes empty; failed save restores the previous value.
- Renderer, `SessionTile`: default SSH second line and badge tooltip (AC1), custom template without badge (AC2), Local and WSL unchanged (AC6).
- Renderer, `AppSettings`: field, legend, validation message and Restore default (AC4, AC5, AC7).
- Reuse the existing `LeftNavigation` and `SessionTile` tests as regressions. Real-app check for AC1 and AC2 when an SSH project is available; otherwise report it as unverified.

## Relevant SDD / ADR

[SDD](../../architecture/sdd.md): renderer settings stored in `app_state` through existing typed IPC. No new ADR.
