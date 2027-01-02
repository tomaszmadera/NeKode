# Visual parity in Windows Electron

Use the exported Designs revision and the real desktop renderer to compare the
same view, data and interaction state. The initial matrix covers Projects and
Sessions in NeKode Midnight. The first paired capture should demonstrate that
the comparison detects the reported difference before the implementation changes
the pixels.

## Capture a revision

Run the commands from the NeKode root on Windows in PowerShell 7. Use the
repository's Node, pnpm and Python versions. The comparison uses the .NET
assemblies shipped with PowerShell on Windows.

1. Export `nekode` from the exact committed Designs revision using the studio's
   `APPLY.md` procedure. The export directory must contain `nekode/` and
   `_system/`. For the Midnight baseline the Designs revision is
   `3bd8696312e20c4e5e2cc42518395cc6daad9915`. `tasks.mjs` and `panels.mjs`
   follow `bd1a618c288acba6054dcda9de16d7ac140cd66a`.
2. Record the application commit and any source changes included in the capture.
   The initial application baseline is
   `3aac6e1cebe378ae7b946d3d8a7e41ed73683753`. Build the desired application
   revision in its own checkout. For an existing build, verify its provenance
   before labelling the capture.
3. Keep both windows at the same available native display scale. Record the
   device pixel ratio and check Windows-owned geometry at that setting.
4. Run the capture with the absolute export path and a fresh run name.

```powershell
cmd /c pnpm run build
node scripts/visual-parity/capture.mjs 'C:\path\to\export' baseline-projects
pwsh -NoProfile -File scripts/visual-parity/compare.ps1 -CaptureDirectory tmp/visual-parity/baseline-projects
```

For comparison after an edit, rebuild the edited application and use a new run
name with the same Designs export. When the application checkout lacks the
runner, call it by its absolute script path while keeping that checkout as the
working directory. The capture opens the built application with
isolated user data, seeds only the fixture projects and chats into its scratch
database, and uses the visible app controls for navigation. It leaves the
captured PNG files and JSON under the ignored `tmp/visual-parity/<run-name>/`
directory. Electron uses a native client viewport and reports its device pixel
ratio with each capture. `launchScale.rendererOverride` identifies a forced
scale. The runner closes its own Electron processes and removes the fixture
data.

## Read the comparison

- Exit 0 requires zero unexplained pixels and no failed checks in every
  selected region. Without a review every changed pixel is unexplained.
  Exit 1 means an unexplained difference or a failed check. Exit 2 takes
  priority for invalid inputs or execution errors. Discard any old summary
  after an error.
- Read `measurements.json` for fixture actions, geometry, computed styles, DPI
  and teardown evidence. Read `diff-summary.json` for pixel counts, including
  the whole-window context. The app, reference and diff images show the same
  absolute coordinates. The runner records the full precision of CSS bounds
  before conversion to physical pixels. A region crop contains the union of
  both sides so an offset or difference in width stays visible.
- The default matrix is the list of cases in `measurements.json`. To inspect a
  completed case during a failed capture, pass `-Case projects` explicitly. A
  partial replay counts only for that selected case. Pass `-WholeWindow` when
  both captures have corresponding content throughout the client area. This
  switch uses the original captures for the drawer cases as well.
- Confirm corresponding data, scroll position, focus and UI state by inspecting
  the images and measurements. An execution or coverage gap stays open even
  when the available regions are pixel-identical. The sidebar fixture includes
  the pinned workspace markup where it affects the compared region. The
  whole-window diff provides context for the sidebar comparison. Workspace
  content has its own comparison scope.

## Task views

`scripts/visual-parity/tasks.mjs` captures the task board, task details, the
forms, Start, Resume, the record list and Task progress. It runs on Linux and
Windows and compares in the same step. On Linux give it a virtual display, for
example `Xvfb`, so no window opens on the desktop of the user.

```bash
pnpm run build
DISPLAY=:97 node scripts/visual-parity/tasks.mjs /path/to/export <run-name>
```

`--only=<text>` limits the cases by name and `--size=640x800` the viewport. Exit
0 means every capture finished, not that the images match. The fixture project,
records and profiles are in `scripts/visual-parity/tasks/`. The reference is the
exported page with its scripts removed, filled with the fixture by the templates
in `tasks/reference.mjs`. The list uses the default sort and groups of the
application. `progress-error` also has an `-app-content` pair, whose reference
has the `Try again` button that the application keeps on purpose. NeKode has no
tree of subtasks yet, so the reference leaves out `kanban-subtasks.css` and
keeps the note beside the title of a subtask. This also leaves out the 32 px of
room before every row, the alignment of the rows to their top at 900 px and
below (or in a panel below 610 px) and the regular weight of subtask titles,
so the comparison does not show these differences. `diff-summary.json` has the
strict count and the count by size of the color difference: 1, 2, 3-8 and above
8 levels. Text edges are gray on both sides, because color edges depend on the
layer of the text.

## Panels and small windows

`scripts/visual-parity/panels.mjs` captures the notification bell, center and
pop-ups, Quick notes, a plugin in the title bar, its window and both side
sections, the Usage button and window, Add Project, Teach agents, the recovered
transcript and the confirmation windows. It takes the same arguments as
`tasks.mjs` and writes the same files. Both scripts share `runner.mjs`, which
starts and stops the isolated windows, and `tasks/seed.mjs`, which writes the
fixture profile.

```bash
pnpm run build
DISPLAY=:97 node scripts/visual-parity/panels.mjs /path/to/export <run-name>
```

Some states need an answer that the isolated app cannot get: a failed read of
the notifications, a changed or locked skill file, a plugin from the folder
picker. `fakeApi` in `panels/cases.mjs` replaces these methods in the props of
the shell. The dictation cases replace the microphone and the speech service
in the controller, so nothing is recorded or sent. `usage-failed*` put a file
named `down` beside the quota fixture, which then fails every read.

In `tasks.mjs` the `board-right` cases open the right panel. At 1100 and 901 px
the board is narrower than 580 px and stacks its rows on both sides. The
`*-caption` cases of `panels.mjs` give the title bar 138 px of room for the
Windows caption buttons, which a capture does not have. The `titlebar-whole*`
cases compare the whole bar, so the start and the gaps of its buttons count.
There the reference hides its own caption buttons: with their room in the
`*-caption` case and without it in the others.

Two fixture plugins in `panels/` stand in for Docker and a quota source, so no
container and no provider is read. Docker, notes, readings, notifications and
WSL answers come from `panels/fixture.mjs`, and the reference is drawn by
`panels/reference.mjs` with the same values. Windows that the app and the
prototype place at a different point are compared by their own box. The size of
the box is part of the comparison, its position is not.

On Linux, Electron needs `chrome-sandbox` owned by root with mode 4755. When a
reinstall replaced that file, `VISUAL_PARITY_NO_SANDBOX=1` runs these isolated
fixture windows without the sandbox, and `diff-summary.json` then has
`"sandbox": false`. Do not share `node_modules` with a second copy of the
repository by a link: `pnpm run` in the copy makes the next `pnpm run` here
reinstall, which removes the Electron binary.

## Midnight acceptance for NEKODE-314 and NEKODE-315

Run the strict comparison first. Preserve the captures, raw diffs and
summary in the original run. Work on a copy for review. Match data,
selection, scroll, focus, hover, disabled and validation states where
applicable. Inspect both images and measured positions, sizes, fonts,
colors, icon paths and text. Exercise the corresponding controls, keyboard
navigation and application actions. Record measurements and interaction
test results in the evidence cited by each case. A false check fails even
when the images match. The tool consumes these review findings. It cannot
infer behavior from screenshots.

Create a review JSON file for the measured run. Copy the SHA-256 values
from the strict summary. Use its case identifier and scope. For cases with
exceptions, copy the inspected app PNG beside the JSON as
`reviewed-<case>.png` (use `reviewed-<case>-shadow.png` for drawer scope).
Keep this copy fixed. For exact comparisons use an empty exceptions array
and the hash of the current app PNG.
For example, a synthetic focus case could have this review.

```json
{
  "measurements": "<measurements hash>",
  "cases": {
    "focus": {
      "scope": "window",
      "design": "<design hash>",
      "app": "<inspected app hash>",
      "evidence": "focus-report.md, bounds and styles table and keyboard test",
      "checks": {
        "state": true, "geometry": true, "typography": true, "colors": true,
        "icons": true, "content": true, "behavior": true
      },
      "exceptions": [
        {"kind": "antialiasing", "rect": [40, 16, 2, 1], "reason": "Glyph edge at x40 differs by one red level, same font and foreground"}
      ]
    }
  }
}
```

```powershell
pwsh -NoProfile -File scripts/visual-parity/compare.ps1 -CaptureDirectory tmp/visual-parity/replay -WholeWindow -ReviewFile tmp/visual-parity/review.json
pwsh -NoProfile -File scripts/visual-parity/compare.test.ps1
```

Use the smallest affected rectangle in absolute physical pixels
`[x,y,width,height]`. Inspect every changed pixel in it before recording
the exception. Allowed causes are `terminal-grid` for cell rounding or
cursor alignment spacing, `cursor-blink`, and minor `antialiasing` or
`compositing` at glyphs, edges and corners. Additional allowances require
measurements and explicit approval. The reference and measurements must
match their hashes. Within a rectangle only exact matches to the reviewed
app pixel at that coordinate count as accepted. A changed color or new
difference still fails. Overlaps count once. Raw images and `changed`
remain unfiltered. Check `accepted`, `unexplained` and `failedChecks`.

Repeat review when state, inputs or behavior change. Complete a stage only
after all planned views, sizes and action states pass, including affected
shared styles, and all behavior tests and visual inspections pass. Resolve
missing counterparts separately. A selected replay certifies only its scope.

## Settings

Run the built application against the exported Midnight source on Windows.

```powershell
node scripts/visual-parity/capture.mjs tmp/nekode-314-reference settings-general --settings --scale=1
pwsh -NoProfile -File scripts/visual-parity/compare.ps1 -CaptureDirectory tmp/visual-parity/settings-general
```

The comparison covers the union of the measured dialog rectangles, including
the corners. The dimmed workspace behind the dialog has independent content.
The full diff and `wholeWindowChanged` retain those pixels for inspection.
The runner compares SVG elements and attributes in the header and navigation
with the exported symbols for each case. It checks Lucide on any other
selectable themes before restoring Midnight.

The General cases compare the dialog frame, navigation and visible groups.
The static fixture uses the application theme label and the initial keyboard
focus on Theme. It includes Git branches, Terminal, Keyboard, Session tiles,
Action bar and Attention to measure scrolling. The live Files group has
no counterpart in this revision. Preserve
the whole-window diff including the background and subsequent groups.
Check the 640/641 and 860/861 CSS pixel boundaries and the 1280 desktop
case. At 640 verify that Left wraps to Update, reveals the selected tab
and Right returns to General.

The same run captures all ten application pages and seven project pages at
1280 by 800 and 640 by 640. It also checks invalid font input, hover on Add
action and a disabled plugin control. Both sizes include scrolled pairs for
Dictation's disabled Correction level and Dictionary, Usage's Choose,
disabled Replace, Save and collapsed Adapters, and Project Shell's
Appearance and Git branches with its Save button. At 640 by 640 there is
also a scrolled pair for Project Plugins Save. Each pair checks that the
listed controls fit inside the scroll panel on both sides. The live dialog
also checks that the final enabled control fits at the end of each page.
The isolated profile includes the
disabled example plugin to expose project overrides. Compare the four
overridable fields against the example manifest. The reference keeps the
project-plugins.app-off notice for inspection. Its claim does not apply to
NeKode, where a project can enable a globally disabled plugin. For Usage
the runner opens JSON export to compare the form with the expanded source.
For Shell, adding a path in NeKode leaves selection to the user.

The Work record sources check verifies that Saved source and Test project
show a chevron only in Midnight.

The extra `aligned-*.png` files isolate individual differences after the
original captures. They do not replace either side of the strict comparison.
For General, the runner adds the measured Files height including spacing
(144 px through 860 px, otherwise 116 px) before Git branches in the static
reference and checks the heading bounds. For project Plugins, it removes
only the declined notice in the extra reference and checks Greeting and
Save bounds after the scrollbar changes. For Usage it checks the export
picker bounds after accounting for the disclosure and description height.
For Fonts, it keeps the SVG fallback in `fallback-*.png` and compares the
four source glyphs with NeKode's bundled Symbols Nerd Font Mono on both
sides. It checks both preview lines for text, size and color.

NEKODE-314 allows seven named exceptions in dialog reviews. Use
`general-files` for the extra group and its measured displacement,
`project-plugins-app-off` for the omitted notice, 41 px vertical shift
and removal of the desktop scrollbar (10 px more space, 8 px shift),
and `usage-export-disclosure` for the expandable export heading,
status and explanation. The export form moves down 16 px at desktop width
and 32 px at 640 px because the explanation wraps to another line.
Use `shell-add-hint` only for the shorter instruction about adding a path.
In the scrolled Shell Appearance and Git branches captures at 1280x800
and 640x640, use `shell-swatch` only inside each of the seven matching
swatch bounds. NeKode retains its project palette pending NEKODE-324.
Check the Auto ring and the yellow Auto project badge separately.
Use `file-tree-shortcuts` for the extra File tree section before Terminal
and its effect on scrolling. It takes 276 px at both widths.
Use `instructions-notes` only for the Start note based on actual Kanban
configuration, the Stop explanation of Escape for OpenCode and Ctrl+C
otherwise, and their effect on layout and scrolling.
Use `general-keypad-ssh` for Show keyboard buttons, the SSH default
`{badge} {project} | {app}`, the extra project and app legend entries
and their effect on scrolling. Together they add 103 px at the measured
widths except 641 px, where wrapping increases the difference to 135 px.
Inspect the Terminal and Session-tiles captures at 640 and 1280 px.
Keep the original pairs, reviewed image hashes and smallest affected
rectangles. Each exception applies only to its own page.

## Current matrix and extension

The default run compares eleven cases. The fixture in
`scripts/visual-parity/fixture.json` uses the session names and agents of the
source example within a bounded local project list. It covers expanded,
collapsed and empty projects, favorites, a selected tile, a hidden terminal,
empty Sessions, and Line grouping. It verifies keyboard focus on the New
session icon and compares the open AI profile menu in its own region. The narrow
cases exercise 960 × 640 and 900 × 640 CSS pixels. The latter records the
initial drawer state and compares the open panel. Both compare the sidebar
view buttons at rest after mouse input and verify the focus state of the pair.
Behind each 900 px drawer, the static reference renders the prototype's
selected-session tabs and session panel with the fixture's selection. The
ordinary full-window images keep that workspace and the application's live
workspace as context. For comparison, the runner renders the same opaque
backdrop in both windows below the open drawer and above the workspace and
scrim. The `-shadow` images include the drawer, its rounded corners and the
full visible shadow. The `-underlay` images temporarily hide the drawer and
its shadow so comparison can check that the backdrop pixels are identical.
Both checks cover the entire client viewport, including the area outside the
drawer and its shadow. A backdrop mismatch invalidates the pair. For these
cases `diff-summary.json` reports `scope: drawer` and the viewport bounds.
The `-shadow-whole` and `-underlay-whole` diff images show the controlled
comparisons. The original full-window diff records the workspace context.
The Projects hover case uses the same workspace context at 1280 × 800. It runs
after the other default cases in two fresh windows. Moving focus between these
windows for hover leaves the earlier drawer captures independent of that input.
Each capture verifies that the selected row is hovered and its Close action is
visible.

Run the menu and rename cases with `--menus`. The app opens the project-row
and session menus with Shift+F10, then renames through the focused menu
action in both views. The rename pairs verify that the input selects the
entire name. The runner records the initial SQLite selection, selected row and
running terminal after app startup and list setup and before the first menu
capture. It fails if the starting selection or terminal differs from the fixture.
The profile-present case saves Codex and Claude Code profiles
in the isolated project and opens its New session menu. Both profile menu
pairs select the plain shell session first. The static reference uses the
prototype's shell panel behind the menu. The comparison uses the union of
the menu rectangles and retains the backdrop pixels in both images.
The Projects blank-area pair right-clicks the same location and checks that
the sidebar stays free of menus on both sides in Midnight. After capturing
the pair, the runner opens the Add Project dialog with the Projects header
button and closes it with Escape.

```powershell
node scripts/visual-parity/capture.mjs 'C:\path\to\export' projects-menus --menus
pwsh -NoProfile -File scripts/visual-parity/compare.ps1 -CaptureDirectory tmp/visual-parity/projects-menus
```

Run the fourteen additional cases with `--extended` and give each scale its own
run name.

```powershell
node scripts/visual-parity/capture.mjs 'C:\path\to\export' projects-extended --extended
pwsh -NoProfile -File scripts/visual-parity/compare.ps1 -CaptureDirectory tmp/visual-parity/projects-extended
node scripts/visual-parity/capture.mjs 'C:\path\to\export' projects-extended-dpr1 --extended --scale=1
pwsh -NoProfile -File scripts/visual-parity/compare.ps1 -CaptureDirectory tmp/visual-parity/projects-extended-dpr1
```

The extended run compares long project and session names in Projects and in
Sessions at 1280 × 800 and 960 × 640 CSS pixels. It selects Box grouping from
App Settings and opens Hidden in the Sessions long-name pair. A separate
profile starts with every session hidden. It compares Sessions before and
after opening Hidden at 1280 × 800 CSS pixels. It then uses Projects to
compare a local Git branch in the isolated fixture. The long Sessions cases
assert that the project name takes at most half of the default detail line
and that an overflowing name uses an ellipsis. Use the full measured text,
available width, scroll width and computed text overflow to inspect truncation.

The first fixture uses the running selected tile and idle inactive sessions in
both views. Its separate source-example capture uses the committed example's
branch line and varied statuses. The extended run sends OSC 9 from an isolated
PowerShell terminal and compares the resulting waiting tile in Projects and
Sessions. It attempts to start a local session whose scratch directory is
absent and captures the resulting failed state in both views. Two real linked
worktrees in a scratch Git repository provide branches for two terminals.
PowerShell reports each directory through OSC 7 and Projects shows the current
branch and the count of other branches. The tag pairs load saved sessions for a
loopback SSH location and an isolated WSL distribution name. They verify the
presentation of the stored connection types without starting remote terminals.
The Sessions Box, waiting and connection-tag cases populate the prototype's
tab strip from the selected project and session in the same fixture.
Comparisons at a forced renderer DPR cover client rendering on the current OS
display scale. Native Windows geometry at another DPI requires a separate
paired capture under that DPI.

For each new scenario, use a shared fixture for data, selection and layout
inputs. Derive a static HTML case in `reference.py` from the committed HTML,
templates, styles and assets. The HTML sets a script-blocking Content Security
Policy. Treat prototype scripts as data throughout the process. Add the paired
live route to `capture.mjs`, record its compared region and keep the full
capture for context. Supply an explicit reason when two states have a different
control, native frame or viewport rule. Update the coverage description and
inspect a before-and-after pixel diff alongside the app's behavior checks.
