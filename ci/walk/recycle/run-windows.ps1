# SPDX-License-Identifier: AGPL-3.0-only
# Elevated setup only: a standard account and a dedicated NTFS VHD. Every case runs under the standard account.
[CmdletBinding()]
param([Parameter(Mandatory)][string]$Helper,[Parameter(Mandatory)][string]$HelperSha256)
$ErrorActionPreference='Stop'
Set-StrictMode -Version Latest
if($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_OS -ne 'Windows'){throw 'Disposable Windows GitHub runner required'}
$work='C:\ci\recycle'
if(Test-Path $work){throw 'Fresh C:\ci\recycle required'}
New-Item -ItemType Directory $work,(Join-Path $work 'out') | Out-Null
$out=Join-Path $work 'out'
$testUser='recycletest'
$vhd=Join-Path $work 'recycle-scratch.vhd'
$vhdMade=$false;$userMade=$false
$result=[ordered]@{schema=1;status='NOT PROVEN';workflowCommit=$env:GITHUB_SHA;helperSha256=$HelperSha256;os=[Environment]::OSVersion.VersionString;standardUser=$testUser}
function Hash([string]$Path){(Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash.ToLowerInvariant()}
try{
  $tokens=$null;$parseErrors=$null
  [Management.Automation.Language.Parser]::ParseFile((Join-Path $PSScriptRoot 'standard-user.ps1'),[ref]$tokens,[ref]$parseErrors) | Out-Null
  if($parseErrors.Count){throw 'standard-user.ps1 does not parse'}
  if((Hash $Helper) -ne $HelperSha256){throw 'Helper hash mismatch'}
  Copy-Item $Helper (Join-Path $work 'archive-recycle-test.exe')
  Copy-Item (Join-Path $PSScriptRoot 'standard-user.ps1') $work
  $password='Aa1!'+[Guid]::NewGuid().ToString('N')
  Write-Output ('::add-mask::'+$password)
  if(@(Get-LocalUser | Where-Object {$_.Name -eq $testUser}).Count){throw 'Test account already exists'}
  $userMade=$true
  & net.exe user $testUser $password /add /y | Out-Null
  if($LASTEXITCODE -ne 0){throw 'Standard account creation failed'}
  $result.standardUserSid=(Get-LocalUser -Name $testUser).SID.Value
  & icacls.exe $work /grant "${testUser}:(OI)(CI)M" | Out-Null
  if($LASTEXITCODE -ne 0){throw 'Work folder grant failed'}
  if(Get-Volume -DriveLetter R -ErrorAction SilentlyContinue){throw 'Drive R already exists'}
  $script=Join-Path $work 'mount.txt'
  @("create vdisk file=`"$vhd`" maximum=1024 type=expandable","select vdisk file=`"$vhd`"",'attach vdisk','create partition primary','format fs=ntfs label=RECYCLE quick','assign letter=R') | Set-Content -Encoding ascii $script
  $vhdMade=$true
  & diskpart.exe /s $script *> (Join-Path $out 'vhd-setup.log')
  if($LASTEXITCODE -ne 0){throw 'VHD setup failed'}
  $volume=Get-Volume -DriveLetter R
  if($volume.FileSystem -ne 'NTFS' -or $volume.FileSystemLabel -ne 'RECYCLE'){throw 'Dedicated NTFS VHD not established'}
  $result.scratchVolume=$volume.UniqueId
  New-Item -ItemType Directory 'R:\recycle' | Out-Null
  & icacls.exe 'R:\recycle' /grant "${testUser}:(OI)(CI)M" | Out-Null
  if($LASTEXITCODE -ne 0){throw 'VHD folder grant failed'}
  $result | ConvertTo-Json -Depth 10 | Set-Content -Encoding utf8 (Join-Path $out 'setup.json')
  $profile='C:\Users\'+$testUser
  @('@echo off',"set `"USERPROFILE=$profile`"","set `"LOCALAPPDATA=$profile\AppData\Local`"","set `"APPDATA=$profile\AppData\Roaming`"","set `"HOMEPATH=$($profile.Substring(2))`"",'set "HOMEDRIVE=C:"',"set `"TEMP=$profile\AppData\Local\Temp`"","set `"TMP=$profile\AppData\Local\Temp`"",'set "PSModulePath="','if not exist "%TEMP%" mkdir "%TEMP%"','whoami /all > C:\ci\recycle\out\whoami.txt','powershell.exe -NoProfile -ExecutionPolicy Bypass -File C:\ci\recycle\standard-user.ps1','> C:\ci\recycle\out\standard-exit.txt echo %ERRORLEVEL%') | Set-Content -Encoding ascii (Join-Path $work 'run.cmd')
  $cred=[Management.Automation.PSCredential]::new($testUser,(ConvertTo-SecureString $password -AsPlainText -Force))
  $process=Start-Process cmd.exe -ArgumentList '/c','C:\ci\recycle\run.cmd' -Credential $cred -LoadUserProfile -WorkingDirectory $work -PassThru
  if(-not $process.WaitForExit(1500000)){Stop-Process -Id $process.Id -Force;throw 'Standard-user run exceeded 25 minutes'}
  $exitPath=Join-Path $out 'standard-exit.txt'
  if(-not (Test-Path $exitPath) -or (Get-Content $exitPath -Raw).Trim() -ne '0'){throw 'Standard-user suite failed or left no exit receipt'}
  $standard=Get-Content (Join-Path $out 'standard-user.json') -Raw | ConvertFrom-Json
  if($standard.status -ne 'PASS' -or $standard.sid -ne $result.standardUserSid){throw 'Standard-user receipt is not PASS for this account'}
  $result.status='PASS'
}catch{
  $result.status='FAIL';$result.error=$_.Exception.ToString()
  Write-Output ('::error title=Archive recycle::'+$_.Exception.Message)
}finally{
  if($vhdMade){try{@("select vdisk file=`"$vhd`"",'detach vdisk') | Set-Content -Encoding ascii (Join-Path $work 'detach.txt');& diskpart.exe /s (Join-Path $work 'detach.txt') *> (Join-Path $out 'vhd-detach.log')}catch{$result.cleanupError=$_.Exception.Message}}
  if($userMade){try{& net.exe user $testUser /delete | Out-Null}catch{$result.cleanupError=$_.Exception.Message}}
  $result | ConvertTo-Json -Depth 10 | Set-Content -Encoding utf8 (Join-Path $out 'setup.json')
}
if($result.status -ne 'PASS'){exit 1}
