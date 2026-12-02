param([string]$Out, [string]$Tag, [string]$StopFile, [string]$InstDir, [string]$Handle)
# Every second until $StopFile: the windows on screen (with message-box texts), the installer / uninstaller / app
# processes (parent, job), screenshots on change; handle.exe on the install folder whenever a setup dialog appears.
. "$PSScriptRoot\win.ps1"
$log = Join-Path $Out "watch-$Tag.txt"
function W([string]$m) { "[$((Get-Date).ToString('HH:mm:ss.fff'))] $m" | Add-Content $log }
$lastWin = ''; $lastProc = ''; $shots = 0; $handled = @{}; $t0 = Get-Date; $lastIl = -1
$il = Join-Path $env:APPDATA 'ReviewGate\update-installer.log'
while (-not (Test-Path $StopFile)) {
  $wins = @([RgW]::List()) -join "`n"
  if ($wins -ne $lastWin) {
    W "windows:`n    $($wins -replace "`n", "`n    ")"
    $lastWin = $wins
    if ($shots -lt 40) { $shots++; Shot (Join-Path $Out "shot-$Tag-$('{0:D2}' -f $shots)-$([int]((Get-Date) - $t0).TotalSeconds)s.png") | Out-Null }
  }
  $ps = @(Get-CimInstance Win32_Process | Where-Object { $_.Name -like 'ReviewGate*' -or $_.Name -eq 'old-uninstaller.exe' -or $_.Name -like 'Un_*' -or $_.Name -eq 'OpenConsole.exe' -or ($_.ExecutablePath -and $_.ExecutablePath.StartsWith($InstDir, 'CurrentCultureIgnoreCase')) -or ($_.Name -eq 'powershell.exe' -and $_.CommandLine -match 'Win32_Process') })
  $lines = @($ps | Where-Object { $_.CommandLine -notmatch '--type=' } | ForEach-Object { "pid=$($_.ProcessId) ppid=$($_.ParentProcessId) $([RgW]::InJob([uint32]$_.ProcessId)) $($_.Name) :: $($_.CommandLine)" }) | Sort-Object
  $txt = $lines -join "`n"
  if ($txt -ne $lastProc) { W "processes:`n    $($txt -replace "`n", "`n    ")"; $lastProc = $txt }
  foreach ($w in ($wins -split "`n")) {
    if ($w -match '^pid=(\d+) class=#32770' -and -not $handled[$w]) {
      $handled[$w] = $true
      W "dialog seen: $w"
      if ($Handle -and (Test-Path $Handle)) { $h = & $Handle -accepteula -nobanner $InstDir 2>&1; W "handles on the install folder:`n    $(($h | Out-String).Trim() -replace "`r?`n", "`n    ")" }
    }
  }
  # The next launch takes (and removes) the installer's log: every version of it is kept here.
  if (Test-Path $il) {
    $len = (Get-Item $il).Length
    if ($len -ne $lastIl) {
      $lastIl = $len
      $copy = Join-Path $Out "update-installer-$Tag-$([int]((Get-Date) - $t0).TotalSeconds)s.log"
      Copy-Item $il $copy -ErrorAction SilentlyContinue
      W "update-installer.log ($len bytes):`n    $((Get-Content $copy -Encoding Unicode -ErrorAction SilentlyContinue) -join "`n    ")"
    }
  } elseif ($lastIl -ne -1) { W 'update-installer.log removed (taken by a launch)'; $lastIl = -1 }
  Start-Sleep -Milliseconds 700
}
W 'watch stopped'
