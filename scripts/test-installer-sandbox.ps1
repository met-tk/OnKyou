$ErrorActionPreference = 'Stop'
if ($env:USERNAME -ne 'WDAGUtilityAccount' -or -not (Test-Path -LiteralPath 'C:\Input\node.exe')) {
    throw 'This test may only run inside the configured Windows Sandbox.'
}
$report = [System.Collections.Generic.List[string]]::new()
$outputDir = 'C:\Output'
$installDir = Join-Path $env:LOCALAPPDATA 'Programs\OnKyou'
$dataDir = Join-Path $env:LOCALAPPDATA 'OnKyou'
$registryKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\{8A6E4D19-5C3B-4E92-9B14-6D8F207C5A31}_is1'
$linkName = ([char]0x97F3).ToString() + ([char]0x5883).ToString() + ' OnKyou.lnk'
$desktopLink = Join-Path ([Environment]::GetFolderPath('Desktop')) $linkName
$menuLink = Join-Path ([Environment]::GetFolderPath('Programs')) $linkName

function Assert-True($condition, $description) {
    if (-not $condition) { throw $description }
}
function Record-Step($text) {
    $report.Add($text)
    # The host may briefly read a mapped file with exclusive SMB sharing.
    try { $report | ConvertTo-Json | Set-Content -LiteralPath "$outputDir\progress.json" -Encoding UTF8 } catch { }
}
function Run-Setup($version, $step, $extra = '') {
    $arguments = "/VERYSILENT /SUPPRESSMSGBOXES /SP- /NORESTART /TASKS=desktopicon /LOG=`"$outputDir\$step.log`" $extra"
    $process = Start-Process -FilePath "C:\Input\OnKyou-$version-setup-win-x64.exe" -ArgumentList $arguments -PassThru -Wait -WindowStyle Hidden
    return $process.ExitCode
}
function Test-App($mode) {
    $node = Start-Process -FilePath 'C:\Input\node.exe' -ArgumentList "C:\Input\test-installed-app.cjs $mode" -Wait -PassThru -WindowStyle Hidden -RedirectStandardOutput "$outputDir\node-$mode.log" -RedirectStandardError "$outputDir\node-$mode-errors.log"
    Assert-True ($node.ExitCode -eq 0) "Installed app $mode test failed"
}

try {
    Assert-True (-not (Test-Path -LiteralPath $registryKey)) 'Sandbox must start without OnKyou'
    Assert-True ((Run-Setup '0.1.9' 'first-install') -eq 0) 'First installation failed'
    Assert-True ((Get-ItemProperty -LiteralPath $registryKey).DisplayVersion -eq '0.1.9') 'First version registration missing'
    Record-Step ("Shortcut probe: desktop=$desktopLink exists=$(Test-Path -LiteralPath $desktopLink); menu=$menuLink exists=$(Test-Path -LiteralPath $menuLink)")
    Assert-True ((Test-Path -LiteralPath $desktopLink) -and (Test-Path -LiteralPath $menuLink)) 'Shortcuts missing'
    Record-Step 'Fresh per-user installation, uninstall registration and shortcuts'
    Test-App 'seed'
    Record-Step 'Installed app starts, writes only managed data; running app blocks upgrade and uninstall'
    $before = (Get-FileHash -LiteralPath "$dataDir\library.json").Hash
    $mediaHash = (Get-FileHash -LiteralPath 'C:\OnKyouMedia\RJ123456 Test audio\01 test.wav').Hash
    Assert-True ((Run-Setup '0.3.0' 'upgrade') -eq 0) 'Upgrade failed'
    Assert-True ((Get-ItemProperty -LiteralPath $registryKey).DisplayVersion -eq '0.3.0') 'Upgrade registration wrong'
    Assert-True ((Get-FileHash -LiteralPath "$dataDir\library.json").Hash -eq $before) 'Upgrade changed user data'
    Assert-True (@(Get-ChildItem -LiteralPath $installDir -Filter 'unins*.exe').Count -eq 1) 'Duplicate uninstallers'
    Record-Step 'Upgrade 0.1.9 to 0.3.0 preserves library byte-for-byte and a single uninstaller'
    Assert-True ((Run-Setup '0.3.0' 'repair') -eq 0) 'Same-version repair failed'
    Assert-True ((Get-FileHash -LiteralPath "$dataDir\library.json").Hash -eq $before) 'Repair changed user data'
    Record-Step 'Same-version repair preserves user data'
    Assert-True ((Run-Setup '0.1.9' 'downgrade') -ne 0) 'Downgrade was accepted'
    Assert-True ((Get-ItemProperty -LiteralPath $registryKey).DisplayVersion -eq '0.3.0') 'Downgrade changed installed version'
    Record-Step 'Older installer is rejected'
    Test-App 'verify'
    Record-Step 'Upgraded app restores favorite, volume, playback rate and local artwork'
    $protectedHash = (Get-FileHash -LiteralPath "$dataDir\library.json").Hash
    Set-Content -LiteralPath "$dataDir\.onkyou-owned" -Value 'another-application' -Encoding ASCII
    $rejected = Start-Process -FilePath "$installDir\unins000.exe" -ArgumentList "/VERYSILENT /SUPPRESSMSGBOXES /NORESTART /LOG=`"$outputDir\ownership-rejected.log`"" -Wait -PassThru -WindowStyle Hidden
    Assert-True ($rejected.ExitCode -ne 0) 'Uninstall accepted invalid data ownership'
    Assert-True ((Get-FileHash -LiteralPath "$dataDir\library.json").Hash -eq $protectedHash) 'Invalid ownership cleanup touched library'
    Set-Content -LiteralPath "$dataDir\.onkyou-owned" -Value 'com.onkyou.desktop' -Encoding ASCII -NoNewline
    Record-Step 'Invalid data ownership blocks uninstall before deleting files'
    New-Item -ItemType Junction -Path "$dataDir\external-link" -Target 'C:\OnKyouMedia' | Out-Null
    $uninstall = Start-Process -FilePath "$installDir\unins000.exe" -ArgumentList "/VERYSILENT /SUPPRESSMSGBOXES /NORESTART /LOG=`"$outputDir\uninstall.log`"" -Wait -PassThru -WindowStyle Hidden
    Assert-True ($uninstall.ExitCode -eq 0) 'Uninstall failed'
    for ($i = 0; $i -lt 30 -and (Test-Path -LiteralPath $installDir); $i++) { Start-Sleep -Milliseconds 500 }
    Assert-True (-not (Test-Path -LiteralPath $dataDir)) 'User data remains after uninstall'
    Assert-True (-not (Test-Path -LiteralPath $installDir)) 'Program files remain after uninstall'
    Assert-True (-not (Test-Path -LiteralPath $registryKey)) 'Uninstall registration remains'
    Assert-True ((-not (Test-Path -LiteralPath $desktopLink)) -and (-not (Test-Path -LiteralPath $menuLink))) 'Shortcuts remain'
    Assert-True ((Get-FileHash -LiteralPath 'C:\OnKyouMedia\RJ123456 Test audio\01 test.wav').Hash -eq $mediaHash) 'External audio changed'
    Record-Step 'Uninstall removes program, data, caches, shortcuts and registration; junction target and audio remain unchanged'
    @{ passed = $true; checks = $report; appDirectory = $installDir; dataDirectory = $dataDir } | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath "$outputDir\result.json" -Encoding UTF8
} catch {
    @{ passed = $false; checks = $report; error = $_.ToString(); line = $_.ScriptStackTrace } | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath "$outputDir\result.json" -Encoding UTF8
} finally {
    # This script is only dispatched inside Windows Sandbox, never on the host.
    & shutdown.exe /s /t 5
}
