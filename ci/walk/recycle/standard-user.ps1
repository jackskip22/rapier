# SPDX-License-Identifier: AGPL-3.0-only
# Runs as the standard account. The Archive custody test with Recycle Bin custody on, against the real Shell and NTFS.
$ErrorActionPreference='Stop'
Set-StrictMode -Version Latest
$work='C:\ci\recycle';$out=Join-Path $work 'out'
$helper=Join-Path $work 'archive-recycle-test.exe'
$setup=Get-Content (Join-Path $out 'setup.json') -Raw | ConvertFrom-Json
$me=[Security.Principal.WindowsIdentity]::GetCurrent()
$result=[ordered]@{schema=1;status='NOT PROVEN';error=$null;identity=$me.Name;sid=$me.User.Value;profile=$env:USERPROFILE;checks=@()}
$policy=$null;$policyExisted=$false;$policyBackup=$null;$policyChanged=$false
$failed=@()
function JsonFile($Value,[string]$Path){[IO.File]::WriteAllText($Path,($Value | ConvertTo-Json -Depth 30)+[Environment]::NewLine,[Text.UTF8Encoding]::new($false))}
function Case([string]$Label,[string]$Cell,[string]$Dir='',[int]$Bytes=0,[int]$Seconds=90){
  $log=Join-Path $out ($Label+'.log');$errors=Join-Path $out ($Label+'.stderr.txt')
  if($Dir){$env:RAPIER_ARCHIVE_TEST_DIR=$Dir}else{Remove-Item Env:RAPIER_ARCHIVE_TEST_DIR -ErrorAction SilentlyContinue}
  if($Bytes){$env:RAPIER_ARCHIVE_TEST_BYTES=[string]$Bytes}else{Remove-Item Env:RAPIER_ARCHIVE_TEST_BYTES -ErrorAction SilentlyContinue}
  try{
    $p=Start-Process -FilePath $helper -ArgumentList $Cell -PassThru -RedirectStandardOutput $log -RedirectStandardError $errors
    $null=$p.Handle
    $complete=$p.WaitForExit($Seconds*1000)
    if(-not $complete){Stop-Process -Id $p.Id -Force}
    $p.WaitForExit();$p.Refresh()
  }finally{Remove-Item Env:RAPIER_ARCHIVE_TEST_DIR,Env:RAPIER_ARCHIVE_TEST_BYTES -ErrorAction SilentlyContinue}
  $rows=@(Get-Content $log | Where-Object {$_ -match '^\{'} | ForEach-Object {$_ | ConvertFrom-Json} | Where-Object {$_.case -eq $Cell})
  $pass=$complete -and $p.ExitCode -eq 0 -and $rows.Count -eq 1 -and $rows[0].pass -eq $true
  $entry=[ordered]@{label=$Label;cell=$Cell;dir=$Dir;bytes=$Bytes;pass=$pass;complete=$complete;exit=$p.ExitCode}
  if($rows.Count -eq 1 -and $rows[0].PSObject.Properties.Name -contains 'error'){$entry.error=$rows[0].error}
  if(-not $complete){$entry.error='timed out: the Shell may be waiting on a prompt'}
  $result.checks+=@($entry)
  if(-not $pass){$script:failed+=@($Label)}
}
try{
  $principal=[Security.Principal.WindowsPrincipal]::new($me)
  if($principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)){throw 'Suite is elevated or administrator'}
  if($result.identity -notmatch '\\recycletest$'){throw 'Wrong account'}
  if($env:USERPROFILE -ne 'C:\Users\recycletest'){throw 'Inherited the runner profile'}
  $result.environment=@{USERPROFILE=$env:USERPROFILE;LOCALAPPDATA=$env:LOCALAPPDATA;TEMP=$env:TEMP}
  # Every custody cell, recycling on, on the system drive's real NTFS. restore-exact uses the real Shell and its Restore.
  $cells=@('part-exists','part-denied','walk-part','receipt-flush','receipt-short','written-open','written-write','written-flush','saved-open','saved-write','saved-flush','stop-replacement','fail-replacement','verify-replacement','stop-original-gone','restart-original-gone','restart-replacement','verify-locks','normal','owned-part','self-test')
  $listLog=Join-Path $out 'recycle-cases.txt'
  $p=Start-Process -FilePath $helper -ArgumentList '--list-recycle-cases' -PassThru -RedirectStandardOutput $listLog -Wait
  $recycleCells=@(Get-Content $listLog | Where-Object {$_})
  # Every recycle cell the helper lists runs: 33 at first, more as custody fixes add cells (ARCHIVE2 brought 41).
  if($recycleCells.Count -lt 33){throw ('Expected at least 33 recycle cells, listed '+$recycleCells.Count)}
  foreach($cell in $cells+$recycleCells){Case ('c-'+$cell) $cell}
  Case 'c-restore-exact-2mb' 'restore-exact' '' (2MB)
  # The dedicated VHD with its own Bin: the ordinary case first, then Bin off, then a file larger than the Bin.
  if([IO.DriveInfo]::new('R:\').DriveFormat -ne 'NTFS'){throw 'Dedicated VHD is not NTFS'}
  Case 'r-restore-exact' 'restore-exact' 'R:\recycle'
  Case 'r-restore-exact-2mb' 'restore-exact' 'R:\recycle' (2MB)
  $volume=[string]$setup.scratchVolume
  if($volume -notmatch '^\\\\\?\\Volume\{[0-9a-fA-F-]+\}\\$'){throw 'Unexpected dedicated volume ID'}
  $policy='HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\BitBucket\Volume\'+$volume.Substring(10).TrimEnd('\')
  if(Test-Path $policy){$policyBackup=Get-ItemProperty $policy;$policyExisted=$true}
  New-Item $policy -Force | Out-Null
  $policyChanged=$true
  New-ItemProperty $policy -Name NukeOnDelete -Value 1 -PropertyType DWord -Force | Out-Null
  New-ItemProperty $policy -Name MaxCapacity -Value 128 -PropertyType DWord -Force | Out-Null
  JsonFile (Get-ItemProperty $policy | Select-Object NukeOnDelete,MaxCapacity) (Join-Path $out 'bin-off-policy.json')
  Case 'r-bin-off-kept' 'real-kept' 'R:\recycle'
  New-ItemProperty $policy -Name NukeOnDelete -Value 0 -PropertyType DWord -Force | Out-Null
  New-ItemProperty $policy -Name MaxCapacity -Value 1 -PropertyType DWord -Force | Out-Null
  JsonFile (Get-ItemProperty $policy | Select-Object NukeOnDelete,MaxCapacity) (Join-Path $out 'too-large-policy.json')
  Case 'r-too-large-kept' 'real-kept' 'R:\recycle' (2MB)
  # The same policy and a file that fits: still recycled and restored.
  Case 'r-small-under-1mb' 'restore-exact' 'R:\recycle' (64KB)
  $result.failed=$failed
  $result.status=if($failed.Count){'FAIL'}else{'PASS'}
}catch{
  $result.status='FAIL';$result.error=$_.Exception.ToString()
}finally{
  if($policyChanged){
    try{
      if($policyExisted){
        foreach($name in @('NukeOnDelete','MaxCapacity')){
          if($policyBackup.PSObject.Properties.Name -contains $name){Set-ItemProperty $policy -Name $name -Value $policyBackup.$name}else{Remove-ItemProperty $policy -Name $name -ErrorAction SilentlyContinue}
        }
      }else{Remove-Item $policy -Recurse -Force -ErrorAction SilentlyContinue}
    }catch{$result.policyCleanupError=$_.Exception.Message}
  }
  JsonFile $result (Join-Path $out 'standard-user.json')
}
if($result.status -ne 'PASS'){exit 1}
