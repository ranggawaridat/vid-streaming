$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

function Load-DotEnv {
    param([string]$Path)
    Get-Content $Path | ForEach-Object {
        $line = $_.Trim()
        if (!$line -or $line.StartsWith('#')) {
            return
        }
        if ($line -match '^([^=]+?)=(.*)$') {
            $name = $matches[1].Trim()
            $value = $matches[2].Trim()
            if ($value.Length -ge 2 -and
                (($value.StartsWith('"') -and $value.EndsWith('"')) -or
                 ($value.StartsWith("'") -and $value.EndsWith("'")))) {
                $value = $value.Substring(1, $value.Length - 2)
            }
            [Environment]::SetEnvironmentVariable($name, $value, 'Process')
        }
    }
}

function Wait-Port {
    param([int]$Port, [int]$TimeoutSeconds = 120)
    $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
    while ((Get-Date) -lt $deadline) {
        try {
            $client = New-Object System.Net.Sockets.TcpClient
            $client.Connect('127.0.0.1', $Port)
            $client.Close()
            return
        }
        catch {
            Start-Sleep -Seconds 1
        }
    }
    throw "Port $Port did not become ready within $TimeoutSeconds seconds."
}

function Wait-Http {
    param([string]$Url, [int]$TimeoutSeconds = 120)
    $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
    while ((Get-Date) -lt $deadline) {
        try {
            $response = Invoke-WebRequest -Uri $Url -UseBasicParsing -TimeoutSec 3
            if ($response.StatusCode -ge 200 -and $response.StatusCode -lt 300) {
                return
            }
        }
        catch {
            Start-Sleep -Seconds 1
        }
    }
    throw "$Url did not become ready within $TimeoutSeconds seconds."
}

function Stop-ProcessTree {
    param([int]$ProcessId)
    $children = Get-CimInstance Win32_Process |
        Where-Object { $_.ParentProcessId -eq $ProcessId }
    foreach ($child in $children) {
        Stop-ProcessTree -ProcessId $child.ProcessId
    }
    Stop-Process -Id $ProcessId -Force -ErrorAction SilentlyContinue
}

$envFile = Join-Path $root '.env'
if (Test-Path $envFile) {
    Load-DotEnv -Path $envFile
}

$composeArgs = @('compose')
if (Test-Path $envFile) {
    $composeArgs += @('--env-file', $envFile)
}
$composeArgs += @('-f', 'go-backend/docker-compose.yml', 'up', '-d')
& docker @composeArgs
if ($LASTEXITCODE -ne 0) {
    throw 'Docker Compose failed to start infrastructure.'
}

$api = $null
$worker = $null
$node = $null
try {
    Wait-Port -Port 5432
    Wait-Port -Port 6379
    Wait-Port -Port 5672
    Wait-Port -Port 9000

    $api = Start-Process -FilePath 'go.exe' -ArgumentList @('run', './cmd/api') `
        -WorkingDirectory (Join-Path $root 'go-backend') -PassThru -NoNewWindow
    $worker = Start-Process -FilePath 'go.exe' -ArgumentList @('run', './cmd/worker') `
        -WorkingDirectory (Join-Path $root 'go-backend') -PassThru -NoNewWindow
    $node = Start-Process -FilePath 'npm.cmd' -ArgumentList @('run', 'dev') `
        -WorkingDirectory $root -PassThru -NoNewWindow

    @($api.Id, $worker.Id, $node.Id) |
        ConvertTo-Json |
        Set-Content (Join-Path $root '.run-all.pids.json')

    Wait-Http -Url 'http://localhost:8080/videos'
    Wait-Http -Url 'http://localhost:3000/'

    if ($api.HasExited -or $worker.HasExited -or $node.HasExited) {
        throw 'One of the project processes exited during startup.'
    }

    Write-Host 'Project is running.'
    Write-Host 'Web: http://localhost:3000'
    Write-Host 'Go API: http://localhost:8080/videos'
    Write-Host 'Press Ctrl+C to stop all project processes.'

    while ($true) {
        if ($api.HasExited -or $worker.HasExited -or $node.HasExited) {
            throw 'One of the project processes stopped unexpectedly.'
        }
        Start-Sleep -Seconds 1
    }
}
finally {
    foreach ($process in @($api, $worker, $node)) {
        if ($process) {
            Stop-ProcessTree -ProcessId $process.Id
        }
    }
    $downArgs = @('compose')
    if (Test-Path $envFile) {
        $downArgs += @('--env-file', $envFile)
    }
    $downArgs += @('-f', 'go-backend/docker-compose.yml', 'down')
    & docker @downArgs
    Remove-Item (Join-Path $root '.run-all.pids.json') -Force -ErrorAction SilentlyContinue
}
