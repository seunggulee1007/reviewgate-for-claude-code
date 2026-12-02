param([string]$Old, [string]$Out)
# Throwaway (never merged): the elevated start of the installer, by Node and by the installed ReviewGate.exe as Node.
New-Item -ItemType Directory -Force -Path $Out | Out-Null
$Prog = Join-Path $env:RUNNER_TEMP 'elev\notepad-copy.exe'
New-Item -ItemType Directory -Force -Path (Split-Path $Prog) | Out-Null
Copy-Item "$env:SystemRoot\System32\notepad.exe" $Prog
"UAC: $((Get-ItemProperty HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System | Select-Object EnableLUA, ConsentPromptBehaviorAdmin, PromptOnSecureDesktop | ConvertTo-Json -Compress))" | Add-Content "$Out\diag-elevated.txt"
"--- node" | Add-Content "$Out\diag-elevated.txt"
node "$PSScriptRoot\diag-elevated.mjs" $Out $Prog
"notepad-copy processes after node: $(@(Get-Process notepad-copy -ErrorAction SilentlyContinue).Count)" | Add-Content "$Out\diag-elevated.txt"
Get-Process notepad-copy -ErrorAction SilentlyContinue | Stop-Process -Force
Start-Process -FilePath $Old -ArgumentList '/S', '/currentuser' -Wait
$exe = "$env:LOCALAPPDATA\Programs\ReviewGate\ReviewGate.exe"
"--- ReviewGate.exe as node ($((Get-Item $exe).VersionInfo.ProductVersion))" | Add-Content "$Out\diag-elevated.txt"
$env:ELECTRON_RUN_AS_NODE = '1'
& $exe "$PSScriptRoot\diag-elevated.mjs" $Out $Prog | Out-Host
Remove-Item Env:ELECTRON_RUN_AS_NODE
"notepad-copy processes after electron: $(@(Get-Process notepad-copy -ErrorAction SilentlyContinue).Count)" | Add-Content "$Out\diag-elevated.txt"
Get-Content "$Out\diag-elevated.txt"
