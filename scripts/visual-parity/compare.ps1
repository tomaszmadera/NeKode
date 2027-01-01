param(
  [Parameter(Mandatory)][string]$CaptureDirectory,
  [string[]]$Case,
  [switch]$WholeWindow,
  [string]$ReviewFile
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
  $measurements = Join-Path $root 'measurements.json'
  $capture = Get-Content -Raw -LiteralPath $measurements | ConvertFrom-Json -AsHashtable
  $measurementsHash = (Get-FileHash -LiteralPath $measurements).Hash
  $review = $null
  if ($PSBoundParameters.ContainsKey('ReviewFile')) {
    $reviewPath = (Resolve-Path -LiteralPath $ReviewFile).Path
    $review = Get-Content -Raw -LiteralPath $reviewPath | ConvertFrom-Json -AsHashtable -NoEnumerate
    if ($review -isnot [Collections.IDictionary] -or $review.cases -isnot [Collections.IDictionary] -or
        $review.measurements -isnot [string] -or
        $review.measurements -ne $measurementsHash -or $capture.error -or $capture.cleanupError) {
      throw 'Invalid review, stale measurements or incomplete capture.'
    }
  }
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
      if ($region -cnotin 'menu', 'dialog') { throw "Unknown comparison region $region for $name." }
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
        $underlay = [PixelComparison]::Compare($root, "$name-underlay", $viewport, $width, $height, '', @(), '')
        $underlayChanged = $underlay.WholeWindowChanged
        if ($underlayChanged -ne 0) {
          throw "Drawer underlays differ by $underlayChanged pixels across the viewport for $name."
        }
      }
    }
    $designHash = (Get-FileHash -LiteralPath (Join-Path $root "design-$comparisonName.png")).Hash
    $appHash = (Get-FileHash -LiteralPath (Join-Path $root "app-$comparisonName.png")).Hash
    $failed = @()
    $areas = @()
    $baseline = ''
    if ($review) {
      $entry = $review.cases[$name]
      if ($entry -isnot [Collections.IDictionary] -or $entry.scope -isnot [string] -or
          $entry.scope -cne $scope -or $entry.design -isnot [string] -or $entry.design -ne $designHash -or
          $entry.exceptions -isnot [array] -or $entry.checks -isnot [Collections.IDictionary] -or
          $entry.evidence -isnot [string] -or [string]::IsNullOrWhiteSpace($entry.evidence)) {
        throw "Missing or stale review for $name."
      }
      foreach ($key in 'state','geometry','typography','colors','icons','content','behavior') {
        if ($entry.checks[$key] -isnot [bool]) { throw "Missing boolean check $key for $name." }
        if (!$entry.checks[$key]) { $failed += $key }
      }
      if ($entry.exceptions.Count) {
        $baseline = Join-Path (Split-Path -Parent $reviewPath) "reviewed-$comparisonName.png"
        if ($entry.app -isnot [string] -or $entry.app -ne (Get-FileHash -LiteralPath $baseline).Hash) {
          throw "Missing or stale reviewed image for $name."
        }
      } elseif ($entry.app -isnot [string] -or $entry.app -ne $appHash) {
        throw "Missing or stale app hash for $name."
      }
      $allowedKinds = @('terminal-grid','cursor-blink','antialiasing','compositing')
      if ($scope -ceq 'dialog') {
        switch -CaseSensitive -Regex ($name) {
          '^general-((640|641|860|861)x640|1280x800)$' { $allowedKinds += 'general-files','general-keypad-ssh' }
          '^project-plugins-(640x640(-scrolled-save)?|1280x800)$' { $allowedKinds += 'project-plugins-app-off' }
          '^settings-usage-(640x640|1280x800)(-scrolled-export)?$' { $allowedKinds += 'usage-export-disclosure' }
          '^project-shell-(640x640|1280x800)$' { $allowedKinds += 'shell-add-hint' }
          '^project-shell-(640x640|1280x800)-scrolled-(appearance|branches)$' {
            $allowedKinds += 'shell-add-hint','shell-swatch'
          }
          '^settings-shortcuts-(640x640|1280x800)$' { $allowedKinds += 'file-tree-shortcuts' }
          '^settings-instructions-(640x640|1280x800)$' { $allowedKinds += 'instructions-notes' }
        }
      }
      foreach ($exception in $entry.exceptions) {
        $box = $exception.rect
        if ($exception -isnot [Collections.IDictionary] -or $exception.kind -isnot [string] -or
            $exception.kind -cnotin $allowedKinds -or
            $exception.reason -isnot [string] -or [string]::IsNullOrWhiteSpace($exception.reason) -or
            $box -isnot [array] -or $box.Count -ne 4 -or
            $box.Where({ $_ -isnot [long] -and $_ -isnot [int] }).Count) {
          throw "Invalid exception for $name."
        }
        $area = [Drawing.Rectangle]::new($box[0], $box[1], $box[2], $box[3])
        if ($area.Width -le 0 -or $area.Height -le 0 -or $area.X -lt $bounds.X -or $area.Y -lt $bounds.Y -or
            $area.Width -gt ($bounds.Right - $area.X) -or $area.Height -gt ($bounds.Bottom - $area.Y)) {
          throw "Exception outside comparison for $name."
        }
        if ($exception.kind -ceq 'shell-swatch') {
          $matched = $false
          for ($i = 0; $i -lt 7; $i++) {
            $swatch = $app.content.swatches[$i].bounds
            if ($swatch.Count -ne 4 -or ($swatch -join ',') -ne ($design.content.swatches[$i].bounds -join ',')) {
              throw "Mismatched swatch bounds for $name."
            }
            $left, $top, $w, $h = $swatch
            $pixelsBox = [Drawing.Rectangle]::FromLTRB(
              [Math]::Round($left * $app.dpr), [Math]::Round($top * $app.dpr),
              [Math]::Round(($left + $w) * $app.dpr), [Math]::Round(($top + $h) * $app.dpr)
            )
            if ($pixelsBox.Contains($area)) { $matched = $true }
          }
          if (!$matched) { throw "Exception outside a Shell swatch for $name." }
        }
        $areas += $area
      }
    }
    $pixels = [PixelComparison]::Compare($root, $comparisonName, $bounds, $width, $height, $cropName, $areas, $baseline)
    $contextChanged = $pixels.WholeWindowChanged
    if ($comparisonName -ne $name) {
      $contextChanged = [PixelComparison]::Compare($root, $name, $viewport, $width, $height, '', @(), '').WholeWindowChanged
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
      accepted = $pixels.Accepted
      unexplained = $pixels.RegionChanged - $pixels.Accepted
      failedChecks = $failed
      measurements = $measurementsHash
      design = $designHash
      app = $appHash
      pixels = $bounds.Width * $bounds.Height
    }
    if ($null -ne $underlayChanged) { $result.drawerUnderlayChanged = $underlayChanged }
    $result
  }
  @($report) | ConvertTo-Json -Depth 5 -AsArray | Set-Content -LiteralPath (Join-Path $root 'diff-summary.json') -Encoding utf8
  foreach ($result in $report) {
    Write-Output "$($result.case) $($result.scope): $($result.changed)/$($result.pixels) changed at DPR $($result.dpr), $($result.accepted) accepted, $($result.unexplained) unexplained, failed checks: $($result.failedChecks -join ',')"
  }
  if ($report.Where({ $_.unexplained -ne 0 -or $_.failedChecks.Count }).Count -gt 0) { exit 1 }
  exit 0
} catch {
  [Console]::Error.WriteLine($_)
  exit 2
}
