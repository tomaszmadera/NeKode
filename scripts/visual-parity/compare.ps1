param(
  [Parameter(Mandatory)][string]$CaptureDirectory,
  [string[]]$Case,
  [switch]$WholeWindow
)

$ErrorActionPreference = 'Stop'
try {
  Add-Type -AssemblyName System.Drawing.Common
  $source = Join-Path $PSScriptRoot 'PixelComparison.cs'
  $references = @(
    [Drawing.Bitmap].Assembly.Location,
    [Drawing.Rectangle].Assembly.Location,
    [Runtime.InteropServices.Marshal].Assembly.Location,
    [System.ComponentModel.Component].Assembly.Location,
    [System.IDisposable].Assembly.Location,
    [System.Runtime.GCSettings].Assembly.Location,
    [System.Drawing.Color].Assembly.Location,
    'System.Runtime.dll'
  )
  $references += (Get-ChildItem -LiteralPath $PSHOME -Filter 'System.Private.Windows.*.dll').FullName
  Add-Type -Path $source -ReferencedAssemblies $references

  $root = (Resolve-Path -LiteralPath $CaptureDirectory).Path
  $capture = Get-Content -Raw -LiteralPath (Join-Path $root 'measurements.json') | ConvertFrom-Json -AsHashtable
  if (-not $Case) { $Case = $capture.cases }
  if (-not $Case -or $Case.Count -ne ($Case | Select-Object -Unique).Count) {
    throw 'Select one or more distinct capture cases.'
  }
  if (($capture.error -or $capture.cleanupError) -and -not $PSBoundParameters.ContainsKey('Case')) {
    throw "Capture failed. Use -Case to diagnose an individual completed pair. $($capture.error) $($capture.cleanupError)"
  }

  function Read-Sidebar([System.Collections.IDictionary]$Page) {
    $nodes = $Page.content.sidebar
    if ($nodes.Count -ne 1 -or $nodes[0].bounds.Count -ne 4) {
      throw 'Expected exactly one visible sidebar with recorded geometry.'
    }
    $x, $y, $width, $height = $nodes[0].bounds
    $scale = $Page.dpr
    [Drawing.Rectangle]::FromLTRB(
      [Math]::Floor($x * $scale), [Math]::Floor($y * $scale),
      [Math]::Ceiling(($x + $width) * $scale), [Math]::Ceiling(($y + $height) * $scale)
    )
  }

  $report = foreach ($name in $Case) {
    if ($name -cnotmatch '^[a-z0-9][a-z0-9-]*$') { throw "Invalid case name: $name" }
    $app = $capture.measurements["app-$name"]
    $design = $capture.measurements["design-$name"]
    if (-not $app -or -not $design) { throw "Missing application or reference measurements for $name." }
    if ($app.viewport.Count -ne 2 -or $design.viewport.Count -ne 2 -or $app.dpr -le 0 -or
        ($app.viewport -join 'x') -ne ($design.viewport -join 'x') -or $app.dpr -ne $design.dpr) {
      throw "Viewport and device scale must match for $name."
    }
    $width = [int][Math]::Round($app.viewport[0] * $app.dpr)
    $height = [int][Math]::Round($app.viewport[1] * $app.dpr)
    $appBounds = $null
    $designBounds = $null
    if ($WholeWindow) {
      $bounds = [Drawing.Rectangle]::new(0, 0, $width, $height)
    } else {
      $appBounds = Read-Sidebar $app
      $designBounds = Read-Sidebar $design
      $bounds = [Drawing.Rectangle]::Union($appBounds, $designBounds)
    }
    $pixels = [PixelComparison]::Compare(
      $root, $name, $bounds, $width, $height, -not $WholeWindow
    )
    [ordered]@{
      case = $name
      scope = $(if ($WholeWindow) { 'window' } else { 'sidebar' })
      viewport = $app.viewport
      dpr = $app.dpr
      appSidebar = $(if ($appBounds) { @($appBounds.X, $appBounds.Y, $appBounds.Width, $appBounds.Height) })
      designSidebar = $(if ($designBounds) { @($designBounds.X, $designBounds.Y, $designBounds.Width, $designBounds.Height) })
      comparison = @($bounds.X, $bounds.Y, $bounds.Width, $bounds.Height)
      wholeWindowChanged = $pixels.WholeWindowChanged
      changed = $pixels.RegionChanged
      pixels = $bounds.Width * $bounds.Height
    }
  }
  @($report) | ConvertTo-Json -Depth 5 -AsArray | Set-Content -LiteralPath (Join-Path $root 'diff-summary.json') -Encoding utf8
  foreach ($result in $report) {
    Write-Output "$($result.case) $($result.scope): $($result.changed)/$($result.pixels) changed at DPR $($result.dpr)"
  }
  if ($report.Where({ $_.changed -ne 0 }).Count -gt 0) { exit 1 }
  exit 0
} catch {
  [Console]::Error.WriteLine($_)
  exit 2
}
