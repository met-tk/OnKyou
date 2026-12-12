# Windows PowerShell 5.1. The main process copies this file with a UTF-8 BOM.
$ErrorActionPreference = 'Stop'
$updatesDir = $PSScriptRoot
$targetExe = $env:ONKYOU_UPDATER_TARGET_EXE
$appDir = Split-Path -Parent $targetExe
$installer = $env:ONKYOU_UPDATER_INSTALLER
$newDir = $env:ONKYOU_UPDATER_NEW_DIR
$ready = $env:ONKYOU_UPDATER_READY
$running = Join-Path $updatesDir 'running'
$logDir = Join-Path (Split-Path -Parent $updatesDir) 'logs'
$log = Join-Path $logDir 'update.log'

function Write-UpdateLog([string] $Message) {
    try { [IO.File]::AppendAllText($log, "$(Get-Date -Format o) $Message`r`n") } catch {}
}

function Install-OnKyou {
    # Inno may start a long-lived sync daemon. Wait only for the installer itself.
    $setupLog = Join-Path $logDir 'update-setup.log'
    $arguments = '/SILENT /SUPPRESSMSGBOXES /NORESTART /SP- /LOG="' + $setupLog + '"'
    $setup = Start-Process -FilePath $installer -WorkingDirectory $updatesDir -ArgumentList $arguments -PassThru
    $setup.WaitForExit()
    Write-UpdateLog "安装程序退出码 $($setup.ExitCode)"
    if ($setup.ExitCode -ne 0) { throw "安装程序未能完成更新，退出码 $($setup.ExitCode)。" }
    $package = [IO.File]::ReadAllText((Join-Path $appDir 'resources\app\package.json')) | ConvertFrom-Json
    if ($package.version -ne $env:ONKYOU_UPDATER_VERSION) { throw '安装后的版本与目标版本不一致。' }
}

function Install-Portable {
    for ($i = 0; $i -lt 300; $i++) {
        $locked = Get-Process -Name 'OnKyou' -ErrorAction SilentlyContinue | Where-Object { $_.Path -ieq $targetExe }
        if (-not $locked) { break }
        Start-Sleep -Milliseconds 100
    }
    if ($locked) { throw '便携版文件仍被占用，更新已取消。' }
    $rollbackDir = Join-Path $updatesDir 'rollback'
    [void][IO.Directory]::CreateDirectory($rollbackDir)
    $packageEntries = @(Get-ChildItem -LiteralPath $newDir -Force | Where-Object { $_.Name -ine "data" })
    $applied = @()
    $swapping = $false
    try {
        foreach ($entry in $packageEntries) {
            $target = Join-Path $appDir $entry.Name
            if (Test-Path -LiteralPath $target) {
                Move-Item -LiteralPath $target -Destination (Join-Path $rollbackDir $entry.Name)
            }
        }
        $swapping = $true
        foreach ($entry in $packageEntries) {
            $target = Join-Path $appDir $entry.Name
            Move-Item -LiteralPath $entry.FullName -Destination $target
            $applied += $target
        }
    } catch {
        if ($swapping) {
            foreach ($target in $applied) { Remove-Item -LiteralPath $target -Recurse -Force -ErrorAction SilentlyContinue }
        }
        Get-ChildItem -LiteralPath $rollbackDir -Force | ForEach-Object {
            Move-Item -LiteralPath $_.FullName -Destination (Join-Path $appDir $_.Name) -Force
        }
        throw
    }
    Remove-Item -LiteralPath $rollbackDir -Recurse -Force -ErrorAction SilentlyContinue
}

# Do not touch the application until both sides have acknowledged this particular update.
$parent = Get-Process -Id ([int]$env:ONKYOU_UPDATER_PID)
$null = $parent.Handle
if (-not (Test-Path -LiteralPath $targetExe -PathType Leaf)) { exit 2 }
if ($installer) {
    if (-not (Test-Path -LiteralPath $installer -PathType Leaf)) { exit 3 }
} elseif (-not $newDir -or -not (Test-Path -LiteralPath (Join-Path $newDir 'OnKyou.exe') -PathType Leaf)) { exit 4 }
[void][IO.Directory]::CreateDirectory($logDir)
$lock = [IO.File]::Open((Join-Path $updatesDir 'worker.lock'), 'OpenOrCreate', 'ReadWrite', 'Delete')
[IO.File]::WriteAllText($log, "$(Get-Date -Format o) 更新助手已启动，目标版本 $env:ONKYOU_UPDATER_VERSION`r`n")
[IO.File]::WriteAllText($ready, [string]$PID)
for ($i = 0; $i -lt 600; $i++) {
    if ([IO.File]::Exists($running) -and [IO.File]::ReadAllText($running) -eq [string]$PID) { break }
    if (-not [IO.File]::Exists($ready) -and -not [IO.File]::Exists($running)) { exit 5 }
    Start-Sleep -Milliseconds 50
}
if ($i -eq 600) { exit 6 }

try {
    if (-not $parent.WaitForExit(60000)) { throw '音境仍未退出，更新已取消。' }
    Write-UpdateLog '主程序已退出，开始更新。'
    if ($installer) { Install-OnKyou } else { Install-Portable }
    Write-UpdateLog '更新完成，重新打开音境。'
} catch {
    Write-UpdateLog "更新失败：$_"
    try { [IO.File]::WriteAllText((Join-Path $updatesDir 'failed'), [string]$_) } catch {}
} finally {
    Remove-Item -LiteralPath $running -Force -ErrorAction SilentlyContinue
    $lock.Dispose()
}

try {
    Start-Process -FilePath $targetExe -WorkingDirectory $appDir
} catch {
    Write-UpdateLog "重新启动失败：$_"
    Add-Type -AssemblyName System.Windows.Forms
    [void][System.Windows.Forms.MessageBox]::Show("未能重新打开音境。请手动启动，或从发布页下载并覆盖安装。日志位置：$log", '音境更新')
}
