param([string]$OutFile, [string]$StopFile)
# Every process start / stop on the machine (WMI traces, the runner is admin), with command lines and exit codes.
Register-CimIndicationEvent -ClassName Win32_ProcessStartTrace -SourceIdentifier rgStart | Out-Null
Register-CimIndicationEvent -ClassName Win32_ProcessStopTrace -SourceIdentifier rgStop | Out-Null
"[$((Get-Date).ToString('HH:mm:ss.fff'))] tracer up" | Add-Content $OutFile
while (-not (Test-Path $StopFile)) {
  $e = Wait-Event -Timeout 1
  if (-not $e) { continue }
  $n = $e.SourceEventArgs.NewEvent
  $ts = (Get-Date).ToString('HH:mm:ss.fff')
  if ($e.SourceIdentifier -eq 'rgStart') {
    $cl = (Get-CimInstance Win32_Process -Filter "ProcessId=$($n.ProcessID)" -ErrorAction SilentlyContinue).CommandLine
    "[$ts] START pid=$($n.ProcessID) ppid=$($n.ParentProcessID) $($n.ProcessName) :: $cl" | Add-Content $OutFile
  } else {
    "[$ts] STOP  pid=$($n.ProcessID) $($n.ProcessName) exit=$($n.ExitStatus)" | Add-Content $OutFile
  }
  Remove-Event -EventIdentifier $e.EventIdentifier
}
