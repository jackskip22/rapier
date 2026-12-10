# SPDX-License-Identifier: AGPL-3.0-only
# Archive as an automatic system, on a hosted Windows desktop (CV5). The package's own executable runs outside its package, where
# Archive (the Pro add-on) is open. A person chooses two folders, turns on Watch and Import, starts, and closes the window: Archive
# goes on with no window. New, renamed and still-copying photos are converted and their originals go to the Recycle Bin only after
# the check; a camera card (a mounted disk with DCIM) brings its new photos in once; a full-screen window pauses it; the start with
# Windows (--background) runs with no window at low priority, ends at once with no folder, and opening the app shows the window.
#   archive-auto.ps1 -Msix <package> -Out <dir>
[CmdletBinding()]
param([Parameter(Mandatory)][string]$Msix, [Parameter(Mandatory)][string]$Out)
$ErrorActionPreference = 'Continue'
New-Item -ItemType Directory -Force $Out | Out-Null
Add-Type -AssemblyName System.Windows.Forms, System.Drawing, System.IO.Compression.FileSystem
Add-Type @'
using System; using System.Text; using System.Runtime.InteropServices;
public static class Win {
  delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc p, IntPtr l);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr FindWindow(string c, string t);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  [DllImport("shell32.dll")] public static extern int SHQueryUserNotificationState(out int state);
  public static IntPtr FindFolderDialog() {
    IntPtr found = IntPtr.Zero;
    EnumWindows((h, l) => {
      if (!IsWindowVisible(h)) return true;
      var c = new StringBuilder(64); GetClassName(h, c, 64); if (c.ToString() != "#32770") return true;
      var t = new StringBuilder(256); GetWindowText(h, t, 256); if (t.ToString() == "Select Folder" || t.ToString() == "Open") { found = h; return false; }
      return true;
    }, IntPtr.Zero);
    return found;
  }
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
}
'@
[void][Win]::SetProcessDPIAware()
$steps = New-Object System.Collections.ArrayList; $script:n = 0; $facts = [ordered]@{}
function Shot([string]$name) {
  $b = [Windows.Forms.SystemInformation]::VirtualScreen
  $bmp = New-Object Drawing.Bitmap $b.Width, $b.Height; $g = [Drawing.Graphics]::FromImage($bmp)
  $g.CopyFromScreen($b.Left, $b.Top, 0, 0, $bmp.Size); $path = Join-Path $Out ($name + '.png')
  $bmp.Save($path, [Drawing.Imaging.ImageFormat]::Png); $g.Dispose(); $bmp.Dispose(); Split-Path $path -Leaf
}
function Step([string]$name, [scriptblock]$body) {
  $script:n++; $e = [ordered]@{n = $script:n; step = $name; ok = $false}; $sw = [Diagnostics.Stopwatch]::StartNew()
  try { $r = & $body; if ($r -is [array]) { $r = @($r)[-1] }; if ($r -is [string]) { $e.detail = $r; $e.ok = $true } else { $e.ok = ($r -ne $false) } } catch { $e.error = $_.Exception.Message }
  $e.ms = $sw.ElapsedMilliseconds; $e.shot = Shot ('auto-{0:D2}-{1}' -f $script:n, $name); [void]$steps.Add($e)
  Write-Host ('{0} {1} {2}{3}' -f $(if ($e.ok) { 'PASS' } else { 'FAIL' }), $e.n, $name, $(if ($e.error) { ': ' + $e.error } elseif ($e.detail) { ': ' + $e.detail } else { '' }))
}
function Wait-For([scriptblock]$probe, [int]$seconds) {
  $until = (Get-Date).AddSeconds($seconds)
  while ((Get-Date) -lt $until) { $r = & $probe; if ($r) { return $r }; Start-Sleep -Milliseconds 500 }
}
function Sha([string]$path) { (Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash.ToLower() }
$pageJs = Join-Path $PSScriptRoot 'page.mjs'
# page.mjs prints one JSON line; anything else node says (a warning) is kept beside it, never parsed (CV1's walk 2 probe).
function Page([string]$tag) {
  $o = & node $pageJs 9222 read 2>&1 | Out-String; $script:lastRaw = $o
  if ($tag) { $o | Set-Content -Encoding utf8 (Join-Path $Out "auto-page-$tag.json") }
  $line = @($o -split "`r?`n" | Where-Object { $_.TrimStart().StartsWith('{') }) | Select-Object -Last 1
  try { $line | ConvertFrom-Json } catch { $null }
}
# Why the page did not come up: node, the port, DevTools' list and the web view command lines.
function Launch-Why {
  $why = [ordered]@{}
  $why.node = (& node --version 2>&1 | Out-String).Trim()
  $why.lastProbe = $script:lastRaw
  $why.port = (netstat -ano | Select-String ':9222 ' | Out-String).Trim()
  try { $why.json = (Invoke-WebRequest -UseBasicParsing http://127.0.0.1:9222/json -TimeoutSec 5).Content } catch { $why.json = $_.Exception.Message }
  $why.webviews = @(Get-CimInstance Win32_Process -Filter "Name='msedgewebview2.exe'" | Select-Object -First 3 | ForEach-Object { $_.CommandLine })
  $why | ConvertTo-Json -Depth 4 | Set-Content -Encoding utf8 (Join-Path $Out 'auto-launch-why.json')
  $tail = @($script:lastRaw -split "`n" | Select-Object -Last 2) -join ' '
  "the page did not come up: $tail"
}
function Page-Click([string]$regex) { (& node $pageJs 9222 click $regex 2>&1 | Out-String) -match '"clicked":true' }
function Controls { @((Page '').controls | ForEach-Object { $_.text }) }
function Bin-Holds([string]$original, [string]$sha) {
  $bin = (New-Object -ComObject Shell.Application).Namespace(10)
  @($bin.Items() | Where-Object { (Join-Path $bin.GetDetailsOf($_, 1) $_.Name) -eq $original -and (Test-Path -LiteralPath $_.Path) -and (Sha $_.Path) -eq $sha }).Count -eq 1
}
# A photo archived: its JPEG XL beside it, the original gone from the folder and in the Recycle Bin with its own bytes.
function Archived([string]$path, [string]$sha) { (Test-Path -LiteralPath ([IO.Path]::ChangeExtension($path, '.jxl'))) -and -not (Test-Path -LiteralPath $path) -and (Bin-Holds $path $sha) }
function Pick-Folder([string]$folder) {
  $h = Wait-For { $d = [Win]::FindFolderDialog(); if ($d -ne [IntPtr]::Zero) { $d } } 20
  if (-not $h) { throw 'no folder dialog' }
  Start-Sleep -Seconds 1; [void][Win]::SetForegroundWindow($h)
  Set-Clipboard -Value $folder; [Windows.Forms.SendKeys]::SendWait('^v'); Start-Sleep -Milliseconds 500; [Windows.Forms.SendKeys]::SendWait('{ENTER}'); Start-Sleep -Seconds 2
  if ([Win]::FindFolderDialog() -ne [IntPtr]::Zero) { [void][Win]::SetForegroundWindow([Win]::FindFolderDialog()); [Windows.Forms.SendKeys]::SendWait('{ENTER}'); Start-Sleep -Seconds 2 }
  if ([Win]::FindFolderDialog() -ne [IntPtr]::Zero) { [Windows.Forms.SendKeys]::SendWait('{ESC}'); throw 'the folder dialog stayed open' }
}
function Host-Window { [Win]::FindWindow('RapierJxlConverterWindow', $null) }
$samples = Join-Path $PSScriptRoot 'samples'
$codec = [Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object MimeType -eq 'image/jpeg'
# A real photo as a JPEG at a given quality (each quality its own bytes): kodim23 by Windows' own encoder.
function New-Photo([string]$path, [int]$q) {
  $png = [Drawing.Image]::FromFile((Join-Path $samples 'kodim23.png'))
  $p = New-Object Drawing.Imaging.EncoderParameters 1; $p.Param[0] = New-Object Drawing.Imaging.EncoderParameter ([Drawing.Imaging.Encoder]::Quality), ([long]$q)
  $png.Save($path, $codec, $p); $png.Dispose()
}

$work = 'C:\ci\walk\auto'; $app = "$work\app"; New-Item -ItemType Directory -Force $app, "$work\made" | Out-Null
$pictures = [Environment]::GetFolderPath('MyPictures')
$first = Join-Path $pictures 'Auto walk'; $second = Join-Path ([Environment]::GetFolderPath('MyDocuments')) 'Lightroom export'
$settings = "$env:LOCALAPPDATA\RapierJxlConverter\archive.json"
function Launch([string]$extra) {
  $env:RAPIER_TEST_DEVTOOLS_PORT = '9222'; $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = '--remote-debugging-port=9222 --force-renderer-accessibility'
  if ($extra) { Start-Process "$app\rapier-host.exe" -ArgumentList '--app', 'converter', $extra -PassThru } else { Start-Process "$app\rapier-host.exe" -ArgumentList '--app', 'converter' -PassThru }
}

Step 'fresh' {
  Clear-RecycleBin -Force -ErrorAction SilentlyContinue
  foreach ($f in $first, $second) { Remove-Item -Recurse -Force $f -ErrorAction SilentlyContinue; New-Item -ItemType Directory -Force $f | Out-Null }
  Copy-Item (Join-Path $samples 'cc0-58.jpg') $first; New-Photo (Join-Path $second 'export-1.jpg') 90
  $zip = [IO.Compression.ZipFile]::OpenRead($Msix)
  try { [IO.Compression.ZipFileExtensions]::ExtractToFile($zip.GetEntry('rapier-host.exe'), "$app\rapier-host.exe", $true) } finally { $zip.Dispose() }
  $facts.exeSha256 = Sha "$app\rapier-host.exe"
  Remove-Item -Recurse -Force (Join-Path ([Environment]::GetFolderPath('MyDocuments')) 'JPEG XL Archive') -ErrorAction SilentlyContinue
  Remove-Item -Force $settings, "$env:LOCALAPPDATA\RapierJxlConverter\imported.txt" -ErrorAction SilentlyContinue
  "exe sha256 $($facts.exeSha256)"
}
Step 'background-with-no-folder-ends' {
  $p = Launch '--background'
  if (-not $p.WaitForExit(20000)) { $p.Kill(); throw 'a start with Windows and no folder did not end' }
  "ended in $([int]($p.ExitTime - $p.StartTime).TotalSeconds) s, exit $($p.ExitCode), no window"
}
Step 'launch' {
  $script:proc = Launch ''
  if (-not (Wait-For { (Page '').viewFound } 90)) { throw (Launch-Why) }
  Start-Sleep -Seconds 3; if (-not (Page-Click '^archive$')) { throw 'no Archive tab' }; Start-Sleep -Seconds 2; "pid $($proc.Id)"
}
Step 'choose-two-folders' {
  if (-not (Page-Click '^Choose folder$')) { throw 'no Choose folder' }; Pick-Folder $first
  if (-not (Wait-For { (Controls) -contains 'Add folder' } 30)) { throw 'no Add folder once a folder is chosen' }
  $facts.offered = @(Controls | Where-Object { $_ -match '^Add ' })
  if (-not (Page-Click '^Add folder$')) { throw 'Add folder did not take a click' }; Pick-Folder $second
  if (-not (Wait-For { ((Page '').text -split "`n") -contains $second } 30)) { throw 'the second folder is not listed' }
  $null = Page 'two-folders'; "offered: $($facts.offered -join ', ')"
}
Step 'switches' {
  foreach ($name in 'Watch for new photos', 'Import from phones and cards') {
    if (-not ((Controls) -contains "${name}: On")) { if (-not (Page-Click "^${name}: Off$")) { throw "no $name switch" } }
    Start-Sleep -Seconds 1; if (-not ((Controls) -contains "${name}: On")) { throw "$name did not turn on" }
  }
  if (-not ((Controls) -contains 'Remove originals: On')) { throw 'Remove originals is not on' }
  $null = Page 'switches'; (Controls | Where-Object { $_ -match ': (On|Off)$' }) -join ', '
}
$one = Join-Path $first 'cc0-58.jpg'; $oneSha = Sha $one; $two = Join-Path $second 'export-1.jpg'; $twoSha = Sha $two
Step 'start-archives-both-folders' {
  if (-not (Page-Click '^Start$')) { throw 'no Start' }
  if (-not (Wait-For { (Archived $one $oneSha) -and (Archived $two $twoSha) } 600)) { throw "not archived: first $(Archived $one $oneSha), second $(Archived $two $twoSha)" }
  if (-not (Wait-For { ((Page '').text) -match 'Watching for new photos' } 60)) { throw 'not watching after the run' }
  $null = Page 'watching'; 'both folders archived, originals in the Recycle Bin, watching'
}
Step 'close-keeps-going-with-no-window' {
  $h = Host-Window; [void][Win]::PostMessage($h, 0x10, [IntPtr]::Zero, [IntPtr]::Zero); Start-Sleep -Seconds 3
  if ($proc.HasExited) { throw 'closing the window ended Archive' }
  if ([Win]::IsWindowVisible($h)) { throw 'the window is still shown' }
  $facts.closedPriority = (Get-Process -Id $proc.Id).PriorityClass.ToString()
  "running with no window, priority $($facts.closedPriority)"
}
Step 'new-photo-converted' {
  $p = Join-Path $first 'new.jpg'; New-Photo $p 80; $sha = Sha $p
  if (-not (Wait-For { Archived $p $sha } 180)) { throw 'a new photo was not converted and recycled' }; 'new.jpg archived'
}
Step 'renamed-photo-converted' {
  $tmp = Join-Path $second 'incoming.tmp'; New-Photo $tmp 70; $sha = Sha $tmp; Start-Sleep -Seconds 2
  $p = Join-Path $second 'renamed.jpg'; Rename-Item $tmp 'renamed.jpg'
  if (-not (Wait-For { Archived $p $sha } 180)) { throw 'a renamed photo was not converted and recycled' }; 'renamed.jpg archived'
}
Step 'partial-copy-waits-then-converted' {
  New-Photo "$work\made\slow.jpg" 85; $bytes = [IO.File]::ReadAllBytes("$work\made\slow.jpg"); $sha = Sha "$work\made\slow.jpg"
  $p = Join-Path $first 'slow.jpg'; $fs = [IO.File]::Open($p, 'CreateNew', 'Write', 'None')
  $fs.Write($bytes, 0, [int]($bytes.Length / 2)); $fs.Flush(); Start-Sleep -Seconds 8
  $early = Test-Path -LiteralPath ([IO.Path]::ChangeExtension($p, '.jxl'))
  $fs.Write($bytes, [int]($bytes.Length / 2), $bytes.Length - [int]($bytes.Length / 2)); $fs.Close()
  if ($early) { throw 'a copy still being written was converted' }
  if (-not (Wait-For { Archived $p $sha } 180)) { throw 'the finished copy was not converted and recycled' }; 'slow.jpg waited, then archived'
}
Step 'camera-card-imported-once' {
  # A camera card: a 256 MB disk with DCIM, attached as a person plugs one in.
  $vhd = "$work\card.vhdx"; $diskpart = "$work\card.txt"
  @("create vdisk file=`"$vhd`" maximum=256 type=expandable", "select vdisk file=`"$vhd`"", 'attach vdisk', 'create partition primary', 'format fs=fat32 label=CARD quick', 'assign letter=S', 'detach vdisk') | Set-Content -Encoding ascii $diskpart
  & diskpart.exe /s $diskpart | Out-Null
  # Fill it while it is away (mounted read-write once more, photos written, then detached) so its arrival is the plug-in.
  @("select vdisk file=`"$vhd`"", 'attach vdisk') | Set-Content -Encoding ascii "$work\attach.txt"; @("select vdisk file=`"$vhd`"", 'detach vdisk') | Set-Content -Encoding ascii "$work\detach.txt"
  & diskpart.exe /s "$work\attach.txt" | Out-Null; Start-Sleep -Seconds 3
  New-Item -ItemType Directory -Force 'S:\DCIM\100CANON' | Out-Null; New-Photo 'S:\DCIM\100CANON\IMG_0001.JPG' 88; New-Photo 'S:\DCIM\100CANON\IMG_0002.JPG' 77
  $script:card = @{} ; foreach ($f in Get-ChildItem 'S:\DCIM' -Recurse -File) { $card[$f.Name] = Sha $f.FullName }
  & diskpart.exe /s "$work\detach.txt" | Out-Null; Start-Sleep -Seconds 3
  & diskpart.exe /s "$work\attach.txt" | Out-Null
  $imported = Join-Path $first 'Imported'
  $done = Wait-For { @(Get-ChildItem $imported -Recurse -Filter '*.jxl' -ErrorAction SilentlyContinue).Count -ge 2 } 240
  $facts.imported = @(Get-ChildItem $imported -Recurse -File -ErrorAction SilentlyContinue | ForEach-Object { $_.FullName.Substring($imported.Length) })
  if (-not $done) { throw "the card's photos were not imported and converted: $($facts.imported -join ', ')" }
  foreach ($name in $card.Keys) { if (-not (Test-Path "S:\DCIM\100CANON\$name") -or (Sha "S:\DCIM\100CANON\$name") -ne $card[$name]) { throw "$name changed on the card" } }
  # Out and in again: nothing new comes in twice.
  & diskpart.exe /s "$work\detach.txt" | Out-Null; Start-Sleep -Seconds 3; & diskpart.exe /s "$work\attach.txt" | Out-Null; Start-Sleep -Seconds 20
  $again = @(Get-ChildItem $imported -Recurse -File -ErrorAction SilentlyContinue).Count
  & diskpart.exe /s "$work\detach.txt" | Out-Null
  if ($again -ne $facts.imported.Count) { throw "plugging the card in again brought photos twice ($again files, were $($facts.imported.Count))" }
  "imported and converted: $($facts.imported -join ', '); the card unchanged; nothing twice"
}
Step 'full-screen-pauses' {
  # A borderless window over the whole screen, as a game in full screen: Archive holds new photos back until it closes.
  $form = New-Object Windows.Forms.Form; $form.FormBorderStyle = 'None'; $form.WindowState = 'Maximized'; $form.TopMost = $true; $form.BackColor = 'Black'
  $form.Show(); [Windows.Forms.Application]::DoEvents(); Start-Sleep -Seconds 3
  $state = 0; [void][Win]::SHQueryUserNotificationState([ref]$state); $facts.fullScreenState = $state
  $p = Join-Path $first 'during-game.jpg'; New-Photo $p 60; $sha = Sha $p
  $until = (Get-Date).AddSeconds(25); while ((Get-Date) -lt $until) { [Windows.Forms.Application]::DoEvents(); Start-Sleep -Milliseconds 200 }
  $held = -not (Test-Path -LiteralPath ([IO.Path]::ChangeExtension($p, '.jxl')))
  $form.Close(); $form.Dispose()
  if ($state -notin 2, 3) { throw "Windows did not report a full-screen app (state $state), so the pause could not be seen" }
  if (-not $held) { throw 'a photo was converted while a full-screen app ran' }
  if (-not (Wait-For { Archived $p $sha } 180)) { throw 'the photo was not converted after the full-screen app closed' }
  "held for 25 s while full screen (state $state), archived after"
}
Step 'opening-the-app-shows-it' {
  $again = Launch ''; [void]$again.WaitForExit(15000)
  if (-not (Wait-For { [Win]::IsWindowVisible((Host-Window)) } 15)) { throw 'opening the app did not show the window' }
  $null = Page 'reopened'; "shown again, pid $($proc.Id) still the one Archive"
}
Step 'start-with-windows-runs-with-no-window' {
  Get-Process -Name rapier-host, msedgewebview2 -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue; Start-Sleep -Seconds 3
  $script:bg = Launch '--background'; Start-Sleep -Seconds 15
  if ($bg.HasExited) { throw "the start with Windows ended (exit $($bg.ExitCode))" }
  if ([Win]::IsWindowVisible((Host-Window))) { throw 'the start with Windows showed a window' }
  $facts.backgroundPriority = (Get-Process -Id $bg.Id).PriorityClass.ToString()
  $facts.webviewPriorities = @(Get-CimInstance Win32_Process -Filter "Name='msedgewebview2.exe'" | ForEach-Object { (Get-Process -Id $_.ProcessId -ErrorAction SilentlyContinue).PriorityClass.ToString() } | Sort-Object -Unique)
  if ($facts.backgroundPriority -ne 'BelowNormal') { throw "priority $($facts.backgroundPriority)" }
  $p = Join-Path $second 'after-sign-in.jpg'; New-Photo $p 65; $sha = Sha $p
  if (-not (Wait-For { Archived $p $sha } 240)) { throw 'the start with Windows did not convert a new photo' }
  "no window, priority BelowNormal, WebView2 $($facts.webviewPriorities -join '/'), a new photo archived"
}
Get-Process -Name rapier-host, msedgewebview2 -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
$keep = Join-Path $Out 'files'; New-Item -ItemType Directory -Force $keep | Out-Null
Get-ChildItem (Join-Path ([Environment]::GetFolderPath('MyDocuments')) 'JPEG XL Archive') -File -ErrorAction SilentlyContinue | Copy-Item -Destination $keep
Copy-Item $settings $keep -ErrorAction SilentlyContinue
$facts.firstFolder = @(Get-ChildItem $first -Recurse -File | ForEach-Object { "$($_.FullName.Substring($first.Length)) $($_.Length)" })
$facts.secondFolder = @(Get-ChildItem $second -Recurse -File | ForEach-Object { "$($_.FullName.Substring($second.Length)) $($_.Length)" })
[ordered]@{steps = $steps; facts = $facts} | ConvertTo-Json -Depth 6 | Set-Content -Encoding utf8 (Join-Path $Out 'AUTO-RECEIPT.json')
if (@($steps | Where-Object { -not $_.ok }).Count) { exit 1 } else { exit 0 }
