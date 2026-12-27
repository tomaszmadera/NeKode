# Action bar layout

Status: Specified (NEKODE-239).
Path: `docs/features/action-bar-layout/spec.md`.

## Goal

The user can change the order, grouping and visibility of the built-in buttons in the project action row, and where the configurable actions sit, with one layout template in Settings. Without a stored template the row looks exactly as it does today.

## Related requirements

- User decision of 2026-12-12 (NEKODE-239): a settings configurator for the action row layout, a template with variables for the built-in buttons, the current layout as the default.
- User decisions of 2026-12-12 on the open questions of NEKODE-239: the template is app-global; configurable actions are one `{actions}` variable; whitespace separates groups and `|` joins buttons inside a group.
- [Center layout, tabs and actions](../center-layout-tabs-actions/spec.md) Behaviour 9 owns today's row order. This feature makes that order the default of a configurable layout; every other rule of Behaviour 9 stays.
- [Window screenshot and terminal clipboard](../window-screenshot-terminal-clipboard/spec.md) Behaviour 4 owns the `Copy | Paste` group, its icon-only look and its Kanban suppression.
- [Action groups](../action-groups/spec.md) owns how configurable actions render inside `{actions}`.
- [SSH session tile format](../ssh-session-tile-format/spec.md) is the precedent for a template setting: one-line field, legend, Save or Enter, Restore default, validation and stored-value warning.

## Scope

- One app-global layout template for the action row of the chat view (every center tab except the Kanban tab).
- Placeholders for the built-in buttons, for the configurable actions and for a spacer.
- A settings field with a legend, validation and Restore default.
- Persistence in `app_state`.

## Non-goals

- The Kanban view's action row: the template does not apply to it. Its own controls stay in place at every width; Behaviour 9 and 11 apply to its configurable actions.
- Markdown `Code | Preview`: it stays at the right end of the row.
- Separate placement of task progress and the `.nekode/actions.json` error alert: they travel with `{actions}` (Behaviour 6).
- Per-project templates, literal text or custom labels in the row, and per-action placement of configurable actions (their order stays the configured order from action-groups).
- The behaviour of any button: what it sends, when it is disabled, its context menu, its icon and accessible name.

## Behaviour

1. Outside the Kanban view, the action row renders the built-in buttons and the configurable actions from the effective layout template. The Kanban view has its own row.
2. Placeholders (case-sensitive):
   - `{newChat}`: the New session button, with its context menu of agent profiles.
   - `{handoff}`, `{resume}`, `{stop}`, `{continue}`: the labelled fixed buttons.
   - `{copy}`, `{paste}`: the icon-only fixed buttons.
   - `{actions}`: every visible configurable action and action group, in their configured order.
   - `{spacer}`: flexible empty space; entries after it are pushed towards the right edge.
3. Grouping: whitespace separates groups; `|` joins placeholders into one group, and whitespace around `|` is ignored. A group of built-in buttons renders as one button group with the 1px hairline between its buttons, as today. `{actions}` and `{spacer}` stand alone in their group.
4. The default template is `{newChat} {handoff}|{resume} {stop}|{continue} {copy}|{paste} {spacer} {actions}`. It renders the same row as before this feature. Missing or blank stored value means the default.
5. A built-in placeholder that the template omits hides that button. Omitting `{actions}` hides every configurable action and the group triggers.
6. Task progress and the `.nekode/actions.json` error alert render directly before the configurable actions where `{actions}` stands, in today's order. Without `{actions}` they render at the right edge. Markdown `Code | Preview` always sits at the right end of the row, after every template entry. For a file tab the same place holds `Wrap` and then the view switch `Code | Preview | Changes`, each part only when it applies (`docs/features/project-files-view/spec.md` Behaviours 26 and 30). Nothing that reports state or errors is hidden by the template.
7. Settings > General has an "Action bar" group with a single-line field "Action bar layout", prefilled with the effective template, a legend listing every placeholder plus the space and `|` syntax with a one-line description each, and a "Restore default" button.
8. Saving works with the Save button or Enter in the field, as the SSH tile template does. A valid value is stored and the row updates without a restart. Restore default puts the default in the field and stores the empty value.

9. When the row is narrower than 576 px, also in a wide window with open side panels, one `More actions` button replaces the configurable actions and the `{copy}` and `{paste}` buttons (`project-actions-bar.narrow`). It stands where `{actions}` stands. Its menu lists Copy and Paste first, only those the template has, then the actions in configured order, with each group under its name. Items have the same states, reasons, confirmation and copy-command menu as in the row. Without `{actions}` the button stands at the right end and lists only Copy and Paste; with nothing to list it is not rendered. The other built-in buttons, task progress, the alert and `Code | Preview` stay in the row. In the Kanban view the menu lists only the configurable actions.
10. `More actions` carries the same marks and name additions as a group trigger, for every action in its menu (`project-actions-bar.more-state`, action-groups Behaviour 9).
11. When the row does not fit in one line it wraps instead of scrolling sideways. The task progress button shortens first: its bars get narrower, then disappear; the `3/7` label always stays. The row uses the longest version that gives the fewest lines (`project-actions-bar.fit`; NeKode's button has no step name and no task number to drop).
12. An action or group name longer than its room ends with an ellipsis. A name over 24 characters is shown in full in the tooltip, before the command and the run details (`project-actions-bar.overflow`).
13. Opening `More actions` keeps the terminal selection, so Copy from the menu copies it. When the width change hides the focused button, focus moves to `More actions`, and back to the first action when the row widens.

Rules named `project-actions-bar` come from the designs prototype `nekode`, section `project-actions-bar` (NEKODE-273).

## Business rules

- Valid template: one line (no `\n` or `\r`), at most 200 characters after trimming, at least one placeholder, and only placeholders, whitespace and `|`.
- Every `{...}` token is one of the nine placeholder names. Any other text, a `{` or `}` outside a known placeholder, an empty `|` side (leading, trailing or `||`), or `{actions}` or `{spacer}` joined by `|` is invalid.
- Each placeholder appears at most once.
- The template is app-global, not per project.
- Validation is a pure function of the template text and never throws; it returns either the ordered groups or one validation message. Rendering receives only an effective template that already passed validation; an invalid one there is a programming error, not a fallback case.

## Authorization

None. The value is a non-secret renderer preference written through the existing generic `state:set` IPC.

## Data / API

- New `APP_STATE_KEY.actionBarLayout = 'actionBar.layout'`. The stored value is the template text; empty or missing means the default.
- Shared pure renderer module in `lib`: the placeholder list, the default constant, validation and parsing into ordered groups.
- The settings store gets `actionBarLayout`, `actionBarLayoutError`, `setActionBarLayout(next): string | null` and `resetActionBarLayout()`, the same shape as the SSH tile template.
- `ActionBar` receives the parsed layout; no IPC channel, migration or main-process change.

## Edge cases

- Only `{actions}`: the row shows task progress, the alert and the configurable actions, left-aligned, and Markdown `Code | Preview` at the right, no built-in buttons.
- No `{spacer}`: every entry is left-aligned; Markdown `Code | Preview` (and, without `{actions}`, task progress and the alert) stays at the right.
- `{spacer}` first: every entry sits to the right, before Markdown `Code | Preview`.
- No configurable actions visible: `{actions}` renders nothing and leaves no empty gap.
- A group with one built-in button renders as a single button group without a hairline.

## Errors

- Saving an invalid template writes nothing, keeps the previous effective value, and shows the validation message under the field (for example `Unknown placeholder {new}. Use {newChat}, {handoff}, {resume}, {stop}, {continue}, {copy}, {paste}, {actions} or {spacer}.`, or `{stop} appears more than once.`).
- An invalid stored value (edited outside the app) renders the row with the default and shows a warning under the field naming the problem, as the SSH tile template does.
- A failed load or save reports through the existing settings error banner; the row keeps the previous effective layout. No silent fallback beyond the defined default.

## Acceptance criteria

- AC1: With no stored value, the chat-view row shows New session, `Handoff | Resume`, `Stop | Continue`, `Copy | Paste`, then task progress, the actions-file alert and the configurable actions on the right, then Markdown `Code | Preview`, matching today's order and groups.
- AC2: Saving `{stop}|{continue} {actions} {spacer} {newChat}` shows `Stop | Continue` first, the configurable actions next, New session at the right before Markdown `Code | Preview`, no Handoff, Resume, Copy or Paste, and the value survives an app restart.
- AC3: Each built-in placeholder renders its button with unchanged behaviour, disabled state, accessible name and tooltip.
- AC4: An unknown placeholder, literal text, an unpaired brace, an empty `|` side, a joined `{actions}` or `{spacer}`, a duplicate placeholder, a newline, a template without placeholders, or over 200 characters is rejected with a message and nothing is stored.
- AC5: Restore default puts the default template in the field, stores the empty value, and the row shows the default layout.
- AC6: The Kanban view row is the same for every template.
- AC7: The legend lists all nine placeholders and the space and `|` syntax.
- AC8: At 575 px the default row shows `More actions` with Copy, Paste and every configurable action; at 576 px it shows them as buttons. The same holds when side panels, not the window, make the row narrow.
- AC9: A template without `{copy}` has no Copy in the menu; a template without `{actions}` has no configurable actions in it.
- AC10: A row that does not fit has no horizontal scrollbar and hides no button; the progress bars shorten before a second line appears.

## Required tests

- Unit, layout module: validation rules (AC4), parsing of the default and of grouped, ungrouped and spacer templates, whitespace around `|`. Expected results come from this spec.
- Store: hydrate missing, blank, valid and invalid stored values; set valid and invalid; reset writes empty; failed save restores the previous value.
- Renderer, `ActionBar`: default order and groups (AC1), a custom layout with hidden and reordered buttons (AC2), `{actions}` omitted with task progress and the alert kept at the right, `{spacer}` placement (Behaviour 6), Kanban unchanged (AC6). The existing `ActionBar` tests stay as regressions for AC3.
- Renderer, `AppSettings`: field, legend, validation message and Restore default (AC4, AC5, AC7).
- Renderer, `ActionBar`: `More actions` threshold, contents per template, marks, focus moves and Kanban (AC8, AC9); the choice of the progress version from given heights (AC10); tooltip and ellipsis (Behaviour 12).
- Real-app check of AC1, AC2, AC8 and AC10 in the running app.

## Relevant SDD / ADR

[SDD](../../architecture/sdd.md): renderer settings stored in `app_state` through existing typed IPC. No new ADR.
