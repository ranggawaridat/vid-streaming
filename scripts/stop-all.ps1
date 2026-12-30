$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

function Stop-ProcessTree {
    param([int]$ProcessId)
    $children = Get-CimInstance Win32_Process |
        Where-Object { $_.ParentProcessId -eq $ProcessId }
    foreach ($child in $children) {
        Stop-ProcessTree -ProcessId $child.ProcessId
    }
    Stop-Process -Id $ProcessId -Force -ErrorAction SilentlyContinue
}

$pidFile = Join-Path $root '.run-all.pids.json'
if (Test-Path $pidFile) {
    $processIds = @(Get-Content $pidFile | ConvertFrom-Json)
    foreach ($processId in $processIds) {
        Stop-ProcessTree -ProcessId ([int]$processId)
    }
    Remove-Item $pidFile -Force
}

$envFile = Join-Path $root '.env'
$downArgs = @('compose')
if (Test-Path $envFile) {
    $downArgs += @('--env-file', $envFile)
}
$downArgs += @('-f', 'go-backend/docker-compose.yml', 'down')
& docker @downArgs
