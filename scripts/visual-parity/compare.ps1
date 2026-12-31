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

  function Read-Region([System.Collections.IDictionary]$Page, [string]$Region) {
    $nodes = $Page.content[$Region]
    if ($nodes.Count -ne 1 -or $nodes[0].bounds.Count -ne 4) {
      throw "Expected exactly one visible $Region with recorded geometry."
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
    $viewport = [Drawing.Rectangle]::new(0, 0, $width, $height)
    $appBounds = $null
    $designBounds = $null
    $comparisonName = $name
    $underlayChanged = $null
    $region = 'sidebar'
    if ($capture.regions -and $capture.regions.Contains($name)) {
      $region = $capture.regions[$name]
      if ($region -cne 'menu') { throw "Unknown comparison region $region for $name." }
    }
    $scope = $region
    $cropName = $region
    if ($WholeWindow) {
      $scope = 'window'
      $cropName = ''
      $bounds = $viewport
    } else {
      $appBounds = Read-Region $app $region
      $designBounds = Read-Region $design $region
      $bounds = [Drawing.Rectangle]::Union($appBounds, $designBounds)
      if ($name -in @('projects-900x640', 'sessions-hidden-900x640')) {
        $scope = 'drawer'
        $cropName = ''
        $bounds = $viewport
        $comparisonName = "$name-shadow"
        foreach ($side in @('app', 'design')) {
          $context = $capture.measurements["${side}-$name"]
          $shadow = $capture.measurements["${side}-$comparisonName"]
          if (-not $shadow -or ($shadow.viewport -join 'x') -ne ($context.viewport -join 'x') -or
              $shadow.dpr -ne $context.dpr -or
              ($shadow.content.sidebar[0].bounds -join ',') -ne ($context.content.sidebar[0].bounds -join ',')) {
            throw "Controlled drawer render must preserve the viewport, scale and drawer bounds for ${side}-$name."
          }
        }
        $underlay = [PixelComparison]::Compare($root, "$name-underlay", $viewport, $width, $height, '')
        $underlayChanged = $underlay.WholeWindowChanged
        if ($underlayChanged -ne 0) {
          throw "Drawer underlays differ by $underlayChanged pixels across the viewport for $name."
        }
      }
    }
    $pixels = [PixelComparison]::Compare($root, $comparisonName, $bounds, $width, $height, $cropName)
    $contextChanged = $pixels.WholeWindowChanged
    if ($comparisonName -ne $name) {
      $contextChanged = [PixelComparison]::Compare($root, $name, $viewport, $width, $height, '').WholeWindowChanged
    }
    $result = [ordered]@{
      case = $name
      scope = $scope
      viewport = $app.viewport
      dpr = $app.dpr
      appSidebar = $(if ($appBounds -and $region -eq 'sidebar') { @($appBounds.X, $appBounds.Y, $appBounds.Width, $appBounds.Height) })
      designSidebar = $(if ($designBounds -and $region -eq 'sidebar') { @($designBounds.X, $designBounds.Y, $designBounds.Width, $designBounds.Height) })
      appMenu = $(if ($appBounds -and $region -eq 'menu') { @($appBounds.X, $appBounds.Y, $appBounds.Width, $appBounds.Height) })
      designMenu = $(if ($designBounds -and $region -eq 'menu') { @($designBounds.X, $designBounds.Y, $designBounds.Width, $designBounds.Height) })
      comparison = @($bounds.X, $bounds.Y, $bounds.Width, $bounds.Height)
      wholeWindowChanged = $contextChanged
      changed = $pixels.RegionChanged
      pixels = $bounds.Width * $bounds.Height
    }
    if ($null -ne $underlayChanged) { $result.drawerUnderlayChanged = $underlayChanged }
    $result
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
