$ErrorActionPreference = "Stop"

$root = Split-Path -Parent $PSScriptRoot
$url = "http://127.0.0.1:3212"
$hostAddress = "127.0.0.1"
$port = 3212
$serverScript = Join-Path $PSScriptRoot "manual_tiktok_product_card_ui_server.js"
$stdoutLog = Join-Path $root "output\ui-server\manual_tiktok_product_card_ui.stdout.log"
$stderrLog = Join-Path $root "output\ui-server\manual_tiktok_product_card_ui.stderr.log"

if (-not (Test-Path $serverScript)) {
  throw "Server script not found: $serverScript"
}

function Get-UiServerProcess {
  $listeners = Get-NetTCPConnection -LocalAddress $hostAddress -LocalPort $port -State Listen -ErrorAction SilentlyContinue
  foreach ($listener in $listeners) {
    $process = Get-CimInstance Win32_Process -Filter "ProcessId = $($listener.OwningProcess)" -ErrorAction SilentlyContinue
    if ($null -ne $process -and $process.CommandLine -like "*manual_tiktok_product_card_ui_server.js*") {
      return $process
    }
  }
  return $null
}

function Wait-ForUiServer {
  param(
    [int]$TimeoutSeconds = 15
  )

  $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
  while ((Get-Date) -lt $deadline) {
    $listener = Get-NetTCPConnection -LocalAddress $hostAddress -LocalPort $port -State Listen -ErrorAction SilentlyContinue
    if ($listener) {
      return $true
    }
    Start-Sleep -Milliseconds 500
  }

  return $false
}

$existingProcess = Get-UiServerProcess
if ($null -ne $existingProcess) {
  Write-Host "Stopping old UI server process: $($existingProcess.ProcessId)"
  Stop-Process -Id $existingProcess.ProcessId -Force
  Start-Sleep -Seconds 1
}

New-Item -ItemType Directory -Force -Path (Split-Path -Parent $stdoutLog) | Out-Null
$nodeCommand = (Get-Command node -ErrorAction Stop).Source

Push-Location $root
try {
  $process = Start-Process `
    -FilePath $nodeCommand `
    -ArgumentList $serverScript `
    -WorkingDirectory $root `
    -RedirectStandardOutput $stdoutLog `
    -RedirectStandardError $stderrLog `
    -WindowStyle Minimized `
    -PassThru

  if (-not (Wait-ForUiServer)) {
    if (-not $process.HasExited) {
      Stop-Process -Id $process.Id -Force
    }
    throw "UI server failed to start. Check logs:`nSTDOUT: $stdoutLog`nSTDERR: $stderrLog"
  }

  Start-Process $url | Out-Null
  Write-Host "TikTok product card UI started: $url"
  Write-Host "Server PID: $($process.Id)"
  Write-Host "Logs:"
  Write-Host "  $stdoutLog"
  Write-Host "  $stderrLog"
}
finally {
  Pop-Location
}
