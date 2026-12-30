param(
  [Parameter(Mandatory)][int]$ElectronPid,
  [Parameter(Mandatory)][double]$ViewportWidth,
  [Parameter(Mandatory)][int]$ResizeWidth,
  [Parameter(Mandatory)][int]$ResizeHeight
)

$ErrorActionPreference = 'Stop'
Add-Type @"
using System;
using System.Runtime.InteropServices;

public static class VisualParityWindow {
    [StructLayout(LayoutKind.Sequential)]
    public struct Rect { public int Left, Top, Right, Bottom; }

    [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr window, out Rect rect);
    [DllImport("user32.dll")] public static extern bool GetClientRect(IntPtr window, out Rect rect);
    [DllImport("user32.dll")] public static extern bool SetWindowPos(
        IntPtr window, IntPtr after, int x, int y, int width, int height, uint flags);
}
"@

[void][VisualParityWindow]::SetProcessDPIAware()
$window = (Get-Process -Id $ElectronPid).MainWindowHandle
$frame = [VisualParityWindow+Rect]::new()
$client = [VisualParityWindow+Rect]::new()
if ($window -eq 0 -or
    -not [VisualParityWindow]::GetWindowRect($window, [ref]$frame) -or
    -not [VisualParityWindow]::GetClientRect($window, [ref]$client) -or
    $ViewportWidth -le 0) {
  throw "Cannot measure the client area of isolated Electron PID $ElectronPid."
}

$scale = $client.Right / $ViewportWidth
$width = [int]($ResizeWidth * $scale + $frame.Right - $frame.Left - $client.Right)
$height = [int]($ResizeHeight * $scale + $frame.Bottom - $frame.Top - $client.Bottom)
# SWP_NOMOVE | SWP_NOZORDER | SWP_NOACTIVATE preserves the window position and focus.
if (-not [VisualParityWindow]::SetWindowPos($window, [IntPtr]::Zero, 0, 0, $width, $height, 22)) {
  throw "Cannot resize isolated Electron PID $ElectronPid."
}
