#Requires -Version 5.1
$ErrorActionPreference = 'SilentlyContinue'

$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$port = 47821
$electron = Join-Path $root 'node_modules\electron\dist\electron.exe'
$serverJs = Join-Path $root 'server.js'

if (-not (Test-Path $electron)) {
  Add-Type -AssemblyName System.Windows.Forms
  [System.Windows.Forms.MessageBox]::Show(
    "Electron is missing. Open a terminal in:`n$root`nand run:`n`nnpm install`n",
    'Claude Switcher'
  ) | Out-Null
  exit 1
}

# Free API port if an old server is still bound.
try {
  Get-NetTCPConnection -LocalPort $port -ErrorAction SilentlyContinue |
    Select-Object -ExpandProperty OwningProcess -Unique |
    ForEach-Object { Stop-Process -Id $_ -Force -ErrorAction SilentlyContinue }
} catch {}

# Stop previous node server.js for this app (command-line match only — avoid Path scans).
Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" -ErrorAction SilentlyContinue |
  Where-Object { $_.CommandLine -and $_.CommandLine -like "*$serverJs*" } |
  ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }

# Stop previous Electron for this app folder.
Get-CimInstance Win32_Process -Filter "Name = 'electron.exe'" -ErrorAction SilentlyContinue |
  Where-Object {
    $_.CommandLine -and (
      $_.CommandLine -like "*$root*" -or
      $_.ExecutablePath -eq $electron
    )
  } |
  ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }

Start-Sleep -Milliseconds 500

$env:CLAUDE_SWITCH_PORT = "$port"
$env:CLAUDE_SWITCH_NO_OPEN = '1'

# electron.exe is a GUI app (no console). Do NOT use -WindowStyle Hidden —
# that also hides the main Claude Switcher window.
Start-Process -FilePath $electron `
  -ArgumentList @('.') `
  -WorkingDirectory $root |
  Out-Null
