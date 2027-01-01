# Run with PowerShell 7 on Windows.
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing.Common
$root = (New-Item -ItemType Directory -Path (Join-Path ([IO.Path]::GetTempPath()) ([guid]::NewGuid()))).FullName
$reviewFile = Join-Path $root 'review.json'
$app = Join-Path $root 'app-focus.png'
$design = Join-Path $root 'design-focus.png'

function Write-PairImage($Path, $Edge, $Icon) {
  $image = [Drawing.Bitmap]::new(3, 1)
  try {
    $image.SetPixel(0, 0, $Edge)
    $image.SetPixel(1, 0, $Icon)
    $image.SetPixel(2, 0, [Drawing.Color]::White)
    $image.Save($Path, [Drawing.Imaging.ImageFormat]::Png)
  } finally { $image.Dispose() }
}

function Assert-Comparison($Expected, $Accepted, $Unexplained, [switch]$Strict) {
  $options = @()
  if (!$Strict) {
    $review | ConvertTo-Json -Depth 10 | Set-Content -LiteralPath $reviewFile
    $options = @('-ReviewFile', $reviewFile)
  }
  $output = & pwsh -NoProfile -File "$PSScriptRoot/compare.ps1" -CaptureDirectory $root -WholeWindow @options 2>&1
  if ($LASTEXITCODE -ne $Expected) { throw "Expected $Expected, got $LASTEXITCODE. $output" }
  if ($Expected -eq 2) { return }
  $row = (Get-Content -Raw "$root/diff-summary.json" | ConvertFrom-Json -NoEnumerate)[0]
  if ($row.accepted -ne $Accepted -or $row.unexplained -ne $Unexplained -or
      $row.changed -ne ($Accepted + $Unexplained)) { throw "Incorrect counts. $output" }
  return $row
}

try {
  $page = @{ viewport = @(3,1); dpr = 1 }
  @{ cases = @('focus'); measurements = @{ 'app-focus' = $page; 'design-focus' = $page } } |
    ConvertTo-Json -Depth 6 | Set-Content "$root/measurements.json"
  Write-PairImage $design Black Black
  Write-PairImage $app Black Black
  $null = Assert-Comparison 0 0 0 -Strict
  $edge = [Drawing.Color]::FromArgb(1,0,0)
  Write-PairImage $app $edge Black
  $raw = Assert-Comparison 1 0 1 -Strict
  $diff = (Get-FileHash "$root/diff-focus-whole.png").Hash
  Copy-Item $app "$root/reviewed-focus.png"
  $checks = @{ state=$true; geometry=$true; typography=$true; colors=$true; icons=$true; content=$true; behavior=$true }
  $area = @{ kind='antialiasing'; rect=@(0,0,2,1); reason='Glyph edge at 0,0 differs by one red level' }
  $entry = @{ scope='window'; design=$raw.design; app=$raw.app; evidence='Controlled focus fixture at DPR 1'
              checks=$checks; exceptions=@($area) }
  $review = @{ measurements=$raw.measurements; cases=@{ focus=$entry } }
  $null = Assert-Comparison 0 1 0
  if ((Get-FileHash "$root/diff-focus-whole.png").Hash -ne $diff -or
      (Get-FileHash $app).Hash -ne $raw.app -or (Get-FileHash $design).Hash -ne $raw.design) {
    throw 'Raw evidence changed'
  }
  Write-PairImage $app $edge Red
  $null = Assert-Comparison 1 1 1
  Write-PairImage $app Red Black
  $null = Assert-Comparison 1 0 1
  Write-PairImage $app Black Black
  foreach ($key in @($checks.Keys)) {
    $checks[$key] = $false
    $row = Assert-Comparison 1 0 0
    if (($row.failedChecks -join ',') -ne $key) { throw "Missing $key failure" }
    $checks[$key] = $true
  }
  $area.kind = 'icon'
  Assert-Comparison 2
  $area.kind = 'general-files'
  Assert-Comparison 2
  $area.kind = 'cursor-blink'
  $checks.behavior = 'false'
  Assert-Comparison 2
  $checks.behavior = $true
  $review.measurements = 'stale'
  Assert-Comparison 2
  $review.measurements = $raw.measurements
  Write-PairImage $design Black Red
  Assert-Comparison 2
  Copy-Item $app $design -Force
  $entry.design = (Get-FileHash $design).Hash
  $entry.exceptions = @()
  Assert-Comparison 2
  $entry.Remove('app')
  Assert-Comparison 2
  $entry.app = (Get-FileHash $app).Hash
  $null = Assert-Comparison 0 0 0

  # A later invalid pair takes priority over an earlier visual failure.
  Copy-Item $design "$root/design-hover.png"
  Copy-Item $app "$root/app-hover.png"
  $review.cases.hover = $entry.Clone()
  $review.cases.hover.app = 'stale'
  Write-PairImage $app Red Black
  $entry.app = (Get-FileHash $app).Hash
  @{ cases = @('focus','hover'); measurements = @{
    'app-focus' = $page; 'design-focus' = $page; 'app-hover' = $page; 'design-hover' = $page
  } } | ConvertTo-Json -Depth 6 | Set-Content "$root/measurements.json"
  $review.measurements = (Get-FileHash "$root/measurements.json").Hash
  Assert-Comparison 2
  $review.cases.hover.app = $entry.design
  $null = Assert-Comparison 1 0 1
  $rows = Get-Content -Raw "$root/diff-summary.json" | ConvertFrom-Json
  if (($rows.case -join ',') -ne 'focus,hover' -or $rows[1].unexplained -ne 0) {
    throw 'Missing or incorrect mixed-case results'
  }
  # A different background stays in the whole-window count. A shifted dialog
  # includes the union of both measured bounds.
  foreach ($left in 1, 0) {
    @{ cases = @('focus'); regions = @{ focus = 'dialog' }; measurements = @{
      'app-focus' = @{viewport = @(3,1); dpr = 1; content = @{ dialog = @(@{bounds = @($left,0,1,1)}) }}
      'design-focus' = @{viewport = @(3,1); dpr = 1; content = @{ dialog = @(@{bounds = @(1,0,1,1)}) }}
    }} | ConvertTo-Json -Depth 10 | Set-Content "$root/measurements.json"
    $output = & pwsh -NoProfile -File "$PSScriptRoot/compare.ps1" -CaptureDirectory $root 2>&1
    if ($LASTEXITCODE -ne (1 - $left)) { throw "Unexpected dialog result. $output" }
    $row = (Get-Content -Raw "$root/diff-summary.json" | ConvertFrom-Json -NoEnumerate)[0]
    if ($row.scope -ne 'dialog' -or $row.wholeWindowChanged -ne 1 -or $row.changed -ne (1 - $left) -or
        $row.pixels -ne (2 - $left)) { throw "Incorrect dialog counts. $output" }
  }
  # Approved layout differences remain tied to the reviewed pixels and named dialog.
  $caseName = 'general-640x640'
  Copy-Item $app "$root/app-$caseName.png"
  Copy-Item $design "$root/design-$caseName.png"
  Copy-Item $app "$root/reviewed-$caseName.png"
  $page = @{viewport = @(3,1); dpr = 1; content = @{ dialog = @(@{bounds = @(0,0,2,1)}) }}
  @{ cases = @($caseName); regions = @{ $caseName = 'dialog' }; measurements = @{
    "app-$caseName" = $page; "design-$caseName" = $page
  }} | ConvertTo-Json -Depth 10 | Set-Content "$root/measurements.json"
  $entry.scope = 'dialog'
  $entry.exceptions = @(@{kind='general-files'; rect=@(0,0,1,1); reason='Measured Files offset'})
  $review = @{measurements=(Get-FileHash "$root/measurements.json").Hash; cases=@{ $caseName=$entry }}
  foreach ($kind in 'general-files','general-keypad-ssh','usage-export-disclosure','instructions-notes') {
    $entry.exceptions[0].kind = $kind
    $review | ConvertTo-Json -Depth 10 | Set-Content $reviewFile
    $expected = if ($kind -in 'general-files','general-keypad-ssh') { 0 } else { 2 }
    $output = & pwsh -NoProfile -File "$PSScriptRoot/compare.ps1" -CaptureDirectory $root -ReviewFile $reviewFile 2>&1
    if ($LASTEXITCODE -ne $expected) { throw "Unexpected $kind result. $output" }
  }
  $caseName = 'project-shell-640x640-scrolled-appearance'
  Copy-Item $app "$root/app-$caseName.png"
  Copy-Item $design "$root/design-$caseName.png"
  Copy-Item $app "$root/reviewed-$caseName.png"
  $page.content.swatches = @(@{bounds = @(0,0,1,1)}) * 7
  @{ cases = @($caseName); regions = @{ $caseName = 'dialog' }; measurements = @{
    "app-$caseName" = $page; "design-$caseName" = $page
  }} | ConvertTo-Json -Depth 10 | Set-Content "$root/measurements.json"
  $review = @{measurements=(Get-FileHash "$root/measurements.json").Hash; cases=@{ $caseName=$entry }}
  $entry.exceptions[0].kind = 'shell-swatch'
  foreach ($width in 1, 2) {
    $entry.exceptions[0].rect[2] = $width
    $review | ConvertTo-Json -Depth 10 | Set-Content $reviewFile
    $output = & pwsh -NoProfile -File "$PSScriptRoot/compare.ps1" -CaptureDirectory $root -ReviewFile $reviewFile 2>&1
    if ($LASTEXITCODE -ne (2 * ($width - 1))) { throw "Unexpected swatch result. $output" }
  }
  Write-Output 'Visual comparison CLI tests passed.'
} finally {
  if ((Split-Path -Parent $root) -eq [IO.Path]::TrimEndingDirectorySeparator([IO.Path]::GetTempPath()) -and
      (Split-Path -Leaf $root) -as [guid]) {
    Remove-Item -LiteralPath $root -Recurse -Force
  }
}
