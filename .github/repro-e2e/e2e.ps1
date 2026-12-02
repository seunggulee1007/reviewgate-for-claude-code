param([string]$Old, [string]$Out, [string]$Want = '0.5.40', [string]$Handle = '', [string]$Busy = 'lsp,pty', [string]$Swap = '', [int]$FollowSeconds = 300, [string]$Env = 'plain')
# Throwaway e2e (never merged): an installed ReviewGate (a released installer, silent, this user) started like the Start
# menu starts it (a shortcut opened by Explorer, outside the runner's process tree) with a small TypeScript project, made
# busy (language server, terminal shell), then its REAL [Install and Restart] against the real latest GitHub release.
# Asserts: the installed exe is $Want and ReviewGate runs again. Everything it saw goes to $Out.
$ErrorActionPreference = 'Continue'
$Here = $PSScriptRoot
New-Item -ItemType Directory -Force -Path $Out | Out-Null
$Summary = Join-Path $Out 'summary.txt'
function Log([string]$m) { $l = "[$((Get-Date).ToString('HH:mm:ss.fff'))] $m"; Write-Host $l; Add-Content $Summary $l }
$env:PSModulePath = [Environment]::GetEnvironmentVariable('PSModulePath', 'Machine')
Remove-Item Env:PSExecutionPolicyPreference -ErrorAction SilentlyContinue
# --- the machine's variant
#   defender: Microsoft Defender's real-time protection on (the image turns it off)
#   korean:   this user's AppData, Local AppData and TEMP under a Korean-named folder (a Korean Windows account name)
#   allusers: installed for all users (Program Files), updated elevated
if ($Env -eq 'defender') {
  try { Set-MpPreference -DisableRealtimeMonitoring $false -DisableBehaviorMonitoring $false -DisableIOAVProtection $false -ErrorAction Stop } catch { Write-Host "Set-MpPreference: $_" }
  try { $pref = Get-MpPreference; foreach ($x in @($pref.ExclusionPath)) { if ($x) { Remove-MpPreference -ExclusionPath $x -ErrorAction SilentlyContinue } } } catch { }
  Start-Sleep -Seconds 5
}
if ($Env -eq 'korean') {
  $base = 'C:\사용자\개발자'
  $roam = "$base\AppData\Roaming"; $local = "$base\AppData\Local"; $tmp = "$local\Temp"
  New-Item -ItemType Directory -Force -Path $roam, $local, $tmp | Out-Null
  $usf = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\User Shell Folders'
  $sf = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\Shell Folders'
  Set-ItemProperty $usf -Name AppData -Value $roam; Set-ItemProperty $usf -Name 'Local AppData' -Value $local
  Set-ItemProperty $sf -Name AppData -Value $roam -ErrorAction SilentlyContinue; Set-ItemProperty $sf -Name 'Local AppData' -Value $local -ErrorAction SilentlyContinue
  [Environment]::SetEnvironmentVariable('TEMP', $tmp, 'User'); [Environment]::SetEnvironmentVariable('TMP', $tmp, 'User')
  [Environment]::SetEnvironmentVariable('APPDATA', $roam, 'User'); [Environment]::SetEnvironmentVariable('LOCALAPPDATA', $local, 'User')
  $env:APPDATA = $roam; $env:LOCALAPPDATA = $local; $env:TEMP = $tmp; $env:TMP = $tmp
}
$InstDir = if ($Env -eq 'allusers') { "$env:ProgramFiles\ReviewGate" } else { "$env:LOCALAPPDATA\Programs\ReviewGate" }
$Exe = Join-Path $InstDir 'ReviewGate.exe'
$Data = "$env:APPDATA\ReviewGate"
$Settings = "$Data\settings.json"
function Ver { if (Test-Path $Exe) { (Get-Item $Exe).VersionInfo.ProductVersion } else { 'none' } }
function Mains { @(Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'ReviewGate.exe' -and $_.CommandLine -notmatch '--type=' -and -not ($_.CommandLine -match 'tsserver|cli\.js') }) }
function Kids { @(Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith($InstDir, 'CurrentCultureIgnoreCase') -and $_.CommandLine -notmatch '--type=' }) }
function Setups { @(Get-CimInstance Win32_Process | Where-Object { $_.Name -like 'ReviewGate-Setup*' -or $_.Name -eq 'old-uninstaller.exe' -or $_.Name -like 'Un_*' }) }
function Record { try { ((Get-Content $Settings -Raw -ErrorAction Stop | ConvertFrom-Json).pendingUpdateInstall | ConvertTo-Json -Compress) } catch { 'unreadable' } }
function Status([string]$label) {
  Log "$label : exe=$(Ver) main=$((Mains).Count) setup=[$(((Setups) | ForEach-Object { "$($_.ProcessId) $($_.Name) $($_.CommandLine)" }) -join ' | ')] record=$(Record)"
  foreach ($k in (Kids)) { Log "     from the install dir: pid=$($k.ProcessId) ppid=$($k.ParentProcessId) $($k.Name) :: $($k.CommandLine)" }
}

# --- the machine
Log "variant: $Env  APPDATA=$env:APPDATA LOCALAPPDATA=$env:LOCALAPPDATA TEMP=$env:TEMP InstDir=$InstDir"
try { $s = Get-MpComputerStatus -ErrorAction Stop; Log "Defender: realtime=$($s.RealTimeProtectionEnabled) behavior=$($s.BehaviorMonitorEnabled) ioav=$($s.IoavProtectionEnabled) onaccess=$($s.OnAccessProtectionEnabled) exclusions=$((Get-MpPreference).ExclusionPath -join ';')" } catch { Log "Defender: $_" }
try { Log "UAC: EnableLUA=$((Get-ItemProperty HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System).EnableLUA) ConsentPromptBehaviorAdmin=$((Get-ItemProperty HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System).ConsentPromptBehaviorAdmin)" } catch { }
Log "gh: $((Get-Command gh -ErrorAction SilentlyContinue).Source) node: $((Get-Command node -ErrorAction SilentlyContinue).Source)"

# --- a small TypeScript project (Go to Definition from src/b.ts starts the language server)
$Proj = Join-Path $env:RUNNER_TEMP 'acme-app'
New-Item -ItemType Directory -Force -Path "$Proj\src" | Out-Null
'{ "name": "acme-app", "version": "1.0.0", "type": "module" }' | Set-Content -Encoding utf8 "$Proj\package.json"
'{ "compilerOptions": { "target": "ES2022", "module": "ESNext", "moduleResolution": "Bundler", "strict": true }, "include": ["src"] }' | Set-Content -Encoding utf8 "$Proj\tsconfig.json"
"export function greet(name: string): string {`n  return ``hello `${name}``;`n}`n" | Set-Content -Encoding utf8 "$Proj\src\a.ts"
"import { greet } from `"./a`";`n`nconsole.log(greet(`"acme`"));`n" | Set-Content -Encoding utf8 "$Proj\src\b.ts"
git -C $Proj init -q
git -C $Proj add -A
git -C $Proj -c user.name=dev -c user.email=dev@example.com commit -q -m init
[Environment]::SetEnvironmentVariable('REVIEWGATE_PROJECT', $Proj, 'User')
Add-Type -Namespace RgEnv -Name Native -MemberDefinition '[DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern IntPtr SendMessageTimeout(IntPtr h, uint m, UIntPtr w, string l, uint f, uint t, out UIntPtr r);'
$r = [UIntPtr]::Zero; $null = [RgEnv.Native]::SendMessageTimeout([IntPtr]0xffff, 0x1A, [UIntPtr]::Zero, 'Environment', 2, 5000, [ref]$r)

# --- the old version, as a user installs it (the installer, this user)
$p = Start-Process -FilePath $Old -ArgumentList '/S', $(if ($Env -eq 'allusers') { '/allusers' } else { '/currentuser' }) -Wait -PassThru
Log "installed $(Split-Path -Leaf $Old) exit=$($p.ExitCode) exe=$(Ver) at $InstDir"
Get-ChildItem $InstDir -ErrorAction SilentlyContinue | ForEach-Object { Log "   $($_.Name)" }
Get-ChildItem "$InstDir\resources" -ErrorAction SilentlyContinue | ForEach-Object { Log "   resources\$($_.Name)" }
Get-Process ReviewGate -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
Start-Sleep -Seconds 2

$StopFile = Join-Path $Out 'stop'
$tracer = Start-Process -FilePath pwsh -ArgumentList '-NoProfile', '-File', "$Here\tracer.ps1", "$Out\trace.txt", $StopFile -PassThru -WindowStyle Hidden
$watch = Start-Process -FilePath pwsh -ArgumentList '-NoProfile', '-File', "$Here\watch.ps1", $Out, 'e2e', $StopFile, $InstDir, $Handle -PassThru -WindowStyle Hidden
Start-Sleep -Seconds 3

# --- the app, like the Start menu starts it, with a DevTools port for the driver
$lnk = Join-Path $env:RUNNER_TEMP 'rg-e2e.lnk'
$sh = New-Object -ComObject WScript.Shell; $l = $sh.CreateShortcut($lnk); $l.TargetPath = $Exe; $l.Arguments = '--remote-debugging-port=9333'; $l.WorkingDirectory = $InstDir; $l.Save()
# (korean: Explorer, with the known folders moved under it, says the .lnk "does not have an app associated" — started directly)
if ($Env -eq 'korean') { Start-Process -FilePath $Exe -ArgumentList '--remote-debugging-port=9333' -WorkingDirectory $InstDir }
else { Start-Process -FilePath "$env:SystemRoot\explorer.exe" -ArgumentList "`"$lnk`"" }
for ($i = 0; $i -lt 30 -and (Mains).Count -eq 0; $i++) { Start-Sleep -Seconds 1 }
Start-Sleep -Seconds 8
Status 'app started'

# --- the driver: busy, then the real update
$extra = @()
if ($Busy -match 'lsp') { $extra += '--lsp' }
if ($Busy -match 'pty') { $extra += '--pty' }
if ($Swap) { $extra += @('--swap', "`"$Swap`"") }
$a = @("`"$Here\drive.mjs`"", '9333', '--out', "`"$Out\drive.txt`"") + $extra
$d = Start-Process -FilePath node -ArgumentList $a -PassThru -RedirectStandardOutput "$Out\drive.out" -RedirectStandardError "$Out\drive.err"
# Status while the driver runs: the busy app's processes (tsserver, shells) before the quit.
for ($i = 0; $i -lt 60 -and -not $d.HasExited; $i++) {
  Start-Sleep -Seconds 5
  if ($i % 3 -eq 0) { Status "  driver running t+$(($i + 1) * 5)s" }
}
if (-not $d.HasExited) { Log 'driver still running after 300 s — stopped'; Stop-Process -Id $d.Id -Force }
Get-Content "$Out\drive.txt" -ErrorAction SilentlyContinue | Select-Object -Last 25 | ForEach-Object { Log "   drive: $_" }

# --- follow: the installed exe is $Want and ReviewGate runs again
$sw = [Diagnostics.Stopwatch]::StartNew()
$ok = $false
for ($i = 0; $i -lt $FollowSeconds; $i++) {
  if ($i % 5 -eq 0) { Status "  t+$([int]$sw.Elapsed.TotalSeconds)s" }
  if ((Ver) -like "$Want*" -and (Mains).Count -gt 0 -and (Setups).Count -eq 0) { Status "  updated and running after $([int]$sw.Elapsed.TotalSeconds)s"; $ok = $true; break }
  Start-Sleep -Seconds 1
}
if (-not $ok) { Status '  gave up following' }
Start-Sleep -Seconds 15
Status 'final'
Log "RESULT: updated to $Want and relaunched = $ok (exe $(Ver))"

New-Item -ItemType File $StopFile | Out-Null
$null = $tracer.WaitForExit(10000); $null = $watch.WaitForExit(10000)
if (Test-Path "$Data\logs") { Copy-Item -Recurse "$Data\logs" "$Out\app-logs" }
Get-ChildItem "$Out\app-logs" -Filter *.log -ErrorAction SilentlyContinue | Get-Content | Select-String 'update|ReviewGate 0|lsp|tsserver|error' | ForEach-Object { Log "   app log: $_" }
if (Test-Path "$Data\update-installer.log") { Copy-Item "$Data\update-installer.log" "$Out\update-installer-final.log"; Get-Content "$Data\update-installer.log" -Encoding Unicode | ForEach-Object { Log "   installer log (left): $_" } }
Copy-Item $Settings "$Out\settings.json" -ErrorAction SilentlyContinue
Get-ChildItem "$Data\updates" -Recurse -ErrorAction SilentlyContinue | ForEach-Object { Log "   updates: $($_.FullName) $($_.Length)" }
Get-ChildItem $env:TEMP -Filter 'ns*.tmp' -Directory -ErrorAction SilentlyContinue | ForEach-Object { Log "   leftover temp: $($_.FullName)" }
Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId, Name, CommandLine | Format-Table -AutoSize -Wrap | Out-String -Width 400 | Set-Content "$Out\processes-final.txt"
[Environment]::SetEnvironmentVariable('REVIEWGATE_PROJECT', $null, 'User')
if (-not $ok) { exit 1 }
