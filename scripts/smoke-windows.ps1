$ErrorActionPreference = 'Stop'
$version = (Get-Content 'package.json' -Raw | ConvertFrom-Json).version
$installer = Get-Item "release/v$version/Multi-AI_${version}_Windows_x64-setup.exe"
$dir = Join-Path $env:RUNNER_TEMP 'Multi-AI-install'
$env:MULTI_AI_DATA = Join-Path $env:RUNNER_TEMP 'Multi-AI-smoke-data'
$install = Start-Process $installer.FullName -ArgumentList @('/S', "/D=$dir") -Wait -PassThru
if ($install.ExitCode -ne 0) { throw 'Installer failed' }
$app = Start-Process (Join-Path $dir 'multi-ai.exe') -PassThru
try {
    $db = Join-Path $env:MULTI_AI_DATA 'workbench.sqlite'
    for ($i = 0; $i -lt 60; $i++) {
        $app.Refresh()
        if ($app.HasExited) { throw 'Workbench exited during startup' }
        if ($app.MainWindowHandle -ne 0 -and (Test-Path $db)) { return }
        Start-Sleep -Seconds 1
    }
    throw 'Workbench window or sidecar database did not start'
} finally {
    if (-not $app.HasExited) { Stop-Process -Id $app.Id }
}
