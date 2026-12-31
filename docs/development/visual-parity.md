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
   `3bd8696312e20c4e5e2cc42518395cc6daad9915`.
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

- Exit 0 means the compared region in every selected pair has zero changed
  pixels. Exit 1 reports at least one pixel difference in the region. Exit 2
  reports a missing or invalid pair or a comparison error.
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
