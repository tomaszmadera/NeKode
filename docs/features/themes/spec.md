# Themes

Status: Delivered (theme registry, token files, the NeKode Midnight theme, the hidden NeKode Flat and NeKode Float themes, and the semantic hook contract for theme structure overrides).
Path: `docs/features/themes/spec.md`.

## Goal

Let the user pick a visual theme for the NeKode window, and let a theme restyle shell elements without depending on test ids, Tailwind class combinations, or DOM position, so component changes cannot silently break a theme.

## Related requirements

- Theme selection and persistence: `docs/references/NeKode-Design-System.md` (section 3, implementation status) and `docs/UX-UI.md` (App Settings).
- User decision 2026-10-21: remove the NeKode Float theme and keep NeKode Float v2.
- User decisions 2026-10-21 for the NeKode Float v2 cleanup: the WSL directory list and the bottom panel tab bar get their normal opaque background back; the Kanban tab icon gets the pink glow the theme always declared.
- User decision 2026-10-22: rename NeKode Float v2 to NeKode Float (id `nekode-float-v2` becomes `nekode-float`) and make it the default theme.
- User decision 2026-10-22: rename the NeKode Flat id `default` to `nekode-flat`, so the id no longer suggests the default theme. `themes/default.css` keeps its name as the base token file.
- User decisions 2026-12-26: add NeKode Midnight (the theme "Midnight" of the `nekode` prototype in the designs studio) and make it the default; hide NeKode Flat and NeKode Float but keep their files; keep the theme picker and the quick switcher visible with one theme, so the user knows that NeKode supports themes.

## Scope

- Theme membership, labels and layout variant (registry).
- Token override files per theme.
- How a theme file may target shell elements beyond tokens (theme hooks).
- The NeKode Float structure overrides and the Midnight shell and settings alignment, expressed through theme hooks.

## Non-goals

- Prototype layout and behaviour outside the Midnight renderer alignment in Behaviour 11.
- The system fonts of the prototype: NeKode keeps Recursive.
- Palette changes of NeKode Flat and NeKode Float.
- Light themes, per-project themes, or user-authored themes.
- Changing NeKode Flat (`nekode-flat`) visuals.
- Theming Monaco.

## Behaviour

1. The registry `src/renderer/src/lib/theme.ts` (`THEMES`) is the only source of theme membership. It lists exactly `nekode-midnight` ("NeKode Midnight", floating layout), `nekode-flat` ("NeKode Flat", attached layout, hidden) and `nekode-float` ("NeKode Float", floating layout, hidden). `DEFAULT_THEME_ID` is `nekode-midnight`. A hidden theme keeps its file and import, but it is not offered and never renders; `THEME_IDS` holds only the visible themes.
2. Every registry id has exactly one file `src/renderer/src/themes/<id>.css` and exactly one `@import` in `src/renderer/src/theme.css`, and every theme file and import has a registry id. The exception is `BASE_THEME_ID` (`nekode-flat`), whose file is the base token file `themes/default.css`.
3. Each override theme declares every token name that `themes/default.css` declares.
4. The active theme is `data-theme="<id>"` on the document root, stored in `localStorage` under `nekode.theme.v1`. A stored `nekode-float-v2` (the id before the 2026-10-22 rename) stands for `nekode-float`, and a stored `default` (the NeKode Flat id before the 2026-10-22 rename) for `nekode-flat`. The id of a hidden theme, old or new, resolves to `DEFAULT_THEME_ID` and stays in storage until the user picks another theme, so the choice works again when the theme is shown. A missing or unknown stored id resolves to `DEFAULT_THEME_ID`; so does a storage read failure.
5. The Theme list in App Settings always shows every visible theme and stays enabled, also with one theme. The quick theme switcher in the status bar cycles through the visible ids in registry order. With one visible theme it names that theme, its tooltip says that there are no other themes yet, and a click changes and saves nothing.
6. Theme hooks: a theme file targets a shell element beyond tokens only through
   - a semantic class with the `nk-` prefix that the owning component renders for that purpose, or
   - an existing semantic class or state attribute of that component (for example `nk-tab-active`, `status-bar-section`, `data-selected`, `data-status`, `data-fixed-action`).

   A theme selector must not use `data-testid`, a combination of Tailwind utility classes, an element-type qualifier used only to narrow a utility class (such as `div.bg-app`), or position pseudo-classes (`:nth-of-type`, `:first-child`, `:first-of-type`, `:last-of-type`) to find its target. Descendant selectors into a hooked element (for example `.nk-tab-terminal svg`) are allowed.
7. Theme files are unlayered and therefore win over Tailwind utilities and `@layer components` rules without `!important`. A theme declaration uses `!important` only to override an inline `style` attribute, with a comment that names it.
8. NeKode Float keeps the computed styles it has today on every hooked element, in its default, hover and focus states, except the two changes in Behaviour 9.
9. NeKode Float changes exactly these visuals:
   - The WSL directory list in Add Project and the bottom panel tab bar are no longer forced transparent; they show their normal `bg-app` background.
   - The Kanban tab icon is colored `#ff7ad9` with a pink drop-shadow glow.
10. NeKode Flat computed styles do not change.
11. NeKode Midnight has a 264 px default left panel, a 36 px renderer title strip sized for the existing Windows caption overlay, a 35 px tab strip with the active tab joined to the content frame, and a 27 px status bar with 11 px labels. It uses compact action row and terminal insets. App Settings and Project Settings use the same dialog geometry and shared control styling. Left panel resize bounds and stored widths, the native window frame, terminal fonts, settings interaction, and the enabled primary button gradient stay under their existing contracts.
12. The task views (board, task details, forms, Start, Resume, the record list and Task progress) use the `nekode` prototype look in NeKode Midnight, with the prototype breakpoints of the window at 900 px and 640 px. When side panels leave the board, the details or a form less room than they have in a 641 px window, they take the stacked layout of 640 px at any window width; Task progress then uses one column. The Task progress panel of a project stands under the toolbar and pushes the board down, and a click outside leaves it open; in other themes it floats at its button and a click outside closes it. Steps that go on to the left or right of its timeline have a faded edge in this theme only. The rows of its step list have a state mark in this theme only. `TaskIcon` draws the prototype icon shapes in this theme only. Text and actions are the same in every theme.
13. The notification bell, center and pop-ups, the plugin title bar buttons, windows and side sections, Quick notes, the Usage button and window, Add Project, Teach agents, the recovered transcript banner and the confirmation windows use the `nekode` prototype look in NeKode Midnight. At 900 px and below the title bar hides the age of the reading and the `Quick notes` label. At 640 px and below the button of a plugin has a smaller label and no chevron, and the Usage and Quick notes buttons stay without labels (user decision 2027-01-02; the prototype removes them). When the title bar has less room, Usage gives its room first, then the brand and the `Projects` text go, so that the text of a plugin stays readable. Every button keeps its accessible name. Text and actions are the same in every theme.

## Business rules

- Theme ids are stable strings; removing a theme does not migrate a stored id to another theme. Renaming a theme maps its old stored id to the new one (Behaviour 4).
- The semantic hooks are presentation contract, not test contract: tests keep using `data-testid`; theme files never do.

## Authorization

none

## Data / API

- `localStorage` key `nekode.theme.v1` (unchanged format).
- `localStorage` key `nekode.quickThemeSwitch.v1` (unchanged).
- No IPC, database or main-process change.

## Edge cases

- A stored id of NeKode Flat or NeKode Float, also from before the 2026-10-22 renames: the window renders NeKode Midnight, App Settings shows "NeKode Midnight" and the stored id does not change.
- The bottom panel prompt input and terminal use the same components as the chat surface and keep the same NeKode Float styling as today.
- The status dot color is set inline from the chat status config; NeKode Float overrides it with `!important` (Behaviour 7 exception).

## Errors

Storage read or write failures keep the existing App Settings error behavior. No new error paths.

## Acceptance criteria

1. `THEMES` has exactly `nekode-midnight`, `nekode-flat` and `nekode-float`, and only `nekode-midnight` is visible; `themes/nekode-float-v2.css` and its import do not exist; `theme.test.ts` registry parity passes.
2. `grep` for `data-testid`, `:nth-of-type`, `:first-child`, `:first-of-type`, `:last-of-type`, `div.bg-`, `form.bg-`, `aside.bg-` and `.rounded-lg.` in `src/renderer/src/themes/*.css` returns nothing.
3. `!important` appears in `themes/nekode-float.css` only on declarations that override an inline style, each with a comment.
4. A real-app CDP capture of computed styles (default, hover, focus, `::after`) for every element NeKode Float v2 styled before the 2026-10-21 cleanup shows no difference between before and after for `default`, and for `nekode-float-v2` (now `nekode-float`) shows differences only on the WSL directory list background, the bottom panel tab bar background, and the Kanban tab icon color and filter.
5. Every missing, unknown, hidden or pre-rename id resolves to `nekode-midnight`, and a stored hidden id stays in storage (unit test).
6. With one visible theme the Theme list is shown and enabled, and a click on the quick switcher saves nothing (unit test).
7. Lint, typecheck and the renderer test suite pass.

## Required tests

- `theme.test.ts`: registry parity; visible themes and the default; stored id resolution per Behaviour 4; token parity; a guard that theme files contain no forbidden selector patterns from Behaviour 6 and no unexplained `!important` (Behaviour 7).
- `App.test.tsx` and `StatusBar.test.tsx`: the Theme list and the quick switcher with one theme, the kept choice of a hidden theme, and the switch to a next visible theme (Behaviour 4 and 5).
- `LeftPanelTrack.test.tsx`: the panel frame of the attached and the floating layout.
- Real-app computed-style comparison (acceptance criterion 4) recorded in the task record as evidence; not a committed test.

## Relevant SDD / ADR

none
