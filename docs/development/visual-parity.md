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
3. Keep the same display scale for both sides. For a renderer comparison at
   a second scale, pass `--scale=1` or `--scale=1.25` in a separate run. This
   launches both Electron processes with the same forced device scale factor.
   The runner verifies the resulting DPR. Check OS-owned geometry separately
   with both windows at the intended native Windows DPI.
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
  absolute coordinates. The sidebar crop contains the union of both recorded
  sidebars so an offset or difference in width stays visible.
- The default matrix is the list of cases in `measurements.json`. To inspect a
  completed case during a failed capture, pass `-Case projects` explicitly. A
  partial replay counts only for that selected case. Pass `-WholeWindow` when
  both captures have corresponding content throughout the client area.
- Confirm corresponding data, scroll position, focus and UI state by inspecting
  the images and measurements. An execution or coverage gap stays open even
  when the available regions are pixel-identical. The current static shell
  leaves the central workspace empty, so the whole-window diff provides
  context for the sidebar comparison.

## Current matrix and extension

The default run compares nine cases. The fixture in
`scripts/visual-parity/fixture.json` uses the session names and agents of the
source example within a bounded local project list. It covers expanded,
collapsed and empty projects, favorites, a selected tile, a hidden terminal,
empty Sessions, and Line grouping. It verifies keyboard focus on the New
session icon and captures its profile menu as additional context. The narrow
cases exercise 960 × 640 and 900 × 640 CSS pixels. The latter records the
initial drawer state and compares the open panel.

Run the six additional cases with `--extended` and give each scale its own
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
after opening Hidden at 1280 × 800 CSS pixels. Use the full measured text,
available width, scroll width and computed text overflow to inspect
truncation.

The first fixture uses the running selected tile and idle inactive sessions in
both views. Its separate source-example capture uses the committed example's
branch line and varied statuses. That image serves to validate the reconstruction
against the supplied design view. The runner does not reproduce the source
example's remote projects, branch worktrees or live waiting and failed state
drivers. Comparisons at a forced renderer DPR cover client rendering on the
current OS display scale. Native Windows geometry at another DPI requires a
separate paired capture under that DPI.

For each new scenario, use a shared fixture for data, selection and layout
inputs. Derive a static HTML case in `reference.py` from the committed HTML,
templates, styles and assets. The HTML sets a script-blocking Content Security
Policy. Treat prototype scripts as data throughout the process. Add the paired
live route to `capture.mjs`, record its compared region and keep the full
capture for context. Supply an explicit reason when two states have a different
control, native frame or viewport rule. Update the coverage description and
inspect a before-and-after pixel diff alongside the app's behavior checks.
