# SPDX-License-Identifier: AGPL-3.0-only
# Archive with Remove originals on by default, on a hosted Windows desktop (CV5). The package's own executable runs outside its
# package, where Archive (the Pro add-on) is open, from fresh settings: the Archive tab must show "Remove originals: On" with its
# line, then Choose folder and Start on a folder of JPEGs plus one broken JPEG. Every original that left the folder must be in the
# Recycle Bin with the same SHA-256, beside its JPEG XL, with the receipt saying it was saved and checked before it was recycled.
# Every original still in the folder must be byte for byte what it was.
#   archive-recycle.ps1 -Msix <package> -Out <dir>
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
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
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
  $e.ms = $sw.ElapsedMilliseconds; $e.shot = Shot ('recycle-{0:D2}-{1}' -f $script:n, $name); [void]$steps.Add($e)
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
  if ($tag) { $o | Set-Content -Encoding utf8 (Join-Path $Out "recycle-page-$tag.json") }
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
  $why | ConvertTo-Json -Depth 4 | Set-Content -Encoding utf8 (Join-Path $Out 'recycle-launch-why.json')
  $tail = @($script:lastRaw -split "`n" | Select-Object -Last 2) -join ' '
  "the page did not come up: $tail"
}
function Page-Click([string]$regex) { (& node $pageJs 9222 click $regex 2>&1 | Out-String) -match '"clicked":true' }
function Controls { @((Page '').controls | ForEach-Object { $_.text }) }
function Count-Line { @(((Page '').text -split "`n") | Where-Object { $_ -match ' of \d' -or $_ -match '^Nothing new' }) | Select-Object -Last 1 }
function Run-Done { ((Controls) -contains 'Start') -and ((Count-Line) -match '^([\d,]+) of \1\b|^Nothing new') }
# Every item in this account's Recycle Bin: where it was deleted from, its name, and the SHA-256 of what the Bin holds.
function Bin-Items {
  $bin = (New-Object -ComObject Shell.Application).Namespace(10)
  @($bin.Items() | ForEach-Object {
    $from = $bin.GetDetailsOf($_, 1)
    [ordered]@{original = (Join-Path $from $_.Name); held = $_.Path; sha256 = $(if (Test-Path -LiteralPath $_.Path) { Sha $_.Path } else { '' })}
  })
}

$work = 'C:\ci\walk\recycle'; $app = "$work\app"; New-Item -ItemType Directory -Force $app | Out-Null
$folder = Join-Path ([Environment]::GetFolderPath('MyPictures')) 'Recycle walk'
Step 'folder-of-jpegs' {
  Clear-RecycleBin -Force -ErrorAction SilentlyContinue
  Remove-Item -Recurse -Force $folder -ErrorAction SilentlyContinue; New-Item -ItemType Directory -Force $folder | Out-Null
  $samples = Join-Path $PSScriptRoot 'samples'
  Copy-Item (Join-Path $samples 'cc0-58.jpg') $folder
  # Two more real photos as JPEGs: kodim23 at two qualities, written by Windows' own encoder.
  $codec = [Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object MimeType -eq 'image/jpeg'
  $png = [Drawing.Image]::FromFile((Join-Path $samples 'kodim23.png'))
  foreach ($q in 92, 75) {
    $p = New-Object Drawing.Imaging.EncoderParameters 1; $p.Param[0] = New-Object Drawing.Imaging.EncoderParameter ([Drawing.Imaging.Encoder]::Quality), ([long]$q)
    $png.Save((Join-Path $folder "kodim23-q$q.jpg"), $codec, $p)
  }
  $png.Dispose()
  # A broken JPEG: the first 3000 bytes of a photo. It cannot be carried, so it must stay exactly as it is.
  $bytes = [IO.File]::ReadAllBytes((Join-Path $samples 'cc0-58.jpg')); [IO.File]::WriteAllBytes((Join-Path $folder 'broken.jpg'), $bytes[0..2999])
  $facts.before = @(Get-ChildItem $folder -File | ForEach-Object { [ordered]@{name = $_.Name; path = $_.FullName; bytes = $_.Length; sha256 = Sha $_.FullName} })
  "$($facts.before.Count) files: $(($facts.before | ForEach-Object name) -join ', '); Recycle Bin emptied: $((Bin-Items).Count) items"
}
Step 'launch-fresh' {
  $zip = [IO.Compression.ZipFile]::OpenRead($Msix)
  try { $entry = $zip.GetEntry('rapier-host.exe'); [IO.Compression.ZipFileExtensions]::ExtractToFile($entry, "$app\rapier-host.exe", $true) } finally { $zip.Dispose() }
  $facts.exeSha256 = Sha "$app\rapier-host.exe"
  Remove-Item -Recurse -Force (Join-Path ([Environment]::GetFolderPath('MyDocuments')) 'JPEG XL Archive') -ErrorAction SilentlyContinue
  Remove-Item -Force "$env:LOCALAPPDATA\RapierJxlConverter\archive.json" -ErrorAction SilentlyContinue
  $env:RAPIER_TEST_DEVTOOLS_PORT = '9222'; $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = '--remote-debugging-port=9222 --force-renderer-accessibility'
  $script:proc = Start-Process "$app\rapier-host.exe" -PassThru
  if (-not (Wait-For { (Page '').viewFound } 90)) { throw (Launch-Why) }
  Start-Sleep -Seconds 3; "pid $($proc.Id), exe sha256 $($facts.exeSha256)"
}
Step 'archive-tab' { if (-not (Page-Click '^archive$')) { throw 'no Archive tab' }; Start-Sleep -Seconds 2; $null = Page 'tab'; $true }
Step 'remove-originals-on-by-default' {
  $facts.switches = @(Controls | Where-Object { $_ -match ': (On|Off)$' })
  if (-not ($facts.switches -contains 'Remove originals: On')) { throw "Remove originals is not there and on: $($facts.switches -join ', ')" }
  $line = @(((Page 'default').text -split "`n") | Where-Object { $_ -match 'Recycle Bin' }) | Select-Object -First 1
  if (-not $line) { throw 'no line says what Remove originals does' }
  $facts.removeLine = $line; "Remove originals: On, said: $line"
}
Step 'choose-folder' {
  if (-not (Page-Click '^Choose folder$')) { throw 'no Choose folder' }
  $h = Wait-For { $d = [Win]::FindFolderDialog(); if ($d -ne [IntPtr]::Zero) { $d } } 20
  if (-not $h) { throw 'no folder dialog' }
  Start-Sleep -Seconds 1; [void][Win]::SetForegroundWindow($h)
  Set-Clipboard -Value $folder; [Windows.Forms.SendKeys]::SendWait('^v'); Start-Sleep -Milliseconds 500; [Windows.Forms.SendKeys]::SendWait('{ENTER}'); Start-Sleep -Seconds 2
  if ([Win]::FindFolderDialog() -ne [IntPtr]::Zero) { [void][Win]::SetForegroundWindow([Win]::FindFolderDialog()); [Windows.Forms.SendKeys]::SendWait('{ENTER}'); Start-Sleep -Seconds 2 }
  if ([Win]::FindFolderDialog() -ne [IntPtr]::Zero) { [Windows.Forms.SendKeys]::SendWait('{ESC}'); throw 'the folder dialog stayed open' }
  $p = Wait-For { @(((Page '').text -split "`n") | Where-Object { $_ -match '^[\d,]+ (JPEGs?|pictures?) ·' }) | Select-Object -First 1 } 60
  if (-not $p) { throw 'the scan did not say what it found' }
  if (-not ((Controls) -contains 'Remove originals: On')) { throw 'choosing the folder turned Remove originals off' }
  $null = Page 'scanned'; $p
}
Step 'start' {
  if (-not (Page-Click '^Start$')) { throw 'no Start' }
  if (-not (Wait-For { Run-Done } 900)) { throw "the run did not end: $(Count-Line)" }
  Start-Sleep -Seconds 2; $null = Page 'done'; Count-Line
}
Step 'originals-in-the-recycle-bin-only-after-the-check' {
  $keep = Join-Path $Out 'archive'; New-Item -ItemType Directory -Force $keep | Out-Null
  Get-ChildItem $folder -File -Filter '*.jxl' | Copy-Item -Destination $keep
  $receipts = @(Get-ChildItem (Join-Path ([Environment]::GetFolderPath('MyDocuments')) 'JPEG XL Archive') -File -ErrorAction SilentlyContinue)
  $receipts | Copy-Item -Destination $keep
  $rows = @($receipts | Where-Object Extension -eq '.csv' | ForEach-Object { Get-Content -LiteralPath $_.FullName })
  $bin = Bin-Items; $facts.bin = $bin; $facts.receiptRows = $rows
  $recycled = @(); $kept = @(); $faults = @()
  foreach ($f in $facts.before) {
    $jxl = [IO.Path]::ChangeExtension($f.path, '.jxl')
    if (Test-Path -LiteralPath $f.path) {
      if ((Sha $f.path) -ne $f.sha256) { $faults += "$($f.name) changed in place" }
      if (@($bin | Where-Object { $_.original -eq $f.path }).Count) { $faults += "$($f.name) is both in the folder and in the Bin" }
      $kept += $f.name; continue
    }
    $inBin = @($bin | Where-Object { $_.original -eq $f.path -and $_.sha256 -eq $f.sha256 })
    if ($inBin.Count -ne 1) { $faults += "$($f.name) left the folder but is not in the Recycle Bin with its own bytes" }
    if (-not (Test-Path -LiteralPath $jxl)) { $faults += "$($f.name) went to the Bin without its JPEG XL" }
    # The receipt: a saved row (the JPEG XL read back and its JPEG restored byte for byte) before the Recycle Bin row.
    $leaf = [Regex]::Escape($f.name)
    $saved = [Array]::FindIndex([string[]]$rows, [Predicate[string]]{ param($r) $r -match '^[^,]+,"?saved"?,' -and $r -match $leaf })
    $gone = [Array]::FindIndex([string[]]$rows, [Predicate[string]]{ param($r) $r -match '^[^,]+,"?original in the Recycle Bin"?,' -and $r -match $leaf })
    if ($saved -lt 0 -or $gone -lt 0 -or $gone -lt $saved) { $faults += "$($f.name): the receipt does not show the check before the Recycle Bin (saved row $saved, Bin row $gone)" }
    $recycled += $f.name
  }
  $facts.recycled = $recycled; $facts.kept = $kept
  foreach ($must in 'cc0-58.jpg', 'kodim23-q92.jpg', 'kodim23-q75.jpg') { if ($recycled -notcontains $must) { $faults += "$must was not recycled" } }
  if ($recycled -contains 'broken.jpg' -or $kept -notcontains 'broken.jpg') { $faults += 'the broken JPEG did not stay where it was' }
  if ($faults.Count) { throw ($faults -join '; ') }
  "recycled after the check: $($recycled -join ', '); kept exactly: $($kept -join ', '); Bin holds $($bin.Count) items"
}
Step 'the-bin-gives-back-the-exact-original' {
  # Restore one from the Recycle Bin as a person does (its Restore verb), and its bytes are the original's.
  $f = $facts.before | Where-Object name -eq 'cc0-58.jpg'
  $shell = New-Object -ComObject Shell.Application; $binFolder = $shell.Namespace(10)
  $item = @($binFolder.Items() | Where-Object { (Join-Path $binFolder.GetDetailsOf($_, 1) $_.Name) -eq $f.path }) | Select-Object -First 1
  if (-not $item) { throw 'cc0-58.jpg is not in the Recycle Bin' }
  $verb = @($item.Verbs() | Where-Object { $_.Name -replace '&', '' -match '^Restore$|^undelete$' }) | Select-Object -First 1
  if ($verb) { $verb.DoIt() } else { $item.InvokeVerb('undelete') }
  if (-not (Wait-For { Test-Path -LiteralPath $f.path } 30)) { throw 'Restore did not bring it back' }
  if ((Sha $f.path) -ne $f.sha256) { throw 'the restored file is not the original' }
  "restored $($f.name), sha256 $($f.sha256)"
}
Get-Process -Name rapier-host, msedgewebview2 -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
[ordered]@{steps = $steps; facts = $facts} | ConvertTo-Json -Depth 6 | Set-Content -Encoding utf8 (Join-Path $Out 'RECYCLE-RECEIPT.json')
if (@($steps | Where-Object { -not $_.ok }).Count) { exit 1 } else { exit 0 }
